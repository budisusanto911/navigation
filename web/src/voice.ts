import type { Priority } from '@nav/shared';

interface Item { text: string; pri: Priority; at: number }

/** Priority speech queue. CRITICAL interrupts; NORMAL expires after 6s; duplicates within 3s are dropped. */
export class Voice {
  muted = false;
  private q: Item[] = [];
  private cur: Item | null = null;
  private voice: SpeechSynthesisVoice | null = null;
  private recent = new Map<string, number>();
  private readonly ok = typeof speechSynthesis !== 'undefined';

  /** Must run inside a user gesture (iOS Safari). */
  unlock(): void {
    if (!this.ok) return;
    const u = new SpeechSynthesisUtterance(' ');
    u.volume = 0;
    speechSynthesis.speak(u);
    this.pick();
    speechSynthesis.onvoiceschanged = () => this.pick();
  }

  private pick(): void {
    const vs = speechSynthesis.getVoices();
    this.voice = vs.find((v) => v.lang === 'id-ID') ?? vs.find((v) => v.lang.toLowerCase().startsWith('id')) ?? null;
  }

  speak(text: string, pri: Priority = 'HIGH'): void {
    if (!this.ok || this.muted || !text) return;
    const now = Date.now();
    if ((this.recent.get(text) ?? 0) > now - 3000) return;
    this.recent.set(text, now);
    if (pri === 'CRITICAL') {
      this.q = [];
      this.cur = null;
      speechSynthesis.cancel();
      this.q.push({ text, pri, at: now });
    } else {
      this.q.push({ text, pri, at: now });
      if (this.q.length > 3) {
        const i = this.q.findIndex((x) => x.pri === 'NORMAL');
        this.q.splice(i >= 0 ? i : 0, 1);
      }
    }
    this.next();
  }

  private next(): void {
    if (this.cur || !this.q.length) return;
    const it = this.q.shift()!;
    if (it.pri === 'NORMAL' && Date.now() - it.at > 6000) return this.next();
    this.cur = it;
    const u = new SpeechSynthesisUtterance(it.text);
    u.lang = this.voice?.lang ?? 'id-ID';
    if (this.voice) u.voice = this.voice;
    u.rate = 1.05;
    const done = () => { if (this.cur === it) { this.cur = null; this.next(); } };
    u.onend = done;
    u.onerror = done;
    speechSynthesis.speak(u);
  }

  stop(): void {
    this.q = [];
    this.cur = null;
    if (this.ok) speechSynthesis.cancel();
  }
}
