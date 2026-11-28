import type { WebSocket } from 'ws';
import {
  NavEngine, WRONG_TURN_INSTANT, alertFromEvent, arrivedText, clarifyText, confirmedText,
} from '@nav/shared';
import type { ClientMsg, GpsFix, PlanPayload, ServerMsg } from '@nav/shared';
import { parseClientMsg } from '@nav/shared/schemas';
import type { Brain } from './brain';
import { prepareBundle } from './prepare';
import type { Session, SessionStore } from './session';
import type { PlacesProvider, RoutingProvider } from './types';

export interface WsDeps {
  routing: RoutingProvider;
  places: PlacesProvider;
  brain: Brain;
  sessions: SessionStore;
  rerouteCooldownMs?: number;
  minGpsIntervalMs?: number;
  log?: { warn: (o: unknown, m?: string) => void };
}

export function attachSocket(sock: WebSocket, d: WsDeps): void {
  const cooldown = d.rerouteCooldownMs ?? 10_000;
  const minGps = d.minGpsIntervalMs ?? 150;
  let lastGps = 0;
  const send = (m: ServerMsg) => { if (sock.readyState === 1) sock.send(JSON.stringify(m)); };
  const err = (code: string, message: string, recoverable = true) => send({ type: 'error', payload: { code, message, recoverable } });

  async function onPlan(p: PlanPayload) {
    const s = d.sessions.create(p);
    let raws;
    try {
      raws = await d.routing.compute({ origin: p.origin, destination: p.destination, via: p.via, vehicle: p.vehicle, avoidTolls: p.avoidTolls, alternatives: true });
    } catch {
      return err('routes_unavailable', 'Rute tidak tersedia. Coba lagi sebentar.');
    }
    s.routes = new Map(raws.map((r) => [r.id, r]));
    const a = await d.brain.analyzeRoutes(raws, p.vehicle, p.pref);
    send({ type: 'route:options', payload: { sessionId: s.id, recommendedId: a.recommendedId, routes: a.options, telemetry: a.telemetry } });
  }

  async function onSelect(sessionId: string, routeId: string) {
    const s = d.sessions.get(sessionId);
    const raw = s?.routes.get(routeId);
    if (!s || !raw) return err('unknown_route', 'Sesi/rute tidak ditemukan, rencanakan ulang.');
    const { bundle, telemetry } = await prepareBundle(d, raw, routeId, s.plan.destination, s.plan.destinationName, true);
    s.bundle = bundle;
    s.engine = new NavEngine(bundle);
    s.lastReroute = 0;
    send({ type: 'nav:bundle', payload: { sessionId: s.id, bundle, telemetry } });
  }

  async function reroute(s: Session, fix: GpsFix) {
    const now = Date.now();
    if (s.rerouting || now - s.lastReroute < cooldown) { s.engine?.rearmOffRoute(); return; }
    s.rerouting = true;
    s.lastReroute = now;
    send({ type: 'nav:wrong_turn', payload: { status: 'DETECTED', spoken: WRONG_TURN_INSTANT, banner: 'Keluar jalur' } });
    try {
      const raws = await d.routing.compute({
        origin: { lat: fix.lat, lng: fix.lng }, destination: s.plan.destination, vehicle: s.plan.vehicle, avoidTolls: s.plan.avoidTolls, alternatives: false,
      });
      const raw = raws[0];
      if (!raw) throw new Error('no route');
      const oldEta = s.bundle?.durationSec ?? raw.durationSec;
      const { bundle } = await prepareBundle(d, raw, `rr${++s.rerouteSeq}`, s.plan.destination, s.plan.destinationName, false);
      const rec = await d.brain.recovery(bundle.steps[0], Math.round((raw.durationSec - oldEta) / 60));
      s.bundle = bundle;
      s.engine = new NavEngine(bundle);
      send({ type: 'nav:wrong_turn', payload: { status: 'RECOVERED', spoken: rec.spoken, banner: rec.banner, newBundle: bundle } });
    } catch {
      s.engine?.rearmOffRoute();
      err('reroute_failed', 'Gagal mencari rute baru. Terus jalan pelan, saya coba lagi.');
    } finally {
      s.rerouting = false;
    }
  }

  function onGps(p: GpsFix & { sessionId: string }) {
    const now = Date.now();
    if (now - lastGps < minGps) return; // per-socket rate limit
    lastGps = now;
    const s = d.sessions.get(p.sessionId);
    if (!s?.engine || s.rerouting) return;
    for (const ev of s.engine.update(p)) {
      if (ev.type === 'turn') send({ type: 'nav:turn_alert', payload: alertFromEvent(ev) });
      else if (ev.type === 'confirmed') send({ type: 'nav:confirmed', payload: { roadName: ev.roadName, ...confirmedText(ev.roadName, ev.nextDistMeters) } });
      else if (ev.type === 'arrived') send({ type: 'nav:arrived', payload: { spoken: arrivedText(s.plan.destinationName), destinationName: s.plan.destinationName } });
      else void reroute(s, p);
    }
  }

  function onClarify(sessionId: string) {
    const s = d.sessions.get(sessionId);
    const e = s?.engine;
    if (!e) return err('no_nav', 'Navigasi belum dimulai.');
    const step = e.steps[e.stepIdx];
    const c = clarifyText(step, e.progress.distToNext);
    send({ type: 'nav:clarify_reply', payload: { ...c, lane: step?.lane, landmark: step?.landmark } });
  }

  async function onAvoidAhead(sessionId: string, lat: number, lng: number) {
    const s = d.sessions.get(sessionId);
    if (!s) return err('no_nav', 'Navigasi belum dimulai.');
    try {
      const raws = await d.routing.compute({
        origin: { lat, lng }, destination: s.plan.destination, vehicle: s.plan.vehicle, avoidTolls: s.plan.avoidTolls, alternatives: true,
      });
      const curRoad = s.engine?.steps[s.engine.stepIdx]?.roadName;
      const alt = raws.find((r) => r.id !== s.bundle?.routeId && r.steps.some((st) => st.roadName && st.roadName !== curRoad)) ?? raws[1] ?? raws[0];
      if (!alt || raws.length < 2) {
        return send({ type: 'nav:clarify_reply', payload: { spoken: 'Belum ada jalur alternatif lain di sekitar sini. Tetap jalan pelan dan hati-hati.', banner: 'Tidak ada jalur lain' } });
      }
      const { bundle } = await prepareBundle(d, alt, `alt${++s.rerouteSeq}`, s.plan.destination, s.plan.destinationName, false);
      s.bundle = bundle;
      s.engine = new NavEngine(bundle);
      const via = bundle.steps.find((st) => st.roadName)?.roadName;
      const spoken = `Oke, hindari jalan depan. Pindah ke jalur alternatif${via ? ' lewat ' + via : ''}.`;
      send({ type: 'nav:wrong_turn', payload: { status: 'RECOVERED', spoken, banner: `✓ Jalur alternatif${via ? ': ' + via : ''}`, newBundle: bundle } });
    } catch {
      err('reroute_failed', 'Gagal mencari jalur alternatif. Coba lagi sebentar.');
    }
  }

  sock.on('message', (data) => {
    const msg: ClientMsg | null = parseClientMsg(data.toString());
    if (!msg) return err('bad_message', 'Format pesan tidak valid.');
    const run = (f: Promise<void> | void) => Promise.resolve(f).catch((e) => { d.log?.warn(e, 'ws handler failed'); err('internal', 'Terjadi kesalahan server.'); });
    switch (msg.type) {
      case 'ping': return send({ type: 'pong', payload: {} });
      case 'session:plan': return void run(onPlan(msg.payload));
      case 'route:select': return void run(onSelect(msg.payload.sessionId, msg.payload.routeId));
      case 'gps:update': return onGps(msg.payload);
      case 'nav:clarify': return onClarify(msg.payload.sessionId);
      case 'nav:avoid_ahead': return void run(onAvoidAhead(msg.payload.sessionId, msg.payload.lat, msg.payload.lng));
      case 'session:resume': {
        const s = d.sessions.get(msg.payload.sessionId);
        if (s?.engine) s.engine.restore(msg.payload.stepIndex);
        return send({ type: 'session:resumed', payload: { sessionId: msg.payload.sessionId, ok: !!s?.engine } });
      }
    }
  });
}
