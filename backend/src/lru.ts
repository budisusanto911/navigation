export class Lru<V> {
  private m = new Map<string, { v: V; exp: number }>();
  constructor(private max = 300, private ttlMs = 30 * 60_000) {}
  get(k: string): V | undefined {
    const e = this.m.get(k);
    if (!e) return undefined;
    if (e.exp < Date.now()) { this.m.delete(k); return undefined; }
    this.m.delete(k);
    this.m.set(k, e);
    return e.v;
  }
  set(k: string, v: V, ttlMs = this.ttlMs): void {
    this.m.delete(k);
    if (this.m.size >= this.max) {
      const oldest = this.m.keys().next().value;
      if (oldest !== undefined) this.m.delete(oldest);
    }
    this.m.set(k, { v, exp: Date.now() + ttlMs });
  }
  get size(): number { return this.m.size; }
}
