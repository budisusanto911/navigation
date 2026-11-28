import { haversine } from '@nav/shared';
import type { LatLng } from '@nav/shared';
import type { RawRoute, RawStep, RouteRequest, RoutingProvider } from '../types';

interface OsrmStep {
  distance: number;
  name?: string;
  maneuver?: { type?: string; modifier?: string; location?: [number, number] };
}
interface OsrmRoute {
  duration: number;
  distance: number;
  geometry?: { coordinates?: Array<[number, number]> };
  legs?: Array<{ steps?: OsrmStep[] }>;
}

interface ValhallaSignEl { text?: string }
interface ValhallaManeuver {
  type?: number;
  instruction?: string;
  street_names?: string[];
  begin_street_names?: string[];
  sign?: { exit_toward_elements?: ValhallaSignEl[]; exit_branch_elements?: ValhallaSignEl[]; exit_name_elements?: ValhallaSignEl[] };
  length?: number;
  begin_shape_index?: number;
}
interface ValhallaTrip {
  summary?: { time?: number; length?: number; has_toll?: boolean };
  legs?: Array<{ shape?: string; maneuvers?: ValhallaManeuver[] }>;
}

function mapOsrmManeuver(type?: string, mod?: string): string {
  if (type === 'depart') return 'DEPART';
  if (type === 'arrive') return 'STRAIGHT';
  if (type === 'roundabout' || type === 'rotary') return 'ROUNDABOUT_RIGHT';
  if (type === 'fork') return mod?.includes('left') ? 'FORK_LEFT' : 'FORK_RIGHT';
  if (type === 'off ramp' || type === 'on ramp') return mod?.includes('left') ? 'RAMP_LEFT' : 'RAMP_RIGHT';
  if (type === 'merge') return 'MERGE';
  if (mod === 'uturn') return 'UTURN_RIGHT';
  if (mod === 'sharp left') return 'TURN_SHARP_LEFT';
  if (mod === 'sharp right') return 'TURN_SHARP_RIGHT';
  if (mod === 'slight left') return 'TURN_SLIGHT_LEFT';
  if (mod === 'slight right') return 'TURN_SLIGHT_RIGHT';
  if (mod === 'left') return 'TURN_LEFT';
  if (mod === 'right') return 'TURN_RIGHT';
  return 'STRAIGHT';
}

function mapValhallaManeuver(t?: number): string {
  switch (t) {
    case 1: case 2: case 3: return 'DEPART';
    case 4: case 5: case 6: return 'STRAIGHT';
    case 9: return 'TURN_SLIGHT_RIGHT';
    case 10: return 'TURN_RIGHT';
    case 11: return 'TURN_SHARP_RIGHT';
    case 12: case 13: return 'UTURN_RIGHT';
    case 14: return 'TURN_SHARP_LEFT';
    case 15: return 'TURN_LEFT';
    case 16: return 'TURN_SLIGHT_LEFT';
    case 18: return 'RAMP_IN_RIGHT';
    case 19: return 'RAMP_IN_LEFT';
    case 20: return 'RAMP_RIGHT';
    case 21: return 'RAMP_LEFT';
    case 22: return 'FORK_RIGHT';
    case 23: return 'FORK_LEFT';
    case 24: return 'MERGE';
    case 26: case 27: return 'ROUNDABOUT_RIGHT';
    default: return 'STRAIGHT';
  }
}

function pickRoadName(names?: string[], sign?: ValhallaManeuver['sign'], instr?: string): string {
  const real = (names ?? []).map((n) => n.trim()).find((n) => n && !/^\d+[A-Za-z]?$/.test(n));
  const toward = (sign?.exit_toward_elements ?? []).map((e) => e.text?.trim()).filter(Boolean).slice(0, 2).join(' / ');
  const branch = (sign?.exit_branch_elements ?? []).map((e) => e.text?.trim()).filter(Boolean).slice(0, 2).join(' / ');
  if (real && toward) return `${real} (arah ${toward})`;
  if (real) return real;
  if (toward) return `arah ${toward}`;
  if (branch) return branch;
  const m = /\b(?:onto|toward|ke|menuju)\s+([^.,;(\n]+)/i.exec(instr ?? '');
  const fallback = m?.[1]?.trim();
  return fallback && !/^\d+$/.test(fallback) ? fallback : '';
}

function decodePoly6(str: string): LatLng[] {
  const pts: LatLng[] = [];
  let i = 0, lat = 0, lng = 0;
  while (i < str.length) {
    for (let k = 0; k < 2; k++) {
      let shift = 0, result = 0, b: number;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20 && i < str.length);
      const d = result & 1 ? ~(result >> 1) : result >> 1;
      if (k === 0) lat += d; else lng += d;
    }
    pts.push({ lat: lat / 1e6, lng: lng / 1e6 });
  }
  return pts;
}

const OSRM_SERVERS = [
  'https://routing.openstreetmap.de/routed-car/route/v1/driving',
  'https://router.project-osrm.org/route/v1/driving',
];
const VALHALLA_URL = 'https://valhalla1.openstreetmap.de/route';

/**
 * Free real-road routing combining FOSSGIS OSRM (~1.1s) and Valhalla (supports Tol vs Non-Tol).
 * - CAR: fetches both OSRM + Valhalla(use_tolls=1.0) in parallel so Toll & Non-Toll options appear together.
 * - MOTOR: enforces use_tolls=0.0 and filters out toll roads.
 */
export class OsrmRouting implements RoutingProvider {
  readonly name = 'osm';

  private async fetchOsrm(req: RouteRequest, servers = OSRM_SERVERS, idPrefix = 'o', durScale?: number): Promise<RawRoute[]> {
    const { origin: o, destination: d, via } = req;
    const pts = via ? [o, via, d] : [o, d];
    const coords = pts.map((p) => `${p.lng},${p.lat}`).join(';');
    const path = `${coords}?alternatives=${req.alternatives && !via ? 'true' : 'false'}&steps=true&geometries=geojson&overview=full`;
    for (const base of servers) {
      try {
        const res = await fetch(`${base}/${path}`, { signal: AbortSignal.timeout(5500) });
        if (!res.ok) continue;
        const data = (await res.json()) as { code?: string; routes?: OsrmRoute[] };
        if (data.code !== 'Ok' || !data.routes?.length) continue;
        const scale = durScale ?? (req.vehicle === 'MOTOR' ? 0.9 : 1);
        const out: RawRoute[] = data.routes.slice(0, 3).map((r, idx) => {
          const poly: LatLng[] = (r.geometry?.coordinates ?? []).map(([lng, lat]) => ({ lat, lng }));
          const steps: RawStep[] = [];
          for (const leg of r.legs ?? []) {
            for (const s of leg.steps ?? []) {
              const loc = s.maneuver?.location;
              if (!loc) continue;
              const maneuver = mapOsrmManeuver(s.maneuver?.type, s.maneuver?.modifier);
              const rawName = s.name?.trim() || '';
              const roadName = /^\d+$/.test(rawName) ? '' : rawName;
              steps.push({ maneuver, instruction: roadName || maneuver, roadName, distanceM: Math.round(s.distance || 0), start: { lat: loc[1], lng: loc[0] } });
            }
          }
          const dur = Math.round(r.duration * scale);
          const dist = r.distance || (poly.length >= 2 ? haversine(poly[0], poly[poly.length - 1]) : 0);
          return { id: `${idPrefix}${idx + 1}`, durationSec: dur, distanceM: dist, poly, steps };
        }).filter((r) => r.poly.length >= 2);
        if (out.length) return out;
      } catch { /* next server */ }
    }
    return [];
  }

  private async fetchValhalla(req: RouteRequest, useTolls: boolean, costing: 'auto' | 'motorcycle' = 'auto', useHighways?: number, shortest = false, useTrails = false): Promise<RawRoute[]> {
    try {
      const hw = useHighways ?? (useTolls ? 1.0 : 0.6);
      const opts = costing === 'motorcycle'
        ? { motorcycle: { use_tolls: 0.0, use_highways: hw, ...(useTrails ? { use_trails: 0.85, use_tracks: 0.85 } : {}), ...(shortest ? { shortest: true } : {}) } }
        : { auto: { use_tolls: useTolls ? 1.0 : 0.0, use_highways: hw, ...(shortest ? { shortest: true } : {}) } };
      const locs = (req.via ? [req.origin, req.via, req.destination] : [req.origin, req.destination])
        .map((p) => ({ lat: p.lat, lon: p.lng }));
      const res = await fetch(VALHALLA_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          locations: locs,
          costing,
          alternates: req.alternatives && !req.via ? 2 : 0,
          costing_options: opts,
        }),
        signal: AbortSignal.timeout(6500),
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { trip?: ValhallaTrip; alternates?: Array<{ trip?: ValhallaTrip }> };
      const trips = [data.trip, ...(data.alternates ?? []).map((a) => a.trip)].filter((t): t is ValhallaTrip => !!t);
      return trips.map((t, idx) => {
        const leg = t.legs?.[0];
        const poly = leg?.shape ? decodePoly6(leg.shape) : [];
        if (poly.length < 2) return null;
        const steps: RawStep[] = (leg?.maneuvers ?? []).map((m) => {
          const maneuver = mapValhallaManeuver(m.type);
          const roadName = pickRoadName([...(m.street_names ?? []), ...(m.begin_street_names ?? [])], m.sign, m.instruction);
          const pt = poly[Math.min(poly.length - 1, m.begin_shape_index ?? 0)];
          return { maneuver, instruction: m.instruction || roadName || maneuver, roadName, distanceM: Math.round((m.length ?? 0) * 1000), start: pt };
        });
        const dur = Math.round(t.summary?.time ?? 0);
        const dist = Math.round((t.summary?.length ?? 0) * 1000);
        const tag = shortest ? 'sh' : costing === 'motorcycle' ? 'm' : useTolls ? 'tol' : (useHighways !== undefined && useHighways < 0.5 ? 'alt' : 'v');
        return { id: `${tag}${idx + 1}`, durationSec: dur, distanceM: dist, poly, steps };
      }).filter((r): r is RawRoute => r !== null);
    } catch { return []; }
  }

  async compute(req: RouteRequest): Promise<RawRoute[]> {
    const useTolls = req.vehicle === 'CAR' && !req.avoidTolls;
    const calls: Promise<RawRoute[]>[] = [this.fetchOsrm(req)];
    if (req.alternatives) {
      if (req.vehicle === 'MOTOR') {
        calls.push(this.fetchOsrm(req, ['https://routing.openstreetmap.de/routed-bike/route/v1/driving'], 'tk', 0.55));
        calls.push(this.fetchValhalla(req, false, 'motorcycle', 0.7));
        calls.push(this.fetchValhalla(req, false, 'motorcycle', 0.0, !req.via, true));
        calls.push(this.fetchValhalla(req, false, 'auto', 0.1, !req.via));
      } else {
        calls.push(this.fetchValhalla(req, useTolls, 'auto'));
        if (useTolls) calls.push(this.fetchValhalla(req, false, 'auto', 0.3, !req.via));
        calls.push(this.fetchValhalla(req, false, 'auto', 0.0, !req.via));
      }
    }
    const results = await Promise.all(calls);
    const combined = results.flat();
    // For MOTOR, never keep a route that enters a toll road ("Jalan Tol ...")
    const filtered = req.vehicle === 'MOTOR'
      ? combined.filter((r) => !r.steps.some((s) => /\b(jalan tol|tol )\b/i.test(`${s.roadName} ${s.instruction}`)))
      : combined;

    const pool = filtered.length ? filtered : combined;
    // Deduplicate only nearly identical routes so all distinct alternatives & jalur tikus appear
    const uniq: RawRoute[] = [];
    for (const r of pool) {
      const dup = uniq.some((u) => Math.abs(u.distanceM - r.distanceM) < 150 && Math.abs(u.durationSec - r.durationSec) < 20);
      if (!dup) uniq.push(r);
      if (uniq.length >= 6) break;
    }

    if (!uniq.length) throw new Error('routes_unavailable');
    return uniq;
  }
}
