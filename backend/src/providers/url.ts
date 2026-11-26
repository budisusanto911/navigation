export interface MapsUrlHit { label: string; lat: number; lng: number }

const ALLOWED = /(^|\.)(google\.[a-z.]+|goo\.gl|g\.co|maps\.app\.goo\.gl)$/i;

/** Extract coordinates from a (long) Google Maps URL. Pure; no network. */
export function parseMapsUrl(url: string): MapsUrlHit | null {
  const num = '(-?\\d{1,3}\\.\\d+)';
  const pats = [
    new RegExp(`!3d${num}!4d${num}`),
    new RegExp(`@${num},${num}`),
    new RegExp(`[?&](?:q|query|ll|destination|daddr)=${num}(?:,|%2C)${num}`),
  ];
  for (const re of pats) {
    const m = re.exec(url);
    if (m) {
      const place = /\/place\/([^/@?]+)/.exec(url)?.[1];
      let label = 'Lokasi dari tautan';
      if (place) { try { label = decodeURIComponent(place.replace(/\+/g, ' ')); } catch { label = place; } }
      return { label, lat: Number(m[1]), lng: Number(m[2]) };
    }
  }
  return null;
}

/** Resolve pasted text/link (WhatsApp share, maps.app.goo.gl short links). SSRF-safe via host allowlist. */
export async function resolveMapsUrl(input: string): Promise<MapsUrlHit | null> {
  const found = /https?:\/\/[^\s]+/.exec(input)?.[0];
  if (!found) {
    const m = /(-?\d{1,3}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/.exec(input);
    return m ? { label: 'Koordinat', lat: Number(m[1]), lng: Number(m[2]) } : null;
  }
  let u: URL;
  try { u = new URL(found); } catch { return null; }
  if (!ALLOWED.test(u.hostname)) return null;
  const direct = parseMapsUrl(found);
  if (direct) return direct;
  try {
    const res = await fetch(u, { redirect: 'follow', signal: AbortSignal.timeout(5000), headers: { 'user-agent': 'Mozilla/5.0' } });
    const final = new URL(res.url);
    if (!ALLOWED.test(final.hostname)) return null;
    return parseMapsUrl(decodeURIComponent(final.href)) ?? parseMapsUrl(final.href);
  } catch {
    return null;
  }
}
