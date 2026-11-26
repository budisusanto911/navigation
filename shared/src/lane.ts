import type { LaneType } from './types';

export const SKIP_MANEUVERS = new Set(['DEPART', 'STRAIGHT', 'NAME_CHANGE', 'MANEUVER_UNSPECIFIED', '']);

export function laneFor(m: string): LaneType {
  if (m.includes('UTURN')) return 'UTURN';
  if (/^(FORK|RAMP|RAMP_IN|KEEP)_LEFT/.test(m)) return 'KEEP_LEFT';
  if (/^(FORK|RAMP|RAMP_IN|KEEP)_RIGHT/.test(m)) return 'KEEP_RIGHT';
  if (m.includes('LEFT')) return 'LEFT';
  if (m.includes('RIGHT')) return 'RIGHT';
  return 'CENTER';
}

export function laneSide(l: LaneType): 'kiri' | 'kanan' | null {
  if (l === 'LEFT' || l === 'KEEP_LEFT') return 'kiri';
  if (l === 'RIGHT' || l === 'KEEP_RIGHT') return 'kanan';
  return null;
}

/** If the next maneuver follows within 200 m, tell the driver which lane to be in after this one. */
export function lookaheadHint(cur: LaneType, next: LaneType | undefined, gapMeters: number): string | undefined {
  if (!next || gapMeters >= 200) return undefined;
  const ns = laneSide(next);
  if (!ns) return undefined;
  const cs = laneSide(cur);
  if (cs && cs !== ns) return `Setelah itu segera pindah ke lajur ${ns}.`;
  return `Setelah itu tetap di lajur ${ns}, ${gapMeters < 80 ? 'langsung' : 'sebentar lagi'} belok.`;
}

const HIGH_RISK_RE = /flyover|jalan layang|layang|underpass|terowongan|tol|jalur lambat|jalur cepat|exit|keluar/i;
export function isHighRisk(maneuver: string, text: string): boolean {
  return /^(FORK|RAMP|MERGE|ROUNDABOUT)/.test(maneuver) || HIGH_RISK_RE.test(text);
}
