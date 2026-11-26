import type { RouteOption } from '@nav/shared';
import { isHighRisk, SKIP_MANEUVERS } from '@nav/shared';
import type { RawRoute } from './types';

export interface Metrics {
  id: string;
  durationMin: number;
  distanceKm: number;
  turns: number;
  complex: number;
  narrowRatio: number;
  mainRoads: string[];
}

const NARROW_RE = /\b(gg|gang|lorong|jalan lingkungan|jl\.? ?lingkungan)\b\.?/i;

export function routeMetrics(r: RawRoute): Metrics {
  let turns = 0, complex = 0, narrowDist = 0, total = 0;
  const byRoad = new Map<string, number>();
  for (const s of r.steps) {
    total += s.distanceM;
    const isTurn = !SKIP_MANEUVERS.has(s.maneuver);
    if (isTurn) turns++;
    if (isTurn && isHighRisk(s.maneuver, s.instruction)) complex++;
    const text = `${s.roadName} ${s.instruction}`;
    if (NARROW_RE.test(text) || (isTurn && s.distanceM < 120)) narrowDist += s.distanceM;
    if (s.roadName) byRoad.set(s.roadName, (byRoad.get(s.roadName) ?? 0) + s.distanceM);
  }
  const mainRoads = [...byRoad.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n]) => n);
  return {
    id: r.id,
    durationMin: Math.max(1, Math.round(r.durationSec / 60)),
    distanceKm: Math.round(r.distanceM / 100) / 10,
    turns,
    complex,
    narrowRatio: total > 0 ? Math.min(1, narrowDist / total) : 0,
    mainRoads,
  };
}

export const heuristicScore = (m: Metrics): number =>
  Math.round(Math.max(10, Math.min(99, 100 - m.turns * 2.5 - m.complex * 8 - m.narrowRatio * 25)));

/** Tiny JSON for the LLM (~60-90 tokens per route). */
export function compressRoutes(ms: Metrics[]): string {
  return JSON.stringify(
    ms.map((m) => ({ id: m.id, min: m.durationMin, km: m.distanceKm, turns: m.turns, complex: m.complex, narrow: Math.round(m.narrowRatio * 100) / 100, roads: m.mainRoads })),
  );
}

export function fallbackReason(m: Metrics): string {
  const parts = [`${m.durationMin} menit`, `${m.turns} belokan`];
  if (m.complex) parts.push(`${m.complex} percabangan rumit`);
  parts.push(m.narrowRatio > 0.3 ? 'banyak jalan kecil' : 'mayoritas jalan besar');
  return parts.join(', ') + '.';
}

export function fallbackRecommend(ms: Metrics[], pref: string): string {
  const best = (key: (m: Metrics) => number) => [...ms].sort((a, b) => key(a) - key(b) || a.durationMin - b.durationMin)[0].id;
  if (pref === 'FASTEST') return best((m) => m.durationMin);
  if (pref === 'MAIN_ROADS') return best((m) => m.narrowRatio);
  return best((m) => -heuristicScore(m));
}

export type OptionDraft = Omit<RouteOption, 'polyline'>;
