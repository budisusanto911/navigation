import { cumulative, haversine, offsetMeters } from '@nav/shared';
import type { LatLng } from '@nav/shared';
import type { PlacesProvider, RawRoute, RawStep, RouteRequest, RoutingProvider } from '../types';

interface V { f: number; side: number; maneuver: string; text: string; road: string }

const ZIG_ROADS = ['Gg. Mawar', 'Jl. Kemuning Raya', 'Gg. Melati II', 'Jl. Cempaka Putih', 'Gg. Anggrek', 'Jl. Damai Sentosa', 'Gg. Flamboyan'];

/** Procedural, realistic-feeling mock routes for ANY origin/destination (no API key, no billing). */
export class MockRouting implements RoutingProvider {
  readonly name = 'mock';

  async compute(req: RouteRequest): Promise<RawRoute[]> {
    const { origin: o, destination: d } = req;
    const dn = (d.lat - o.lat) * 111320;
    const de = (d.lng - o.lng) * 111320 * Math.cos((o.lat * Math.PI) / 180);
    const L = Math.max(300, Math.hypot(dn, de));
    const norm = Math.hypot(dn, de) || 1;
    const u = { n: dn / norm, e: de / norm };
    const pt = (f: number, side: number): LatLng => offsetMeters(o, f * dn + side * L * -u.e, f * de + side * L * u.n);

    const A: V[] = [
      { f: 0, side: 0, maneuver: 'DEPART', text: 'Mulai ke Jl. Jenderal Sudirman', road: 'Jl. Jenderal Sudirman' },
      { f: 0.3, side: 0, maneuver: 'FORK_LEFT', text: 'Ambil jalur kiri ke Jl. Jenderal Sudirman, hindari flyover', road: 'Jl. Jenderal Sudirman' },
      { f: 0.55, side: 0, maneuver: 'TURN_RIGHT', text: 'Belok kanan ke Jl. Prof. Dr. Satrio', road: 'Jl. Prof. Dr. Satrio' },
      { f: 0.85, side: 0.08, maneuver: 'TURN_LEFT', text: 'Belok kiri ke Jl. Tujuan Raya', road: 'Jl. Tujuan Raya' },
    ];
    const B: V[] = [{ f: 0, side: 0, maneuver: 'DEPART', text: 'Mulai ke Gg. Mawar', road: 'Gg. Mawar' }];
    for (let k = 0; k < 7; k++) {
      const road = ZIG_ROADS[k];
      const m = k % 2 === 0 ? 'TURN_LEFT' : 'TURN_RIGHT';
      B.push({ f: 0.08 + k * 0.12, side: k % 2 === 0 ? -0.05 : 0.05, maneuver: m, text: `${m === 'TURN_LEFT' ? 'Belok kiri' : 'Belok kanan'} ke ${road}`, road });
    }
    const C: V[] = [
      { f: 0, side: 0, maneuver: 'DEPART', text: 'Mulai ke Jl. Lingkar', road: 'Jl. Lingkar' },
      { f: 0.2, side: 0.2, maneuver: 'FORK_RIGHT', text: 'Ambil jalur kanan menuju Jl. Lingkar Selatan', road: 'Jl. Lingkar Selatan' },
      { f: 0.45, side: 0.28, maneuver: 'ROUNDABOUT_RIGHT', text: 'Masuk bundaran ke Jl. Lingkar Selatan', road: 'Jl. Lingkar Selatan' },
      { f: 0.7, side: 0.22, maneuver: 'TURN_LEFT', text: 'Belok kiri ke Jl. Tujuan Raya', road: 'Jl. Tujuan Raya' },
      { f: 0.88, side: 0.1, maneuver: 'TURN_LEFT', text: 'Belok kiri ke Jl. Tujuan Raya', road: 'Jl. Tujuan Raya' },
    ];

    const build = (id: string, vs: V[], speed: number): RawRoute => {
      const verts = vs.map((v) => pt(v.f, v.side));
      verts.push(d);
      const poly: LatLng[] = [];
      for (let i = 0; i < verts.length - 1; i++) {
        const a = verts[i], b = verts[i + 1];
        const n = Math.max(1, Math.ceil(haversine(a, b) / 40));
        for (let k = 0; k < n; k++) poly.push({ lat: a.lat + ((b.lat - a.lat) * k) / n, lng: a.lng + ((b.lng - a.lng) * k) / n });
      }
      poly.push(d);
      const steps: RawStep[] = vs.map((v, i) => ({
        maneuver: v.maneuver, instruction: v.text, roadName: v.road, start: verts[i], distanceM: haversine(verts[i], verts[i + 1]),
      }));
      steps.push({ maneuver: 'STRAIGHT', instruction: 'Tujuan ada di sebelah kanan', roadName: '', start: d, distanceM: 0 });
      const len = cumulative(poly).at(-1) ?? 0;
      return { id, durationSec: len / speed, distanceM: len, poly, steps };
    };

    const all = [build('A', A, 5.8), build('B', B, 8.8), build('C', C, 7.2)];
    return req.alternatives ? all : [all[0]];
  }
}

const POIS: Array<{ label: string; lat: number; lng: number }> = [
  { label: 'Blok M Plaza, Jakarta Selatan', lat: -6.2447, lng: 106.7993 },
  { label: 'Kemang, Jakarta Selatan', lat: -6.2766, lng: 106.8138 },
  { label: 'Monas, Jakarta Pusat', lat: -6.1754, lng: 106.8272 },
  { label: 'Senayan City, Jakarta', lat: -6.2272, lng: 106.7973 },
  { label: 'Bundaran HI, Jakarta', lat: -6.1951, lng: 106.823 },
  { label: 'Grand Indonesia, Jakarta', lat: -6.195, lng: 106.8199 },
  { label: 'Stasiun Gambir, Jakarta', lat: -6.1766, lng: 106.8306 },
  { label: 'Pondok Indah Mall, Jakarta', lat: -6.2656, lng: 106.7836 },
  { label: 'Kota Tua, Jakarta', lat: -6.1352, lng: 106.8133 },
  { label: 'Bandara Soekarno-Hatta', lat: -6.1256, lng: 106.6559 },
];
const LANDMARKS = ['SPBU Pertamina', 'Indomaret', 'Alfamart', 'Masjid Al-Ikhlas', 'Bank BCA', 'Apotek K-24', 'Warung Padang', 'Bengkel Motor'];

export class MockPlaces implements PlacesProvider {
  readonly name = 'mock';
  async search(q: string) {
    const s = q.trim().toLowerCase();
    return POIS.filter((p) => p.label.toLowerCase().includes(s)).slice(0, 6);
  }
  async landmark(p: LatLng): Promise<string | undefined> {
    const h = Math.abs(Math.round(p.lat * 1e4) * 31 + Math.round(p.lng * 1e4) * 17);
    return h % 7 === 0 ? undefined : LANDMARKS[h % LANDMARKS.length];
  }
}
