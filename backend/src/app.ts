import { existsSync } from 'node:fs';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import type { WebSocket } from 'ws';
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
