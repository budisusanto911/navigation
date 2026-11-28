import type { AiEndpoint, Config } from './config';

export interface AiResult<T> {
  data: T | null;
  ms: number;
  tokens: number;
  provider: string;
  source: 'ai' | 'fallback';
}

export interface JsonCall<T> {
  system: string;
  user: string;
  maxTokens: number;
  timeoutMs: number;
  validate: (raw: unknown) => T | null;
}

type FetchLike = typeof fetch;

/** Extract the first JSON object from model output (tolerates ```json fences / chatter). */
export function extractJson(text: string): unknown {
  const t = text.trim();
  try { return JSON.parse(t); } catch { /* fallthrough */ }
  const s = t.indexOf('{');
  const e = t.lastIndexOf('}');
  if (s >= 0 && e > s) { try { return JSON.parse(t.slice(s, e + 1)); } catch { /* ignore */ } }
  return null;
}

/** OpenAI-compatible chat client: strict timeout, 429/5xx -> secondary -> caller falls back to templates. */
export class AiClient {
  constructor(private cfg: Config['ai'], private fetchImpl: FetchLike = fetch) {}

  get provider(): string { return this.cfg.provider; }
  get enabled(): boolean { return !!this.cfg.primary; }

  async json<T>(c: JsonCall<T>): Promise<AiResult<T>> {
    const t0 = Date.now();
    const eps = [this.cfg.primary, this.cfg.fallback].filter((x): x is AiEndpoint => !!x);
    const deadline = t0 + c.timeoutMs;
    let tokens = 0;
    for (let i = 0; i < eps.length; i++) {
      const remaining = deadline - Date.now();
      if (remaining < 150) break;
      // Reserve at least ~1.5s for fallback when primary hangs, without starving fast primary calls.
      const budget = i < eps.length - 1 && remaining > 3500 ? remaining - 1500 : remaining;
      const r = await this.call(eps[i], c, budget);
      tokens += r.tokens;
      if (r.data) return { data: r.data, ms: Date.now() - t0, tokens, provider: new URL(eps[i].baseUrl).host, source: 'ai' };
    }
    return { data: null, ms: Date.now() - t0, tokens, provider: this.cfg.provider, source: 'fallback' };
  }

  private async call<T>(ep: AiEndpoint, c: JsonCall<T>, timeoutMs: number): Promise<{ data: T | null; tokens: number }> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await this.fetchImpl(`${ep.baseUrl}/chat/completions`, {
        method: 'POST',
        signal: ctl.signal,
        headers: { 'content-type': 'application/json', ...(ep.apiKey ? { authorization: `Bearer ${ep.apiKey}` } : {}) },
        body: JSON.stringify({
          model: ep.model,
          temperature: 0.2,
          max_tokens: c.maxTokens,
          messages: [{ role: 'system', content: c.system }, { role: 'user', content: c.user }],
        }),
      });
      if (!res.ok) return { data: null, tokens: 0 }; // 429 / 5xx -> next endpoint or template fallback
      const body = (await res.json()) as { choices?: Array<{ message?: { content?: string } }>; usage?: { total_tokens?: number } };
      const tokens = body.usage?.total_tokens ?? 0;
      const content = body.choices?.[0]?.message?.content ?? '';
      return { data: c.validate(extractJson(content)), tokens };
    } catch {
      return { data: null, tokens: 0 };
    } finally {
      clearTimeout(timer);
    }
  }
}
