import type { LatLng } from './types';

const R = 6371008.8;
const D2R = Math.PI / 180;

export function haversine(a: LatLng, b: LatLng): number {
  const dLat = (b.lat - a.lat) * D2R;
  const dLng = (b.lng - a.lng) * D2R;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * D2R) * Math.cos(b.lat * D2R) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function bearing(a: LatLng, b: LatLng): number {
  const dLng = (b.lng - a.lng) * D2R;
  const y = Math.sin(dLng) * Math.cos(b.lat * D2R);
  const x = Math.cos(a.lat * D2R) * Math.sin(b.lat * D2R) - Math.sin(a.lat * D2R) * Math.cos(b.lat * D2R) * Math.cos(dLng);
  return ((Math.atan2(y, x) / D2R) + 360) % 360;
}

export function angleDiff(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

export function offsetMeters(p: LatLng, northM: number, eastM: number): LatLng {
  return { lat: p.lat + northM / (R * D2R), lng: p.lng + eastM / (R * D2R * Math.cos(p.lat * D2R)) };
}

export function cumulative(poly: LatLng[]): number[] {
  const cum = new Array<number>(poly.length);
  cum[0] = 0;
  for (let i = 1; i < poly.length; i++) cum[i] = cum[i - 1] + haversine(poly[i - 1], poly[i]);
  return cum;
}

export interface Nearest { seg: number; t: number; dist: number; along: number }

/** Nearest point on polyline within segment window [from, to] (planar projection, fast). */
export function nearestOnPolyline(poly: LatLng[], cum: number[], p: LatLng, from = 0, to = poly.length - 2): Nearest {
  const kx = Math.cos(p.lat * D2R) * R * D2R;
  const ky = R * D2R;
  let best: Nearest = { seg: from, t: 0, dist: Infinity, along: 0 };
  const lo = Math.max(0, from);
  const hi = Math.min(poly.length - 2, to);
  for (let i = lo; i <= hi; i++) {
    const a = poly[i];
    const b = poly[i + 1];
    const ax = (a.lng - p.lng) * kx, ay = (a.lat - p.lat) * ky;
    const dx = (b.lng - p.lng) * kx - ax, dy = (b.lat - p.lat) * ky - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 === 0 ? 0 : -(ax * dx + ay * dy) / len2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (d < best.dist) best = { seg: i, t, dist: d, along: cum[i] + t * (cum[i + 1] - cum[i]) };
  }
  return best;
}

/** Point at `meters` along the polyline + heading of that segment. */
export function pointAlong(poly: LatLng[], cum: number[], meters: number): LatLng & { heading: number } {
  const total = cum[cum.length - 1];
  const m = Math.max(0, Math.min(total, meters));
  let i = 0;
  while (i < poly.length - 2 && cum[i + 1] < m) i++;
  const segLen = cum[i + 1] - cum[i] || 1;
  const t = (m - cum[i]) / segLen;
  const a = poly[i], b = poly[i + 1];
  return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t, heading: bearing(a, b) };
}

/** Sample a polyline every `spacing` meters (used by the GPS simulator and tests). */
export function walkPolyline(poly: LatLng[], spacing: number): Array<LatLng & { heading: number }> {
  const cum = cumulative(poly);
  const total = cum[cum.length - 1];
  const out: Array<LatLng & { heading: number }> = [];
  for (let m = 0; m < total; m += spacing) out.push(pointAlong(poly, cum, m));
  out.push(pointAlong(poly, cum, total));
  return out;
}

/** Drop points closer than `minGap` meters to the previously kept one (keeps first & last). */
export function simplify(points: LatLng[], minGap: number): LatLng[] {
  if (points.length <= 2) return points.slice();
  const out = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    if (haversine(out[out.length - 1], points[i]) >= minGap) out.push(points[i]);
  }
  out.push(points[points.length - 1]);
  return out;
}

/** Google encoded polyline (precision 5). */
export function encodePolyline(points: LatLng[]): string {
  let lastLat = 0, lastLng = 0, out = '';
  const enc = (v: number) => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    let s = '';
    while (n >= 0x20) { s += String.fromCharCode((0x20 | (n & 0x1f)) + 63); n >>= 5; }
    return s + String.fromCharCode(n + 63);
  };
  for (const p of points) {
    const lat = Math.round(p.lat * 1e5), lng = Math.round(p.lng * 1e5);
    out += enc(lat - lastLat) + enc(lng - lastLng);
    lastLat = lat; lastLng = lng;
  }
  return out;
}

export function decodePolyline(str: string): LatLng[] {
  const pts: LatLng[] = [];
  let i = 0, lat = 0, lng = 0;
  while (i < str.length) {
    for (let k = 0; k < 2; k++) {
      let shift = 0, result = 0, b: number;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const d = result & 1 ? ~(result >> 1) : result >> 1;
      if (k === 0) lat += d; else lng += d;
    }
    pts.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return pts;
}
