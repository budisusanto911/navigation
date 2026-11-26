import { describe, expect, it } from 'vitest';
import {
  NavEngine, cumulative, decodePolyline, encodePolyline, haversine, lookaheadHint, offsetMeters,
  walkPolyline, nearestOnPolyline, alertFromEvent,
} from '../src/index';
import type { EnrichedStep, GpsFix, LatLng, NavigationBundle } from '../src/index';

const O: LatLng = { lat: -6.2441, lng: 106.7998 };

/** straight north line with an eastward turn: 0..1000m north, then 1000m east */
function makeBundle(): NavigationBundle {
  const a = O;
  const b = offsetMeters(O, 1000, 0);
  const c = offsetMeters(b, 0, 1000);
  const poly = [a, offsetMeters(O, 500, 0), b, offsetMeters(b, 0, 500), c];
  const mk = (index: number, polyIdx: number, maneuver: string, p: LatLng, hr = false): EnrichedStep => ({
    index, lat: p.lat, lng: p.lng, polyIdx, maneuver, roadName: 'Jl. Tes', distanceMeters: 500,
    landmark: 'SPBU Pertamina', lane: maneuver.includes('RIGHT') ? 'RIGHT' : 'LEFT', isHighRisk: hr,
    prep300: 'belok kanan ke Jl. Tes.', near100: 'Sebentar lagi belok kanan dekat SPBU Pertamina.', now30: 'Belok kanan sekarang.',
  });
  return {
    routeId: 'r1', polyline: encodePolyline(poly), destination: c, distanceMeters: 2000, durationSec: 300,
    steps: [mk(0, 2, 'TURN_RIGHT', b)],
  };
}

const fix = (p: LatLng, speed = 8, heading = 0, accuracy = 5): GpsFix => ({ lat: p.lat, lng: p.lng, speedMps: speed, heading, accuracy });

describe('geo', () => {
  it('haversine ~111km per degree lat', () => {
    expect(haversine({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeGreaterThan(111000);
    expect(haversine({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeLessThan(111400);
  });
  it('polyline encode/decode round-trips within 1.5m', () => {
    const pts = [O, offsetMeters(O, 300, 120), offsetMeters(O, 900, -50)];
    const back = decodePolyline(encodePolyline(pts));
    expect(back.length).toBe(3);
    back.forEach((p, i) => expect(haversine(p, pts[i])).toBeLessThan(1.5));
  });
  it('nearestOnPolyline reports perpendicular distance', () => {
    const poly = [O, offsetMeters(O, 1000, 0)];
    const n = nearestOnPolyline(poly, cumulative(poly), offsetMeters(O, 400, 20));
    expect(n.dist).toBeGreaterThan(19);
    expect(n.dist).toBeLessThan(21);
    expect(n.along).toBeGreaterThan(395);
  });
  it('lookahead lane hint', () => {
    expect(lookaheadHint('LEFT', 'RIGHT', 120)).toContain('kanan');
    expect(lookaheadHint('LEFT', 'RIGHT', 500)).toBeUndefined();
  });
});

describe('NavEngine', () => {
  it('fires PREP, NEAR, NOW exactly once each, in order, then ARRIVED', () => {
    const e = new NavEngine(makeBundle());
    const pts = walkPolyline(e.poly, 8);
    const seq: string[] = [];
    for (const p of pts) {
      for (const ev of e.update(fix(p, 8, p.heading))) {
        if (ev.type === 'turn') seq.push(ev.stage);
        if (ev.type === 'confirmed') seq.push('CONFIRMED');
        if (ev.type === 'arrived') seq.push('ARRIVED');
        expect(ev.type).not.toBe('off_route');
      }
    }
    expect(seq).toEqual(['PREP', 'NEAR', 'NOW', 'CONFIRMED', 'ARRIVED']);
  });

  it('uses larger distances at high speed and for high-risk steps', () => {
    const b = makeBundle();
    b.steps[0].isHighRisk = true;
    const e = new NavEngine(b);
    let firstPrep = 0;
    for (const p of walkPolyline(e.poly, 5)) {
      for (const ev of e.update(fix(p, 8, p.heading))) if (ev.type === 'turn' && ev.stage === 'PREP' && !firstPrep) firstPrep = ev.distanceMeters;
    }
    expect(firstPrep).toBeGreaterThan(300);
  });

  it('single GPS jitter spike does NOT trigger off-route', () => {
    const e = new NavEngine(makeBundle());
    const pts = walkPolyline(e.poly, 10);
    const all = [];
    for (let i = 0; i < 20; i++) all.push(...e.update(fix(pts[i], 8, 0)));
    all.push(...e.update(fix(offsetMeters(pts[20], 0, 50), 8, 0)));
    for (let i = 21; i < 30; i++) all.push(...e.update(fix(pts[i], 8, 0)));
    expect(all.some((x) => x.type === 'off_route')).toBe(false);
  });

  it('sustained deviation triggers off-route once', () => {
    const e = new NavEngine(makeBundle());
    const pts = walkPolyline(e.poly, 10);
    const all = [];
    for (let i = 0; i < 10; i++) all.push(...e.update(fix(pts[i], 8, 0)));
    for (let k = 0; k < 6; k++) all.push(...e.update(fix(offsetMeters(pts[10 + k], 0, 60), 8, 0)));
    expect(all.filter((x) => x.type === 'off_route').length).toBe(1);
  });

  it('stationary jitter near route never triggers off-route', () => {
    const e = new NavEngine(makeBundle());
    const p = offsetMeters(O, 100, 45);
    const evs = [];
    for (let i = 0; i < 10; i++) evs.push(...e.update(fix(p, 0, 0, 5)));
    expect(evs.some((x) => x.type === 'off_route')).toBe(false);
  });

  it('restore() prevents re-firing passed steps (session:resume)', () => {
    const e = new NavEngine(makeBundle());
    e.restore(1);
    const evs = [];
    for (const p of walkPolyline(e.poly, 8)) evs.push(...e.update(fix(p, 8, p.heading)));
    expect(evs.filter((x) => x.type === 'turn').length).toBe(0);
  });

  it('alertFromEvent builds spoken instruction', () => {
    const b = makeBundle();
    const a = alertFromEvent({ stepIndex: 0, stage: 'PREP', distanceMeters: 297, step: b.steps[0] });
    expect(a.instruction).toMatch(/300 meter lagi/);
  });

  it('update() stays well under 10ms on a 5000-point polyline', () => {
    const big: LatLng[] = [];
    for (let i = 0; i < 5000; i++) big.push(offsetMeters(O, i * 10, Math.sin(i / 20) * 30));
    const b = makeBundle();
    b.polyline = encodePolyline(big);
    b.steps = [];
    b.destination = big[big.length - 1];
    const e = new NavEngine(b);
    const t0 = performance.now();
    for (let i = 0; i < 200; i++) e.update(fix(big[i * 5], 10, 0));
    const per = (performance.now() - t0) / 200;
    expect(per).toBeLessThan(10);
  });
});
