import { createHash } from 'node:crypto';
import { encodePolyline, maneuverPhrase, simplify, wrongTurnRecovered } from '@nav/shared';
import type { AgentChatRequest, AgentChatResponse, AgentIntent, EnrichedStep, Pref, RouteOption, Telemetry, Vehicle } from '@nav/shared';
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
const SYS_AGENT = 'Kamu agen co-pilot navigasi Indonesia anti-nyasar yang ramah, ringkas, dan proaktif. Tugasmu memahami maksud user (set tujuan/asal, ganti motor/mobil, preferensi rute, pilih rute, mulai navigasi, atau rekomendasi tempat). ATURAN REKOMENDASI: Jika user minta rekomendasi tempat/wisata/road trip/kuliner, HANYA sebutkan nama tempat NYATA yang benar-benar ada di peta Indonesia (DILARANG mengarang nama generik seperti "Bukit Bayah" atau "Taman Nasional Bayah" jika tidak ada; mis. untuk Bayah sebutkan "Pantai Sawarna", "Tanjung Layar", "Pantai Karang Taraje"). Isi recommendArea & recommendPlaces (2-4 tempat nyata) agar server memverifikasi koordinatnya. PENTING: originQuery dan destQuery HANYA diisi jika user ingin langsung berangkat/menavigasi ke tempat tertentu (sertakan nama kota/daerah dari riwayat jika ada, mis. "Tanjung Layar, Bayah"; JANGAN isi saat user baru bertanya rekomendasi, atau kalimat "ganti rute"/"ada jalan lain"). Balas HANYA JSON valid sesuai skema.';

const INTENTS = new Set<AgentIntent>(['SET_TRIP', 'UPDATE_PREF', 'SELECT_ROUTE', 'START_NAV', 'CLARIFY', 'CHAT']);
const VEHICLES = new Set<Vehicle>(['MOTOR', 'CAR']);
const PREFS = new Set<Pref>(['ANTI_NYASAR', 'FASTEST', 'MAIN_ROADS']);

const isNonPlaceQuery = (q: string): boolean =>
  /^(?:ke\s+)?(?:motor|mobil|car|rute|route|jalur|jalan|tercepat|cepat|anti[- ]?nyasar|jalan\s+besar|jalan\s+utama|lain|alternatif)(?:\s+(?:aja|saja|dong|ya|nih|kok))?$/i.test(q.trim());

const isVehicleOrPrefSwitch = (msg: string): boolean =>
  /\b(ganti|ubah|pindah|pakai|pake)\b/i.test(msg) &&
  /\b(motor|mobil|car|tercepat|cepat|jalan\s+besar|jalan\s+utama|anti[- ]?nyasar)\b/i.test(msg);

function fallbackAgentChat(req: AgentChatRequest): AgentChatResponse {
  const raw = req.message.trim();
  const low = raw.toLowerCase();
  const vehicle: Vehicle | undefined = /\b(motor|ojek|roda dua|vespa|matic)\b/.test(low)
    ? 'MOTOR'
    : /\b(mobil|car|tol|roda empat)\b/.test(low) ? 'CAR' : undefined;
  const pref: Pref | undefined = /\b(tercepat|cepet|cepat|ngebut)\b/.test(low)
    ? 'FASTEST'
    : /\b(jalan besar|jalan utama|hindari gang|utama)\b/.test(low)
      ? 'MAIN_ROADS'
      : /\b(anti[- ]?nyasar|gampang|mudah|aman)\b/.test(low) ? 'ANTI_NYASAR' : undefined;

  if (req.context.phase === 'routes' && /\b(mulai|gas|jalan|berangkat|oke|ayok|ayo|start)\b/.test(low)) {
    return {
      reply: 'Siap, kita mulai navigasinya sekarang! Ikuti arahan suara ya.',
      intent: 'START_NAV',
      quickReplies: ['🤔 Bingung?', '🚧 Macet / Jalan Lain'],
    };
  }
  if (req.context.phase === 'routes' && req.context.routes?.length && pref === 'FASTEST') {
    const fastest = [...req.context.routes].sort((a, b) => a.durationMin - b.durationMin)[0];
    return {
      reply: `Oke, aku pilihin rute tercepat (${fastest.durationMin} mnt, ${fastest.distanceKm} km). Mau langsung jalan?`,
      intent: 'SELECT_ROUTE',
      selectRouteId: fastest.id,
      pref,
      quickReplies: ['🚀 Mulai navigasi', 'Pilih yang paling mudah'],
    };
  }

  const viaMatch = raw.match(/\b(?:lewat|via|jalur)\s+([a-z0-9\s.'-]{3,40})/i);
  if (viaMatch && !/\b(tol|jalan\s+besar|jalan\s+kecil|gang|lain)\b/i.test(viaMatch[1])) {
    const viaClean = viaMatch[1].replace(/\b(aja|saja|dong|ya|nih|gak|ga|gk)\b.*$/i, '').trim();
    if (viaClean.length >= 3) {
      return {
        reply: `Siap! Aku cariin rute yang lewat ${viaClean} ya.`,
        intent: 'SET_TRIP',
        viaQuery: viaClean,
        vehicle,
        pref,
        shouldPlan: !!req.context.destLabel,
        quickReplies: ['🚀 Mulai navigasi', '⚡ Tercepat'],
      };
    }
  }

  const wantsAlt = /\b(ganti\s*(?:rute|route|jalur|jalan)|(?:rute|route|jalur|jalan)\s*lain|alternatif|ada\s*(?:yang\s*)?lain|opsi\s*lain)\b/i.test(low);
  if (wantsAlt) {
    if (req.context.routes && req.context.routes.length > 1) {
      const idx = req.context.routes.findIndex((r) => r.id === req.context.selectedRouteId);
      const next = req.context.routes[(idx + 1) % req.context.routes.length];
      return {
        reply: `Oke, coba opsi ${next.badge} (${next.durationMin} mnt, ${next.distanceKm} km, skor ${next.antiNyasarScore}). Mau pakai yang ini?`,
        intent: 'SELECT_ROUTE',
        selectRouteId: next.id,
        quickReplies: ['🚀 Mulai navigasi', '⚡ Tercepat', '🛡 Anti-Nyasar'],
      };
    }
    if (req.context.destLabel) {
      return {
        reply: `Untuk rute lain ke ${req.context.destLabel.split(',')[0]}, mau coba gaya rute yang mana?`,
        intent: 'CHAT',
        quickReplies: ['⚡ Tercepat', '🛣 Jalan Besar', '🛡 Anti-Nyasar'],
      };
    }
    return {
      reply: 'Boleh! Sebutin aja tujuan barunya mau ke mana, nanti aku cariin opsi rutenya.',
      intent: 'CHAT',
      quickReplies: ['🏍 Ke Kemang naik motor', '🚗 Ke Monas naik mobil'],
    };
  }

  const urlMatch = raw.match(/https?:\/\/\S+|-?\d+\.\d+\s*,\s*-?\d+\.\d+/);
  let originQuery: string | undefined;
  let destQuery: string | undefined;

  const cleanPlace = (s: string) =>
    s
      .replace(/[?!.]+$/g, '')
      .replace(/\b(w|gw|gue|aku|sy|saya|mau|pengen|pingin|bisa|dong|ya|yah|gak|ga|kah|sih|nih|aja|coba|tolong|carikan|cariin|anterin|tunjukin|rute|naik\s+(?:motor|mobil)|pake\s+(?:motor|mobil)|tercepat|anti[- ]?nyasar|jalan\s+besar|yang\s+gampang)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const isModeSwitch = /^(?:ganti|ubah|pindah|pakai|pake)\s+(?:ke\s+)?(?:motor|mobil|tercepat|jalan\s+besar|anti[- ]?nyasar)\b/i.test(low);
  if (urlMatch) {
    destQuery = urlMatch[0];
  } else if (!isModeSwitch) {
    const fromTo = raw.match(/(?:dari|start)\s+(.+?)\s+(?:ke|menuju|tujuan)\s+(.+)/i);
    const toFrom = !fromTo ? raw.match(/^(?:mau\s+ke|rute\s+ke|cariin\s+rute\s+ke|ke\s+)?(.+?)\s+dari\s+(.+)/i) : null;
    if (fromTo) {
      originQuery = cleanPlace(fromTo[1]);
      destQuery = cleanPlace(fromTo[2]);
    } else if (toFrom) {
      destQuery = cleanPlace(toFrom[1]);
      originQuery = cleanPlace(toFrom[2]);
    } else {
      const toOnly = raw.match(/(?:mau\s+ke|antar\s+ke|pergi\s+ke|rute\s+ke|cariin\s+rute\s+ke|ke|tujuan)\s+(.+)/i);
      const looksConversational = /\b(gk|gak|ga|tidak|ada|lain|ganti|kenapa|kok|bisa|apa|gimana|berapa|mana|rute|route)\b/i.test(low);
      if (toOnly) {
        destQuery = cleanPlace(toOnly[1]);
      } else if (req.context.phase === 'plan' && !looksConversational && !/^(halo|hai|hi|hey|p|test|tes|bantu|tolong)\b/i.test(low) && !vehicle && !pref && raw.length >= 3) {
        destQuery = cleanPlace(raw);
      }
    }
  }
  if (destQuery && isNonPlaceQuery(destQuery)) destQuery = undefined;

  if (destQuery) {
    const v = vehicle ?? req.context.vehicle;
    return {
      reply: `Siap! Aku cariin rute ke ${destQuery} naik ${v === 'MOTOR' ? 'motor' : 'mobil'} ya.`,
      intent: 'SET_TRIP',
      originQuery: originQuery || undefined,
      destQuery,
      vehicle,
      pref,
      shouldPlan: true,
      quickReplies: ['Ganti ke mobil', 'Ganti ke motor', 'Yang paling gampang'],
    };
  }

  if (vehicle || pref) {
    const parts: string[] = [];
    if (vehicle) parts.push(`mode ${vehicle === 'MOTOR' ? 'Motor 🏍' : 'Mobil 🚗'}`);
    if (pref) parts.push(`preferensi ${pref === 'FASTEST' ? 'Tercepat' : pref === 'MAIN_ROADS' ? 'Jalan Besar' : 'Anti-Nyasar'}`);
    return {
      reply: `Oke, sudah kuatur ke ${parts.join(' & ')}. Mau ke mana nih?`,
      intent: 'UPDATE_PREF',
      vehicle,
      pref,
      shouldPlan: !!req.context.destLabel,
      quickReplies: ['Ke Kemang', 'Ke Monas', 'Ke Stasiun Gambir'],
    };
  }

  return {
    reply: 'Halo! Mau ke mana hari ini? Ketik aja tujuannya (mis. "ke Kemang naik motor") atau tempel link Google Maps.',
    intent: 'CHAT',
    quickReplies: ['🏍 Ke Kemang naik motor', '🚗 Ke Monas naik mobil', '📍 Pakai lokasi saya'],
  };
}

export interface RawRecommendPlace { name: string; area?: string; category?: string; note?: string }
export type AgentChatInternal = AgentChatResponse & { recommendArea?: string; recommendPlaces?: RawRecommendPlace[] };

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
          maxTokens: 650,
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
      maxTokens: 900,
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
      maxTokens: 350,
      timeoutMs: this.cfg.realtimeMs,
      validate: (raw) => {
        if (!isObj(raw)) return null;
        const spoken = str(raw.spoken, 200), banner = str(raw.banner, 60);
        return spoken ? { spoken, banner: banner ?? fb.banner } : null;
      },
    });
    return { ...(r.data ?? fb), telemetry: { aiMs: r.ms, tokens: r.tokens, cached: false, provider: r.source === 'ai' ? r.provider : 'template' } };
  }

  /** Interactive co-pilot agent: parses natural Indonesian into structured trip/route actions + quick replies. */
  async agentChat(req: AgentChatRequest): Promise<AgentChatInternal> {
    const fb = fallbackAgentChat(req);
    if (!this.ai.enabled) {
      return { ...fb, telemetry: { aiMs: 0, tokens: 0, cached: false, provider: 'template' } };
    }
    const ctx = {
      phase: req.context.phase,
      origin: req.context.originLabel || 'Lokasi saya',
      dest: req.context.destLabel,
      vehicle: req.context.vehicle,
      pref: req.context.pref,
      routes: req.context.routes?.map((r) => `${r.id}:${r.badge},${r.durationMin}m,${r.distanceKm}km,skor=${r.antiNyasarScore}`),
      selected: req.context.selectedRouteId,
    };
    const hist = (req.history ?? []).slice(-4).map((h) => `${h.role === 'user' ? 'U' : 'A'}:${h.text}`).join(' | ');
    const r = await this.ai.json<AgentChatInternal>({
      system: SYS_AGENT,
      user: `Konteks:${JSON.stringify(ctx)}.${hist ? ` Riwayat:${hist}.` : ''} Pesan:"${req.message}". Balas JSON: {"reply":"1-2 kalimat santai","intent":"SET_TRIP|UPDATE_PREF|SELECT_ROUTE|START_NAV|CLARIFY|CHAT","originQuery":"opsional","destQuery":"opsional","viaQuery":"opsional","vehicle":"MOTOR|CAR opsional","pref":"ANTI_NYASAR|FASTEST|MAIN_ROADS opsional","selectRouteId":"opsional","shouldPlan":boolean,"recommendArea":"nama kota/daerah jika minta rekomendasi","recommendPlaces":[{"name":"nama tempat nyata","area":"daerah","category":"Pantai/Taman/Kuliner/Wisata","note":"1 kalimat singkat"}],"quickReplies":["2-3 saran singkat"]}`,
      maxTokens: 1400,
      timeoutMs: req.context.phase === 'nav' ? this.cfg.realtimeMs : this.cfg.pretripMs,
      validate: (raw) => {
        if (!isObj(raw)) return null;
        const reply = str(raw.reply, 550);
        if (!reply) return null;
        const intent = typeof raw.intent === 'string' && INTENTS.has(raw.intent as AgentIntent) ? (raw.intent as AgentIntent) : 'CHAT';
        const vehicle = typeof raw.vehicle === 'string' && VEHICLES.has(raw.vehicle as Vehicle) ? (raw.vehicle as Vehicle) : undefined;
        const pref = typeof raw.pref === 'string' && PREFS.has(raw.pref as Pref) ? (raw.pref as Pref) : undefined;
        const originQueryRaw = str(raw.originQuery, 120) ?? undefined;
        const destQueryRaw = str(raw.destQuery, 200) ?? undefined;
        const viaQueryRaw = str(raw.viaQuery, 120) ?? undefined;
        const originQuery = originQueryRaw && !isNonPlaceQuery(originQueryRaw) ? originQueryRaw : undefined;
        let destQuery = destQueryRaw && !isNonPlaceQuery(destQueryRaw) ? destQueryRaw : undefined;
        const viaQuery = viaQueryRaw && !isNonPlaceQuery(viaQueryRaw) ? viaQueryRaw : undefined;
        if (isVehicleOrPrefSwitch(req.message) && !/https?:\/\//i.test(req.message)) destQuery = undefined;
        const selectRouteId = str(raw.selectRouteId, 64) ?? undefined;
        const shouldPlan = typeof raw.shouldPlan === 'boolean'
          ? (raw.shouldPlan && (!!destQuery || !!viaQuery || !!req.context.destLabel))
          : !!((destQuery || viaQuery) && intent === 'SET_TRIP');
        const quickReplies = Array.isArray(raw.quickReplies)
          ? raw.quickReplies.map((q) => str(q, 48)).filter((q): q is string => !!q).slice(0, 3)
          : undefined;
        const recommendArea = str(raw.recommendArea, 80) ?? undefined;
        const recommendPlaces = Array.isArray(raw.recommendPlaces)
          ? raw.recommendPlaces
              .filter((p): p is Record<string, unknown> => isObj(p) && typeof p.name === 'string' && p.name.trim().length >= 2)
              .slice(0, 4)
              .map((p) => ({
                name: String(p.name).trim().slice(0, 80),
                area: str(p.area, 60) ?? recommendArea,
                category: str(p.category, 32) ?? undefined,
                note: str(p.note, 160) ?? undefined,
              }))
          : undefined;
        return {
          reply,
          intent: (destQuery || viaQuery) ? intent : (intent === 'SET_TRIP' && (vehicle || pref) ? 'UPDATE_PREF' : intent),
          originQuery,
          destQuery,
          viaQuery,
          vehicle,
          pref,
          selectRouteId,
          shouldPlan,
          quickReplies,
          recommendArea,
          recommendPlaces: recommendPlaces?.length ? recommendPlaces : undefined,
        };
      },
    });
    const tel: Telemetry = { aiMs: r.ms, tokens: r.tokens, cached: false, provider: r.source === 'ai' ? r.provider : 'template' };
    return { ...(r.data ?? fb), telemetry: tel };
  }
}
