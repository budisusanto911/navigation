import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { decodePolyline, offsetMeters, walkPolyline } from '@nav/shared';
import type { NavigationBundle, ServerMsg } from '@nav/shared';
import { AiClient, extractJson } from '../src/ai';
import { buildApp } from '../src/app';
import { compressRoutes, heuristicScore, routeMetrics } from '../src/compressor';
import { loadConfig } from '../src/config';
import { parseMapsUrl } from '../src/providers/url';
import { MockPlaces, MockRouting } from '../src/providers/mock';
import { draftSteps } from '../src/bundle';
import { normalizeIdQuery } from '../src/providers/osm';

const O = { lat: -6.2447, lng: 106.7993 };
const D = { lat: -6.2766, lng: 106.8138 };
const mockCfg = () => loadConfig({ AI_PROVIDER: 'mock' });

describe('compressor + scoring', () => {
  it('compresses 3 routes well under 400 tokens (~1600 chars)', async () => {
    const routes = await new MockRouting().compute({ origin: O, destination: D, vehicle: 'MOTOR', alternatives: true });
    const ms = routes.map(routeMetrics);
    expect(compressRoutes(ms).length).toBeLessThan(1600);
  });
  it('ranks simple main-road route above zig-zag gang shortcut', async () => {
    const [a, b] = (await new MockRouting().compute({ origin: O, destination: D, vehicle: 'MOTOR', alternatives: true })).map(routeMetrics);
    expect(a.turns).toBeLessThan(b.turns);
    expect(b.narrowRatio).toBeGreaterThan(0.3);
    expect(heuristicScore(a)).toBeGreaterThan(heuristicScore(b));
    expect(b.durationMin).toBeLessThanOrEqual(a.durationMin); // shortcut is faster but easier to get lost
  });
});

describe('AI client resilience', () => {
  const cfg = { provider: 'groq', primary: { baseUrl: 'http://x/v1', apiKey: 'k', model: 'm' }, fallback: null, pretripMs: 1000, realtimeMs: 300 };
  const call = (c: AiClient) => c.json({ system: 's', user: 'u', maxTokens: 10, timeoutMs: 300, validate: (r) => (r as { ok?: boolean })?.ok ? { ok: true } : null });

  it('HTTP 429 -> fallback result in <50ms', async () => {
    const c = new AiClient(cfg, (async () => new Response('', { status: 429 })) as typeof fetch);
    const t0 = Date.now();
    const r = await call(c);
    expect(r.source).toBe('fallback');
    expect(Date.now() - t0).toBeLessThan(50);
  });
  it('slow provider is aborted at the timeout', async () => {
    const slow = ((_u: unknown, init?: RequestInit) => new Promise((_res, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('abort'))))) as unknown as typeof fetch;
    const t0 = Date.now();
    const r = await call(new AiClient(cfg, slow));
    expect(r.source).toBe('fallback');
    expect(Date.now() - t0).toBeLessThan(600);
  });
  it('parses fenced JSON + reports tokens', async () => {
    const ok = (async () => new Response(JSON.stringify({ choices: [{ message: { content: '```json\n{"ok":true}\n```' } }], usage: { total_tokens: 42 } }))) as unknown as typeof fetch;
    const r = await call(new AiClient(cfg, ok));
    expect(r.source).toBe('ai');
    expect(r.tokens).toBe(42);
    expect(extractJson('blah {"a":1} tail')).toEqual({ a: 1 });
  });
  it('primary 429 -> secondary succeeds', async () => {
    let n = 0;
    const f = (async () => (n++ === 0 ? new Response('', { status: 429 }) : new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] })))) as unknown as typeof fetch;
    const r = await call(new AiClient({ ...cfg, fallback: { baseUrl: 'http://y/v1', apiKey: '', model: 'm2' } }, f));
    expect(r.source).toBe('ai');
  });
});

describe('maps url + osm query normalization', () => {
  it('extracts coords from long maps urls', () => {
    expect(parseMapsUrl('https://www.google.com/maps/place/Blok+M+Plaza/@-6.2447,106.7993,17z/data=!3d-6.2450!4d106.7990')).toMatchObject({ label: 'Blok M Plaza', lat: -6.245, lng: 106.799 });
    expect(parseMapsUrl('https://maps.google.com/?q=-6.2,106.8')).toMatchObject({ lat: -6.2, lng: 106.8 });
    expect(parseMapsUrl('https://example.com')).toBeNull();
  });
  it('normalizes Indonesian place typos/abbreviations', () => {
    expect(normalizeIdQuery('psar serpong')).toBe('pasar serpong');
    expect(normalizeIdQuery('kvl kademangan')).toBe('kavling kademangan');
  });
});

describe('bundle drafting', () => {
  it('maps maneuvers monotonically onto the polyline and adds lookahead lane hints', async () => {
    const [a] = await new MockRouting().compute({ origin: O, destination: D, vehicle: 'MOTOR', alternatives: true });
    const { steps } = draftSteps(a);
    expect(steps.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < steps.length; i++) expect(steps[i].polyIdx).toBeGreaterThanOrEqual(steps[i - 1].polyIdx);
    expect(steps.some((s) => s.isHighRisk)).toBe(true);
  });
});

// ---------- end-to-end over a real WebSocket ----------
const mockOpts = () => ({ logger: false, rerouteCooldownMs: 0, minGpsIntervalMs: 0, routing: new MockRouting(), places: new MockPlaces() });
async function connect(port: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const inbox: ServerMsg[] = [];
  const waiters: Array<{ t: string; res: (m: ServerMsg) => void }> = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d.toString()) as ServerMsg;
    const i = waiters.findIndex((w) => w.t === m.type);
    if (i >= 0) waiters.splice(i, 1)[0].res(m); else inbox.push(m);
  });
  await new Promise((r) => ws.on('open', r));
  const next = <T extends ServerMsg['type']>(t: T, ms = 4000) => new Promise<Extract<ServerMsg, { type: T }>>((res, rej) => {
    const i = inbox.findIndex((m) => m.type === t);
    if (i >= 0) return res(inbox.splice(i, 1)[0] as never);
    const to = setTimeout(() => rej(new Error('timeout waiting ' + t)), ms);
    waiters.push({ t, res: (m) => { clearTimeout(to); res(m as never); } });
  });
  return { ws, inbox, next, send: (m: unknown) => ws.send(JSON.stringify(m)) };
}

describe('e2e websocket (mock mode)', () => {
  it('plan -> select -> drive: turn alerts, arrival; wrong turn -> reroute; clarify; bad input', async () => {
    const app = await buildApp(mockCfg(), mockOpts());
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;
    const c = await connect(port);
    try {
      c.send({ type: 'session:plan', payload: { origin: O, destination: D, destinationName: 'Kemang', vehicle: 'MOTOR', pref: 'ANTI_NYASAR' } });
      const opts = await c.next('route:options');
      expect(opts.payload.routes.length).toBe(3);
      expect(opts.payload.recommendedId).toBe('A');
      const sessionId = opts.payload.sessionId;

      c.send({ type: 'route:select', payload: { sessionId, routeId: 'A' } });
      const b = await c.next('nav:bundle');
      const bundle: NavigationBundle = b.payload.bundle;
      expect(bundle.steps.length).toBeGreaterThan(2);

      const pts = walkPolyline(decodePolyline(bundle.polyline), 25);
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        c.send({ type: 'gps:update', payload: { sessionId, lat: p.lat, lng: p.lng, speedMps: 8, heading: p.heading, accuracy: 5 } });
        await new Promise((r) => setTimeout(r, 4));
      }
      await new Promise((r) => setTimeout(r, 200));
      const stages = c.inbox.filter((m) => m.type === 'nav:turn_alert').map((m) => (m as Extract<ServerMsg, { type: 'nav:turn_alert' }>).payload.stage);
      expect(stages).toContain('PREP');
      expect(stages).toContain('NOW');
      expect(c.inbox.some((m) => m.type === 'nav:arrived')).toBe(true);
    } finally {
      c.ws.close();
      await app.close();
    }
  }, 120_000);

  it('wrong turn triggers reroute; clarify works; garbage is rejected', async () => {
    const app = await buildApp(mockCfg(), mockOpts());
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;
    const c = await connect(port);
    try {
      c.send('not json' as never); c.ws.send('{"type":"nope"}');
      expect((await c.next('error')).payload.code).toBe('bad_message');

      c.send({ type: 'session:plan', payload: { origin: O, destination: D, vehicle: 'CAR', pref: 'FASTEST' } });
      const opts = await c.next('route:options');
      const sessionId = opts.payload.sessionId;
      c.send({ type: 'route:select', payload: { sessionId, routeId: 'A' } });
      const bundle = (await c.next('nav:bundle')).payload.bundle;
      const pts = walkPolyline(decodePolyline(bundle.polyline), 25);
      const fix = (p: { lat: number; lng: number }) => ({ type: 'gps:update', payload: { sessionId, lat: p.lat, lng: p.lng, speedMps: 8, heading: 0, accuracy: 5 } });

      for (let i = 0; i < 4; i++) { c.send(fix(pts[i])); await new Promise((r) => setTimeout(r, 160)); }
      for (let k = 0; k < 4; k++) { c.send(fix(offsetMeters(pts[4 + k], 0, 90))); await new Promise((r) => setTimeout(r, 160)); }
      const det = await c.next('nav:wrong_turn');
      expect(det.payload.status).toBe('DETECTED');
      const rec = await c.next('nav:wrong_turn');
      expect(rec.payload.status).toBe('RECOVERED');
      expect(rec.payload.newBundle?.routeId).toBe('rr1');

      c.send({ type: 'nav:clarify', payload: { sessionId, lat: O.lat, lng: O.lng } });
      const cl = await c.next('nav:clarify_reply');
      expect(cl.payload.spoken.length).toBeGreaterThan(5);
    } finally {
      c.ws.close();
      await app.close();
    }
  }, 60_000);

  it('POST /api/agent/chat extracts trip intent & validates payload', async () => {
    const app = await buildApp(mockCfg(), mockOpts());
    try {
      const bad = await app.inject({ method: 'POST', url: '/api/agent/chat', payload: { message: '' } });
      expect(bad.statusCode).toBe(400);

      const res = await app.inject({
        method: 'POST',
        url: '/api/agent/chat',
        payload: {
          message: 'Antar ke Kemang naik mobil yang tercepat',
          context: { vehicle: 'MOTOR', pref: 'ANTI_NYASAR', phase: 'plan' },
        },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.intent).toBe('SET_TRIP');
      expect(body.destQuery.toLowerCase()).toContain('kemang');
      expect(body.vehicle).toBe('CAR');
      expect(body.pref).toBe('FASTEST');
      expect(body.shouldPlan).toBe(true);
    } finally {
      await app.close();
    }
  });
});
