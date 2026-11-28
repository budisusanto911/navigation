import { existsSync } from 'node:fs';
import { haversine } from '@nav/shared';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import type { WebSocket } from 'ws';
import { agentChatReqSchema } from '@nav/shared/schemas';
import { AiClient } from './ai';
import { Brain } from './brain';
import type { Config } from './config';
import { FreePlaces } from './providers/osm';
import { MockPlaces } from './providers/mock';
import { OsrmRouting } from './providers/osrm';
import { resolveMapsUrl } from './providers/url';
import { SessionStore } from './session';
import type { PlacesProvider, RoutingProvider } from './types';
import { attachSocket } from './ws';

export interface Overrides { routing?: RoutingProvider; places?: PlacesProvider; ai?: AiClient; rerouteCooldownMs?: number; minGpsIntervalMs?: number; logger?: boolean }

export async function buildApp(cfg: Config, o: Overrides = {}) {
  const app = Fastify({ logger: o.logger === false ? false : { level: 'info' } });
  const routing = o.routing ?? new OsrmRouting();
  const places = o.places ?? new FreePlaces(new MockPlaces());
  const ai = o.ai ?? new AiClient(cfg.ai);
  const brain = new Brain(ai, cfg.ai);
  const sessions = new SessionStore();

  await app.register(cors, { origin: cfg.corsOrigins.length ? cfg.corsOrigins : true });
  await app.register(websocket, { options: { maxPayload: 16 * 1024 } });

  const authed = (key: unknown) => !cfg.accessKey || key === cfg.accessKey;

  app.get('/health', async () => ({ ok: true, sessions: sessions.size }));

  app.register(async (api) => {
    api.addHook('onRequest', async (req, reply) => {
      if (!authed(req.headers['x-access-key'])) return reply.code(401).send({ error: 'unauthorized' });
    });
    api.get('/api/config', async () => ({
      maps: 'osm',
      ai: ai.enabled ? cfg.ai.provider : 'mock',
    }));
    api.get<{ Querystring: { q?: string } }>('/api/places/search', async (req) => {
      const q = (req.query.q ?? '').trim().slice(0, 120);
      if (q.length < 2) return { results: [] };
      return { results: await places.search(q).catch(() => []) };
    });
    api.get<{ Querystring: { lat?: string; lng?: string } }>('/api/places/reverse', async (req) => {
      const lat = Number(req.query.lat), lng = Number(req.query.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return { label: null };
      const rev = (places as { reverse?: (p: { lat: number; lng: number }) => Promise<string | undefined> }).reverse;
      const label = rev ? await rev.call(places, { lat, lng }).catch(() => undefined) : undefined;
      return { label: label ?? null };
    });
    api.get<{ Querystring: { lat?: string; lng?: string; heading?: string } }>('/api/places/turn-info', async (req) => {
      const lat = Number(req.query.lat), lng = Number(req.query.lng);
      const heading = req.query.heading !== undefined ? Number(req.query.heading) : undefined;
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return { landmarks: [] };
      const fn = (places as { turnInfo?: (p: { lat: number; lng: number }, h?: number) => Promise<{ landmarks: string[]; photoUrl?: string }> }).turnInfo;
      if (fn) return fn.call(places, { lat, lng }, heading).catch(() => ({ landmarks: [] }));
      const lm = await places.landmark({ lat, lng }).catch(() => undefined);
      return { landmarks: lm ? [lm] : [] };
    });
    api.post<{ Body: { url?: string } }>('/api/places/resolve-url', async (req, reply) => {
      const hit = await resolveMapsUrl(String(req.body?.url ?? '').slice(0, 500));
      return hit ?? reply.code(404).send({ error: 'not_resolved' });
    });
    api.post('/api/agent/chat', async (req, reply) => {
      const parsed = agentChatReqSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
      const { recommendArea, recommendPlaces, ...res } = await brain.agentChat(parsed.data);
      if (recommendPlaces?.length || recommendArea) {
        const recs: NonNullable<typeof res.recommendations> = [];
        const seen = new Set<string>();
        const areaHits = recommendArea ? await places.search(recommendArea).catch(() => []) : [];
        const areaCenter = areaHits[0] ? { lat: areaHits[0].lat, lng: areaHits[0].lng } : null;
        const nearArea = (hit: { lat: number; lng: number }) => !areaCenter || haversine(areaCenter, hit) <= 120_000;
        const tryAdd = (label: string, hit: { label: string; lat: number; lng: number }, category?: string, note?: string) => {
          if (!nearArea(hit)) return;
          const key = `${hit.lat.toFixed(4)},${hit.lng.toFixed(4)}`;
          if (seen.has(key)) return;
          seen.add(key);
          recs.push({ label, address: hit.label, lat: hit.lat, lng: hit.lng, category, note });
        };
        if (recommendPlaces?.length) {
          const resolved = await Promise.all(
            recommendPlaces.map(async (p) => {
              const area = p.area || recommendArea;
              const q1 = area ? `${p.name} ${area}` : p.name;
              const hits = await places.search(q1).catch(() => []);
              let hit = hits.find(nearArea);
              if (!hit && !area) hit = (await places.search(p.name).catch(() => []))[0];
              return { p, hit };
            }),
          );
          for (const { p, hit } of resolved) {
            if (hit) tryAdd(p.name, hit, p.category, p.note);
          }
        }
        if (!recs.length && areaHits.length) {
          for (const h of areaHits.slice(0, 4)) {
            tryAdd(h.label.split(',')[0] || h.label, h, 'Lokasi');
          }
        }
        if (recs.length) {
          // Best-effort Wikimedia Commons thumbnail for each verified coordinate (fast 1.5s cap)
          await Promise.all(
            recs.map(async (rec) => {
              try {
                const geoUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=geosearch&ggscoord=${rec.lat}|${rec.lng}&ggsradius=1000&gslimit=1&prop=imageinfo&iiprop=url&iiurlwidth=320&format=json`;
                const r = await fetch(geoUrl, { headers: { 'user-agent': 'AI-Navigation/0.1' }, signal: AbortSignal.timeout(1500) });
                if (!r.ok) return;
                const d = (await r.json()) as { query?: { pages?: Record<string, { imageinfo?: Array<{ thumburl?: string; url?: string }> }> } };
                const page = d.query?.pages ? Object.values(d.query.pages)[0] : undefined;
                rec.photoUrl = page?.imageinfo?.[0]?.thumburl || page?.imageinfo?.[0]?.url;
              } catch { /* optional photo */ }
            }),
          );
          res.recommendations = recs;
          res.quickReplies = recs.slice(0, 3).map((r) => `Ke ${r.label}`);
        }
      }
      return res;
    });
  });

  app.get<{ Querystring: { key?: string } }>('/ws', { websocket: true }, (socket: WebSocket, req) => {
    if (!authed(req.query.key)) { socket.close(4401, 'unauthorized'); return; }
    (socket as WebSocket & { alive?: boolean }).alive = true;
    socket.on('pong', () => { (socket as WebSocket & { alive?: boolean }).alive = true; });
    attachSocket(socket, { routing, places, brain, sessions, rerouteCooldownMs: o.rerouteCooldownMs, minGpsIntervalMs: o.minGpsIntervalMs, log: app.log });
  });

  // heartbeat: drop dead sockets (free-tier friendly)
  const hb = setInterval(() => {
    for (const c of app.websocketServer.clients as Set<WebSocket & { alive?: boolean }>) {
      if (c.alive === false) { c.terminate(); continue; }
      c.alive = false;
      c.ping();
    }
  }, 20_000);
  hb.unref();

  if (existsSync(cfg.webDist)) {
    await app.register(fastifyStatic, { root: cfg.webDist, wildcard: true });
  }

  app.addHook('onClose', async () => { clearInterval(hb); sessions.close(); });
  return app;
}
