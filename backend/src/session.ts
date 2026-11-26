import { randomUUID } from 'node:crypto';
import type { NavEngine, NavigationBundle, PlanPayload } from '@nav/shared';
import type { RawRoute } from './types';

export class Session {
  routes = new Map<string, RawRoute>();
  engine: NavEngine | null = null;
  bundle: NavigationBundle | null = null;
  lastReroute = 0;
  rerouting = false;
  rerouteSeq = 0;
  lastSeen = Date.now();
  constructor(public readonly id: string, public plan: PlanPayload) {}
}

export class SessionStore {
  private m = new Map<string, Session>();
  private timer: NodeJS.Timeout;
  constructor(private ttlMs = 15 * 60_000) {
    this.timer = setInterval(() => this.sweep(), 60_000);
    this.timer.unref();
  }
  create(plan: PlanPayload): Session {
    const s = new Session(randomUUID().slice(0, 12), plan);
    this.m.set(s.id, s);
    return s;
  }
  get(id: string): Session | undefined {
    const s = this.m.get(id);
    if (s) s.lastSeen = Date.now();
    return s;
  }
  sweep(now = Date.now()): number {
    let n = 0;
    for (const [id, s] of this.m) if (now - s.lastSeen > this.ttlMs) { this.m.delete(id); n++; }
    return n;
  }
  get size(): number { return this.m.size; }
  close(): void { clearInterval(this.timer); }
}
