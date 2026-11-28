import { angleDiff, bearing, haversine } from '@nav/shared';
import type { LatLng } from '@nav/shared';
import { Lru } from '../lru';
import type { PlacesProvider } from '../types';

const UA = 'AI-Navigation/0.1 (self-hosted navigation co-pilot)';

const LM_RANK: Array<[RegExp, number]> = [
  [/spbu|pom bensin|pertamina|shell|bp|vivo/i, 1],
  [/indomaret|alfamart|alfamidi|lawson|familymart|circle k|supermarket|mall/i, 2],
  [/halte|stasiun|terminal/i, 3],
  [/masjid|mushola|mushala|gereja|vihara|pura/i, 4],
  [/cafe|coffee|kopi|starbucks|janji jiwa|kenangan|fore|tuku|warkop/i, 5],
  [/sd |smp|sma|smk|sekolah|universitas/i, 6],
  [/rs |rumah sakit|klinik|apotek|bank|bca|bri|mandiri|bni/i, 7],
];
const rankLm = (name: string) => LM_RANK.find(([re]) => re.test(name))?.[1] ?? 9;

export function normalizeIdQuery(q: string): string {
  return q
    .replace(/\b(w|gw|gue|aku|sy|saya|bisa|gak|ga|ya|dong|aja|coba|tolong|cariin|anterin|tunjukin|mau|pengen|pingin|pergi|dari|ke|menuju|perumahan|komplek|area)\b/gi, ' ')
    .replace(/[?!]/g, ' ')
    .replace(/\bpsar\b/gi, 'pasar')
    .replace(/\bkvl(ing)?\b/gi, 'kavling')
    .replace(/\bjln?\b\.?/gi, 'jalan')
    .replace(/\bgg\b\.?/gi, 'gang')
    .replace(/\s+/g, ' ')
    .trim();
}

function labelFromPhoton(p: { name?: string; osm_key?: string; osm_value?: string }): string | undefined {
  if (p.name?.trim()) return p.name.trim();
  if (p.osm_value === 'fuel') return 'SPBU / Pom Bensin';
  if (p.osm_value === 'bus_stop') return 'Halte';
  if (p.osm_value === 'place_of_worship') return 'Masjid / Tempat Ibadah';
  if (p.osm_value === 'school') return 'Sekolah';
  if (p.osm_value === 'hospital' || p.osm_value === 'clinic') return 'RS / Klinik';
  if (p.osm_value === 'bank') return 'Bank / ATM';
  if (p.osm_key === 'shop') return 'Minimarket / Toko';
  return undefined;
}

export function relativeSide(approachHeading: number, turnPt: LatLng, poiPt: LatLng): 'kiri' | 'kanan' | 'depan' {
  const b = bearing(turnPt, poiPt);
  const signed = ((b - approachHeading + 540) % 360) - 180;
  if (signed <= -20 && signed >= -155) return 'kiri';
  if (signed >= 20 && signed <= 155) return 'kanan';
  return angleDiff(b, approachHeading) < 45 ? 'depan' : 'kanan';
}

/** 100% free OSM places: Photon (fuzzy search + multi-tag POI landmarks) + Nominatim fallback. */
export class FreePlaces implements PlacesProvider {
  readonly name = 'osm';
  private qs = new Lru<Array<{ label: string; lat: number; lng: number }>>(300, 3600_000);
  private lm = new Lru<string | null>(2000, 24 * 3600_000);
  constructor(private builtin: PlacesProvider) {}

  private async queryPhoton(q: string): Promise<Array<{ label: string; lat: number; lng: number }>> {
    try {
      const res = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=6&lat=-6.25&lon=106.8`, {
        headers: { 'user-agent': UA }, signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) return [];
      const j = (await res.json()) as {
        features?: Array<{ geometry?: { coordinates?: [number, number] }; properties?: { name?: string; district?: string; city?: string; state?: string; countrycode?: string } }>;
      };
      return (j.features ?? [])
        .filter((f) => f.geometry?.coordinates && (!f.properties?.countrycode || f.properties.countrycode === 'ID'))
        .map((f) => {
          const p = f.properties ?? {};
          const [lng, lat] = f.geometry!.coordinates!;
          return { label: [p.name, p.district, p.city, p.state].filter(Boolean).join(', ') || q, lat, lng };
        });
    } catch { return []; }
  }

  private async queryNominatim(q: string): Promise<Array<{ label: string; lat: number; lng: number }>> {
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&countrycodes=id&viewbox=105.0,-8.8,114.6,-5.8&q=${encodeURIComponent(q)}`, {
        headers: { 'user-agent': UA }, signal: AbortSignal.timeout(12000),
      });
      const j = res.ok ? ((await res.json()) as Array<{ display_name: string; lat: string; lon: string }>) : [];
      return j.map((x) => ({ label: x.display_name, lat: Number(x.lat), lng: Number(x.lon) }));
    } catch { return []; }
  }

  private async queryArcgis(q: string): Promise<Array<{ label: string; lat: number; lng: number }>> {
    try {
      const res = await fetch(`https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates?SingleLine=${encodeURIComponent(q)}&countryCode=IDN&maxLocations=6&f=json`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return [];
      const j = (await res.json()) as { candidates?: Array<{ address?: string; location?: { x?: number; y?: number } }> };
      return (j.candidates ?? [])
        .filter((c) => c.address && c.location?.x !== undefined && c.location?.y !== undefined)
        .map((c) => ({ label: c.address!, lat: c.location!.y!, lng: c.location!.x! }));
    } catch { return []; }
  }

  async search(q: string) {
    const k = q.trim().toLowerCase();
    const hit = this.qs.get(k);
    if (hit) return hit;

    const norm = normalizeIdQuery(q);
    const cleaned = norm.replace(/[?!]+/g, '').replace(/\b(bisa|dong|ya|gak|ga|tolong|dari|ke)\b/gi, ' ').replace(/\s+/g, ' ').trim();
    const queries = [...new Set([cleaned, norm, q].filter((s) => s.length >= 2))];
    for (const term of queries) {
      const firstHit = (p: Promise<Array<{ label: string; lat: number; lng: number }>>) =>
        p.then((r) => (r.length ? r : Promise.reject(new Error('empty'))));
      try {
        const hits = await Promise.any([firstHit(this.queryPhoton(term)), firstHit(this.queryNominatim(term)), firstHit(this.queryArcgis(term))]);
        this.qs.set(k, hits);
        return hits;
      } catch { /* try next term */ }
    }
    if (cleaned.length >= 6 && !cleaned.includes(' ')) {
      const prefixHits = await this.queryPhoton(cleaned.slice(0, 5));
      if (prefixHits.length) { this.qs.set(k, prefixHits); return prefixHits; }
    }
    return this.builtin.search(q);
  }

  async landmark(p: LatLng, heading?: number): Promise<string | undefined> {
    const info = await this.turnInfo(p, heading);
    return info.landmarks[0];
  }

  async turnInfo(p: LatLng, heading?: number): Promise<{ landmarks: string[]; photoUrl?: string }> {
    const key = `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;
    let rawPois: Array<{ name: string; lat: number; lng: number }> = [];
    const cached = this.lm.get(key);
    if (cached !== undefined) {
      try { rawPois = JSON.parse(cached || '[]') as typeof rawPois; } catch { rawPois = []; }
    } else {
      try {
        const url = `https://photon.komoot.io/reverse?lat=${p.lat}&lon=${p.lng}&radius=0.18&limit=10&osm_tag=amenity&osm_tag=shop&osm_tag=highway:bus_stop&osm_tag=tourism`;
        const res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(3000) });
        if (res.ok) {
          const j = (await res.json()) as {
            features?: Array<{ geometry?: { coordinates?: [number, number] }; properties?: { name?: string; osm_key?: string; osm_value?: string } }>;
          };
          const seen = new Set<string>();
          for (const f of j.features ?? []) {
            const coords = f.geometry?.coordinates;
            const name = f.properties ? labelFromPhoton(f.properties) : undefined;
            if (!coords || !name || seen.has(name)) continue;
            seen.add(name);
            rawPois.push({ name, lat: coords[1], lng: coords[0] });
          }
          rawPois.sort((a, b) => rankLm(a.name) - rankLm(b.name) || haversine(p, a) - haversine(p, b));
          rawPois = rawPois.slice(0, 3);
        }
      } catch { rawPois = []; }

      // Fallback/supplement via single OSM 0.6 map.json bbox (~130 m) — catches minimarket, coffee shop, bus stop, etc. without Nominatim rate-limits
      if (rawPois.length < 2) {
        try {
          const d = 0.0012;
          const url = `https://api.openstreetmap.org/api/0.6/map.json?bbox=${(p.lng - d).toFixed(5)},${(p.lat - d).toFixed(5)},${(p.lng + d).toFixed(5)},${(p.lat + d).toFixed(5)}`;
          const r = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(3500) });
          if (r.ok) {
            const j = (await r.json()) as {
              elements?: Array<{ type: string; id: number; lat?: number; lon?: number; nodes?: number[]; tags?: Record<string, string> }>;
            };
            const nodeCoords = new Map<number, { lat: number; lng: number }>();
            for (const el of j.elements ?? []) {
              if (el.type === 'node' && el.lat !== undefined && el.lon !== undefined) nodeCoords.set(el.id, { lat: el.lat, lng: el.lon });
            }
            const seen = new Set(rawPois.map((x) => x.name));
            for (const el of j.elements ?? []) {
              const t = el.tags;
              if (!t) continue;
              const isPoi = !!(t.shop || t.amenity || t.tourism || t.highway === 'bus_stop');
              if (!isPoi) continue;
              const name = t.name?.trim() || (t.amenity === 'fuel' ? 'SPBU / Pom Bensin' : t.highway === 'bus_stop' ? 'Halte' : undefined);
              if (!name || seen.has(name)) continue;
              const pt = el.lat !== undefined && el.lon !== undefined
                ? { lat: el.lat, lng: el.lon }
                : (el.nodes?.length ? nodeCoords.get(el.nodes[0]) : undefined);
              if (!pt) continue;
              seen.add(name);
              rawPois.push({ name, lat: pt.lat, lng: pt.lng });
            }
            rawPois.sort((a, b) => rankLm(a.name) - rankLm(b.name) || haversine(p, a) - haversine(p, b));
            rawPois = rawPois.slice(0, 3);
          }
        } catch { /* optional fallback */ }
      }

      if (rawPois.length) this.lm.set(key, JSON.stringify(rawPois));
    }

    const landmarks = rawPois.map((poi) => {
      const dist = Math.round(haversine(p, poi) / 5) * 5;
      if (heading === undefined || !Number.isFinite(heading)) return `${poi.name} (~${Math.max(10, dist)} m)`;
      const side = relativeSide(heading, p, poi);
      return `${side === 'depan' ? 'di depan' : 'di sebelah ' + side} ada ${poi.name} (~${Math.max(10, dist)} m)`;
    });

    if (!landmarks.length) {
      const rev = await this.reverse(p);
      if (rev) landmarks.push(rev);
    }

    let photoUrl: string | undefined;
    try {
      const geoUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=geosearch&ggscoord=${p.lat}|${p.lng}&ggsradius=250&gslimit=1&prop=imageinfo&iiprop=url&iiurlwidth=360&format=json`;
      const r = await fetch(geoUrl, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(2000) });
      if (r.ok) {
        const d = (await r.json()) as { query?: { pages?: Record<string, { imageinfo?: Array<{ thumburl?: string; url?: string }> }> } };
        const page = d.query?.pages ? Object.values(d.query.pages)[0] : undefined;
        photoUrl = page?.imageinfo?.[0]?.thumburl || page?.imageinfo?.[0]?.url;
      }
    } catch { /* optional photo */ }

    return { landmarks, photoUrl };
  }

  async reverse(p: LatLng): Promise<string | undefined> {
    try {
      const res = await fetch(`https://photon.komoot.io/reverse?lat=${p.lat}&lon=${p.lng}`, {
        headers: { 'user-agent': UA }, signal: AbortSignal.timeout(2500),
      });
      if (res.ok) {
        const j = (await res.json()) as {
          features?: Array<{ properties?: { name?: string; street?: string; district?: string; city?: string } }>;
        };
        const pr = j.features?.[0]?.properties;
        const lbl = pr ? [pr.name || pr.street, pr.district, pr.city].filter(Boolean).join(', ') : '';
        if (lbl) return lbl;
      }
    } catch { /* fallback to ArcGIS */ }
    try {
      const res = await fetch(`https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/reverseGeocode?location=${p.lng},${p.lat}&f=json`, {
        signal: AbortSignal.timeout(2500),
      });
      if (!res.ok) return undefined;
      const j = (await res.json()) as { address?: { Match_addr?: string; LongLabel?: string } };
      return j.address?.Match_addr || j.address?.LongLabel || undefined;
    } catch { return undefined; }
  }
}
