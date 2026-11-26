// Deterministic Indonesian templates: used as zero-latency fallback and offline.
import type { EnrichedStep, Stage, TurnAlert, Priority } from './types';
import { laneSide } from './lane';

const PHRASES: Record<string, string> = {
  TURN_LEFT: 'belok kiri',
  TURN_RIGHT: 'belok kanan',
  TURN_SLIGHT_LEFT: 'belok kiri sedikit',
  TURN_SLIGHT_RIGHT: 'belok kanan sedikit',
  TURN_SHARP_LEFT: 'belok kiri tajam',
  TURN_SHARP_RIGHT: 'belok kanan tajam',
  UTURN_LEFT: 'putar balik',
  UTURN_RIGHT: 'putar balik',
  FORK_LEFT: 'ambil percabangan kiri',
  FORK_RIGHT: 'ambil percabangan kanan',
  RAMP_IN_LEFT: 'masuk jalur tol kiri',
  RAMP_IN_RIGHT: 'masuk jalur tol kanan',
  RAMP_LEFT: 'keluar tol / jalur kiri',
  RAMP_RIGHT: 'keluar tol / jalur kanan',
  KEEP_LEFT: 'tetap di jalur kiri',
  KEEP_RIGHT: 'tetap di jalur kanan',
  MERGE: 'gabung ke jalur utama',
  ROUNDABOUT_LEFT: 'masuk bundaran',
  ROUNDABOUT_RIGHT: 'masuk bundaran',
};

export const maneuverPhrase = (m: string) => PHRASES[m] ?? 'lanjut';
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function roundDist(d: number): string {
  if (d >= 950) return `${(Math.round(d / 100) / 10).toString().replace('.', ',')} kilometer`;
  const r = d < 60 ? Math.max(10, Math.round(d / 10) * 10) : Math.round(d / 50) * 50;
  return `${r} meter`;
}

export interface StepTextInput {
  maneuver: string;
  roadName: string;
  landmark?: string;
  isHighRisk: boolean;
  lane: EnrichedStep['lane'];
}

export function templatePrep(s: StepTextInput): string {
  const side = laneSide(s.lane);
  const road = s.roadName ? ` ke ${s.roadName}` : '';
  let t = `${maneuverPhrase(s.maneuver)}${road}.`;
  if (s.isHighRisk && side) {
    const avoid = side === 'kiri' ? 'kanan' : 'kiri';
    t += ` Tetap di jalur ${side}, JANGAN ambil jalur ${avoid}.`;
  } else if (side) {
    t += ` Siap di lajur ${side}.`;
  }
  return t;
}
export function templateNear(s: StepTextInput): string {
  return `Sebentar lagi ${maneuverPhrase(s.maneuver)}${s.landmark ? ` di dekat ${s.landmark}` : ''}.`;
}
export function templateNow(s: StepTextInput): string {
  return `${cap(maneuverPhrase(s.maneuver))} sekarang.`;
}

export function spokenFor(stage: Stage, dist: number, s: EnrichedStep, speedMps = 0): string {
  const sharp = s.maneuver.includes('SHARP') || s.maneuver.includes('UTURN');
  const slowWarn = sharp && speedMps >= 11 ? 'Pelan-pelan, ' : '';
  if (stage === 'PREP') return `${slowWarn}${cap(roundDist(dist))} lagi, ${s.prep300}${s.nextLaneHint ? ' ' + s.nextLaneHint : ''}`;
  if (stage === 'NEAR') return `${slowWarn}${s.near100}`;
  return s.now30;
}

export function confirmedText(roadName: string, nextDistMeters: number): { spoken: string; banner: string } {
  const road = roadName ? `masuk ${roadName}` : 'di jalur yang benar';
  const tail = nextDistMeters >= 150 ? ` Lurus terus ${roundDist(nextDistMeters)}.` : ' Sebentar lagi belok lagi.';
  return {
    spoken: `Sip, sudah ${road}.${tail}`,
    banner: `✓ Sudah ${road}`,
  };
}

export function priorityFor(stage: Stage): Priority {
  return stage === 'NOW' ? 'CRITICAL' : 'HIGH';
}

export function alertFromEvent(e: { stepIndex: number; stage: Stage; distanceMeters: number; step: EnrichedStep; speedMps?: number }): TurnAlert {
  const { step: s, stage } = e;
  return {
    stepIndex: e.stepIndex,
    stage,
    distanceMeters: Math.round(e.distanceMeters),
    instruction: spokenFor(stage, e.distanceMeters, s, e.speedMps),
    landmark: s.landmark,
    lane: s.lane,
    nextLaneHint: s.nextLaneHint,
    isHighRisk: s.isHighRisk,
    priority: priorityFor(stage),
  };
}

export const WRONG_TURN_INSTANT = 'Tenang, kamu keluar jalur. Sebentar, saya carikan jalur balik yang aman.';
export const WRONG_TURN_OFFLINE = 'Kamu keluar jalur. Sinyal terputus, jalan pelan dulu, rute baru menyusul saat sinyal kembali.';
export const wrongTurnRecovered = (first?: EnrichedStep) =>
  first ? `Rute baru siap. ${cap(maneuverPhrase(first.maneuver))}${first.roadName ? ` ke ${first.roadName}` : ''} di depan.` : 'Rute baru siap. Ikuti arahan di layar.';
export const arrivedText = (name?: string) => `Kamu sudah sampai${name ? ` di ${name}` : ' di tujuan'}. Hati-hati, tujuan ada di sekitar sini.`;

export function clarifyText(s: EnrichedStep | undefined, dist: number): { spoken: string; banner: string } {
  if (!s) return { spoken: 'Lurus saja, ikuti garis rute di peta.', banner: 'Ikuti rute' };
  const side = laneSide(s.lane);
  const lm = s.landmark ? ` Patokannya ${s.landmark}.` : '';
  const spoken = `Tenang. ${cap(roundDist(dist))} lagi ${maneuverPhrase(s.maneuver)}${s.roadName ? ` ke ${s.roadName}` : ''}.${side ? ` Ambil lajur ${side}.` : ''}${lm}`;
  return { spoken, banner: `${cap(maneuverPhrase(s.maneuver))} · ${roundDist(dist)}` };
}
