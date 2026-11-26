import {
  SKIP_MANEUVERS, isHighRisk, laneFor, lookaheadHint, nearestOnPolyline, cumulative, encodePolyline,
  templateNear, templateNow, templatePrep,
} from '@nav/shared';
import type { EnrichedStep, LaneType, LatLng, NavigationBundle } from '@nav/shared';
import type { RawRoute } from './types';

export interface DraftStep {
  index: number;
  lat: number;
  lng: number;
  polyIdx: number;
  maneuver: string;
  roadName: string;
  distanceMeters: number;
  lane: LaneType;
  isHighRisk: boolean;
  nextLaneHint?: string;
  landmark?: string;
}
export interface Texts { prep: string; near: string; now: string }

/** Keep only real maneuvers; map each onto the polyline; compute lane + lookahead hints. */
export function draftSteps(raw: RawRoute): { cum: number[]; steps: DraftStep[] } {
  const cum = cumulative(raw.poly);
  const total = cum[cum.length - 1];
  const real = raw.steps.filter((s) => !SKIP_MANEUVERS.has(s.maneuver));
  const steps: DraftStep[] = [];
  let prevSeg = 0;
  for (const s of real) {
    const n = nearestOnPolyline(raw.poly, cum, s.start, prevSeg, raw.poly.length - 2);
    const polyIdx = Math.max(steps.at(-1)?.polyIdx ?? 0, n.t > 0.5 ? n.seg + 1 : n.seg);
    prevSeg = Math.max(0, n.seg - 1);
    steps.push({
      index: steps.length,
      lat: s.start.lat,
      lng: s.start.lng,
      polyIdx,
      maneuver: s.maneuver,
      roadName: s.roadName,
      distanceMeters: 0,
      lane: laneFor(s.maneuver),
      isHighRisk: isHighRisk(s.maneuver, `${s.instruction} ${s.roadName}`),
    });
  }
  for (let i = 0; i < steps.length; i++) {
    const nxt = steps[i + 1];
    const here = cum[steps[i].polyIdx];
    steps[i].distanceMeters = Math.round((nxt ? cum[nxt.polyIdx] : total) - here);
    steps[i].nextLaneHint = lookaheadHint(steps[i].lane, nxt?.lane, steps[i].distanceMeters);
  }
  return { cum, steps };
}

/** Which steps deserve a (paid) Places lookup: high-risk first, then others; capped. */
export function pickLandmarkSteps(steps: DraftStep[], max = 5): DraftStep[] {
  return [...steps].sort((a, b) => Number(b.isHighRisk) - Number(a.isHighRisk) || a.index - b.index).slice(0, max);
}

export function finalizeBundle(
  raw: RawRoute, routeId: string, steps: DraftStep[], texts: Map<number, Texts>,
  dest: LatLng, destName?: string,
): NavigationBundle {
  const out: EnrichedStep[] = steps.map((s) => {
    const t = texts.get(s.index);
    return {
      ...s,
      prep300: t?.prep || templatePrep(s),
      near100: t?.near || templateNear(s),
      now30: t?.now || templateNow(s),
    };
  });
  return {
    routeId,
    polyline: encodePolyline(raw.poly),
    steps: out,
    destination: dest,
    destinationName: destName,
    distanceMeters: Math.round(raw.distanceM),
    durationSec: Math.round(raw.durationSec),
  };
}
