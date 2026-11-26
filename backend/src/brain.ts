import { createHash } from 'node:crypto';
import { encodePolyline, maneuverPhrase, simplify, wrongTurnRecovered } from '@nav/shared';
import type { EnrichedStep, RouteOption, Telemetry, Vehicle } from '@nav/shared';
import type { AiClient } from './ai';
import type { Config } from './config';
import { compressRoutes, fallbackReason, fallbackRecommend, heuristicScore, routeMetrics } from './compressor';
import type { Metrics } from './compressor';
import { Lru } from './lru';
import type { DraftStep, Texts } from './bundle';
import type { RawRoute } from './types';

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;
const str = (x: unknown, max: number): string | null => (typeof x === 'string' && x.trim() && x.length <= max ? x.trim() : null);

interface Item { score: number; badge: string; reason: string }
interface Analysis { recommendedId: string; items: Record<string, Item> }

const SYS_ROUTE = 'Kamu co-pilot navigasi Indonesia anti-nyasar. Balas HANYA JSON valid.';
const SYS_TURN = 'Kamu co-pilot navigasi Indonesia anti-nyasar. Tulis instruksi suara super jelas untuk awam (jika hr=1 beri peringatan JANGAN ambil jalur lain, sebut patokan lm jika ada). Tanpa jarak, tanpa markdown. Balas HANYA JSON valid.';
const SYS_RECOVER = 'Co-pilot navigasi tenang. 1-2 kalimat pendek (<20 kata) bahasa Indonesia natural. Jangan suruh mundur/putar balik berbahaya. Balas JSON {"spoken":"...","banner":"..."}.';

export class Brain {
  private cache = new Lru<{ a: Analysis; tel: Telemetry }>(100, 30 * 60_000);
  constructor(private ai: AiClient, private cfg: Config['ai']) {}

  async analyzeRoutes(raws: RawRoute[], vehicle: Vehicle, pref: string) {
    const ms = raws.map(routeMetrics);
    const fb: Analysis = {
      recommendedId: fallbackRecommend(ms, pref),
      items: Object.fromEntries(ms.map((m) => [m.id, { score: heuristicScore(m), badge: '', reason: fallbackReason(m) }])),
    };
    let analysis = fb;
    let tel: Telemetry = { aiMs: 0, tokens: 0, cached: false, provider: 'template' };

    if (this.ai.enabled) {
      const compact = compressRoutes(ms);
      const key = createHash('sha256').update(`${compact}|${vehicle}|${pref}`).digest('hex');
      const hit = this.cache.get(key);
      if (hit) {
        analysis = hit.a;
        tel = { ...hit.tel, cached: true, aiMs: 0 };
      } else {
        const ids = new Set(ms.map((m) => m.id));
        const r = await this.ai.json<Analysis>({
          system: SYS_ROUTE,
          user: `Mode:${vehicle},Pref:${pref}. Rute:${compact}. Kembalikan {"recommendedId":"...","routes":[{"id":"...","antiNyasarScore":0-100,"badge":"Paling Mudah|Tercepat|Hindari Gang","reason":"maks 18 kata bahasa santai jelas"}]}`,
          maxTokens: 300,
          timeoutMs: this.cfg.pretripMs,
          validate: (raw) => {
            if (!isObj(raw) || !Array.isArray(raw.routes)) return null;
            const items: Record<string, Item> = { ...fb.items };
            let ok = 0;
            for (const x of raw.routes) {
              if (!isObj(x) || typeof x.id !== 'string' || !ids.has(x.id)) continue;
              const score = typeof x.antiNyasarScore === 'number' ? Math.round(Math.max(0, Math.min(100, x.antiNyasarScore))) : items[x.id].score;
              items[x.id] = { score, badge: str(x.badge, 24) ?? '', reason: str(x.reason, 160) ?? items[x.id].reason };
              ok++;
            }
            if (!ok) return null;
            const rec = typeof raw.recommendedId === 'string' && ids.has(raw.recommendedId) ? raw.recommendedId : fb.recommendedId;
            return { recommendedId: rec, items };
          },
        });
        tel = { aiMs: r.ms, tokens: r.tokens, cached: false, provider: r.source === 'ai' ? r.provider : 'template' };
        if (r.data) {
          analysis = r.data;
          this.cache.set(key, { a: r.data, tel });
        }
      }
    }

    const fastest = [...ms].sort((a, b) => a.durationMin - b.durationMin)[0]?.id;
    const options: RouteOption[] = ms.map((m: Metrics, i) => {
      const it = analysis.items[m.id];
      const badge = it.badge || (m.id === analysis.recommendedId ? 'Paling Mudah' : m.id === fastest ? 'Tercepat' : m.narrowRatio > 0.3 ? 'Banyak Jalan Kecil' : 'Alternatif');
      return {
        id: m.id,
        durationMin: m.durationMin,
        distanceKm: m.distanceKm,
        turnCount: m.turns,
        complexCount: m.complex,
        narrowRatio: Math.round(m.narrowRatio * 100) / 100,
        antiNyasarScore: it.score,
        badge,
        reason: it.reason,
        mainRoads: m.mainRoads,
        polyline: encodePolyline(simplify(raws[i].poly, 10)),
      };
    });
    return { recommendedId: analysis.recommendedId, options, telemetry: tel };
  }

  /** One batched call for all critical steps (<=12). Falls back to deterministic templates per missing step. */
  async enrichTurns(steps: DraftStep[]): Promise<{ texts: Map<number, Texts>; telemetry: Telemetry }> {
    const texts = new Map<number, Texts>();
    const none: Telemetry = { aiMs: 0, tokens: 0, cached: false, provider: 'template' };
    if (!this.ai.enabled || steps.length === 0) return { texts, telemetry: none };
    const subset = steps.slice(0, 12);
    const payload = subset.map((s) => ({
      i: s.index, m: s.maneuver, road: s.roadName || undefined, lm: s.landmark, hr: s.isHighRisk ? 1 : undefined,
      nextM: steps[s.index + 1]?.maneuver,
    }));
    const r = await this.ai.json<Map<number, Texts>>({
      system: SYS_TURN,
      user: `Langkah penting:${JSON.stringify(payload)}. Kembalikan {"steps":[{"i":0,"prep300":"maks 14 kata","near100":"maks 14 kata sebut patokan lm jika ada","now30":"maks 6 kata"}]}`,
      maxTokens: 450,
      timeoutMs: this.cfg.pretripMs,
      validate: (raw) => {
        if (!isObj(raw) || !Array.isArray(raw.steps)) return null;
        const m = new Map<number, Texts>();
        for (const x of raw.steps) {
          if (!isObj(x) || typeof x.i !== 'number') continue;
          const prep = str(x.prep300, 140), near = str(x.near100, 140), now = str(x.now30, 80);
          if (prep && near && now) m.set(x.i, { prep, near, now });
        }
        return m.size ? m : null;
      },
    });
    return { texts: r.data ?? texts, telemetry: { aiMs: r.ms, tokens: r.tokens, cached: false, provider: r.source === 'ai' ? r.provider : 'template' } };
  }

  /** Realtime (2.5s) calming sentence for wrong-turn recovery. Never throws. */
  async recovery(first: EnrichedStep | undefined, extraMin: number): Promise<{ spoken: string; banner: string; telemetry: Telemetry }> {
    const fb = { spoken: wrongTurnRecovered(first), banner: 'Rute baru siap' };
    if (!this.ai.enabled || !first) return { ...fb, telemetry: { aiMs: 0, tokens: 0, cached: false, provider: 'template' } };
    const r = await this.ai.json<{ spoken: string; banner: string }>({
      system: SYS_RECOVER,
      user: `User keluar rute. Rute baru: ${maneuverPhrase(first.maneuver)}${first.roadName ? ' ke ' + first.roadName : ''}, ${extraMin >= 0 ? 'tambah' : 'hemat'} ${Math.abs(extraMin)} menit.`,
      maxTokens: 120,
      timeoutMs: this.cfg.realtimeMs,
      validate: (raw) => {
        if (!isObj(raw)) return null;
        const spoken = str(raw.spoken, 200), banner = str(raw.banner, 60);
        return spoken ? { spoken, banner: banner ?? fb.banner } : null;
      },
    });
    return { ...(r.data ?? fb), telemetry: { aiMs: r.ms, tokens: r.tokens, cached: false, provider: r.source === 'ai' ? r.provider : 'template' } };
  }
}
