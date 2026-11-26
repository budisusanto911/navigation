import type { EnrichedStep, GpsFix, LatLng, NavigationBundle, Priority, Stage } from './types';
import { angleDiff, bearing, cumulative, decodePolyline, haversine, nearestOnPolyline } from './geo';

export type EngineEvent =
  | { type: 'turn'; stepIndex: number; stage: Stage; distanceMeters: number; step: EnrichedStep; priority: Priority; speedMps: number }
  | { type: 'confirmed'; stepIndex: number; roadName: string; nextDistMeters: number }
  | { type: 'off_route'; offMeters: number }
  | { type: 'arrived' };

export interface EngineProgress {
  along: number;
  remaining: number;
  distToNext: number;
  stepIndex: number;
  offMeters: number;
}

export interface EngineOptions {
  offRouteMinMeters: number;
  offRouteSamples: number;
  arriveMeters: number;
}
const DEFAULTS: EngineOptions = { offRouteMinMeters: 35, offRouteSamples: 3, arriveMeters: 25 };

/** Speed- and risk-adaptive trigger distances. */
export function thresholds(speedMps: number, highRisk: boolean): { prep: number; near: number; now: number } {
  const fast = speedMps >= 12.5; // 45 km/h
  const t = fast ? { prep: 400, near: 150, now: 45 } : { prep: 220, near: 90, now: 30 };
  if (highRisk) t.prep = Math.max(t.prep, 400);
  return t;
}

const STAGES: Stage[] = ['PREP', 'NEAR', 'NOW'];

/** Deterministic, allocation-light navigation engine (<1ms per tick). Mirrors android GeoEngine.kt. */
export class NavEngine {
  readonly poly: LatLng[];
  readonly cum: number[];
  readonly steps: EnrichedStep[];
  readonly total: number;
  readonly dest: LatLng;
  private readonly stepAt: number[];
  private readonly opts: EngineOptions;
  private fired = new Set<number>();
  private confirmed = new Set<number>();
  private seg = 0;
  private offCount = 0;
  private offReported = false;
  private arrived = false;
  stepIdx = 0;
  progress: EngineProgress = { along: 0, remaining: 0, distToNext: 0, stepIndex: 0, offMeters: 0 };

  constructor(bundle: NavigationBundle, opts: Partial<EngineOptions> = {}) {
    this.opts = { ...DEFAULTS, ...opts };
    this.poly = decodePolyline(bundle.polyline);
    if (this.poly.length < 2) throw new Error('polyline needs >= 2 points');
    this.cum = cumulative(this.poly);
    this.total = this.cum[this.cum.length - 1];
    this.steps = bundle.steps;
    this.dest = bundle.destination;
    this.stepAt = this.steps.map((s) => this.cum[Math.min(s.polyIdx, this.cum.length - 1)]);
    this.progress.remaining = this.total;
  }

  /** Resume at a known step (session:resume). */
  restore(stepIndex: number): void {
    this.stepIdx = Math.max(0, Math.min(stepIndex, this.steps.length));
    for (let i = 0; i < this.stepIdx; i++) for (let s = 0; s < 3; s++) this.fired.add(i * 3 + s);
  }

  /** Allow off-route to fire again (e.g. a reroute was throttled by the cooldown). */
  rearmOffRoute(): void {
    this.offReported = false;
    this.offCount = 0;
  }

  private mark(idx: number, stage: number): void {
    for (let s = 0; s <= stage; s++) this.fired.add(idx * 3 + s);
  }

  update(fix: GpsFix): EngineEvent[] {
    const events: EngineEvent[] = [];
    const p: LatLng = { lat: fix.lat, lng: fix.lng };
    const thr = Math.max(this.opts.offRouteMinMeters, (fix.accuracy || 0) * 1.2);

    let near = nearestOnPolyline(this.poly, this.cum, p, this.seg - 5, this.seg + 300);
    if (near.dist > thr) {
      const full = nearestOnPolyline(this.poly, this.cum, p);
      if (full.dist < near.dist) near = full;
    }
    this.seg = near.seg;
    const along = near.along;

    // ---- off-route + missed-turn early catch ----
    const segB = bearing(this.poly[near.seg], this.poly[near.seg + 1]);
    const diverge = fix.speedMps >= 2 && angleDiff(fix.heading, segB) > 60;
    const offNow = near.dist > thr || (diverge && near.dist > 22);
    if (offNow) {
      const moving = fix.speedMps >= 1 || near.dist > 60;
      if (moving) {
        this.offCount++;
        if (!this.offReported && (this.offCount >= this.opts.offRouteSamples || (diverge && this.offCount >= 2))) {
          this.offReported = true;
          events.push({ type: 'off_route', offMeters: near.dist });
        }
      }
    } else {
      this.offCount = 0;
      this.offReported = false;
    }

    // ---- advance past completed maneuvers + post-turn reassurance ----
    while (this.stepIdx < this.steps.length && along > this.stepAt[this.stepIdx] + 20) {
      const passed = this.stepIdx;
      this.stepIdx++;
      if (!offNow && !this.confirmed.has(passed) && along >= this.stepAt[passed] + 35) {
        this.confirmed.add(passed);
        const nxtAt = this.stepIdx < this.steps.length ? this.stepAt[this.stepIdx] : this.total;
        events.push({ type: 'confirmed', stepIndex: passed, roadName: this.steps[passed].roadName, nextDistMeters: Math.max(0, nxtAt - along) });
      }
    }
    if (!offNow && this.stepIdx > 0 && !this.confirmed.has(this.stepIdx - 1) && along >= this.stepAt[this.stepIdx - 1] + 35) {
      const passed = this.stepIdx - 1;
      this.confirmed.add(passed);
      const nxtAt = this.stepIdx < this.steps.length ? this.stepAt[this.stepIdx] : this.total;
      events.push({ type: 'confirmed', stepIndex: passed, roadName: this.steps[passed].roadName, nextDistMeters: Math.max(0, nxtAt - along) });
    }

    let distToNext = this.total - along;
    if (!offNow && this.stepIdx < this.steps.length) {
      const step = this.steps[this.stepIdx];
      const d = Math.max(0, this.stepAt[this.stepIdx] - along);
      distToNext = d;
      const t = thresholds(fix.speedMps, step.isHighRisk);
      const reached = d <= t.now ? 2 : d <= t.near ? 1 : d <= t.prep ? 0 : -1;
      if (reached >= 0 && !this.fired.has(this.stepIdx * 3 + reached)) {
        this.mark(this.stepIdx, reached);
        const stage = STAGES[reached];
        events.push({
          type: 'turn',
          stepIndex: this.stepIdx,
          stage,
          distanceMeters: d,
          step,
          priority: stage === 'NOW' ? 'CRITICAL' : 'HIGH',
          speedMps: fix.speedMps,
        });
      }
    }

    // ---- arrival ----
    const remaining = Math.max(0, this.total - along);
    if (!this.arrived && !offNow && (haversine(p, this.dest) <= this.opts.arriveMeters || remaining <= this.opts.arriveMeters)) {
      this.arrived = true;
      events.push({ type: 'arrived' });
    }

    this.progress = { along, remaining, distToNext, stepIndex: this.stepIdx, offMeters: near.dist };
    return events;
  }
}
