import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface AiEndpoint { baseUrl: string; apiKey: string; model: string }
export interface Config {
  port: number;
  host: string;
  accessKey: string;
  corsOrigins: string[];
  ai: { provider: string; primary: AiEndpoint | null; fallback: AiEndpoint | null; pretripMs: number; realtimeMs: number };
  webDist: string;
}

const PRESETS: Record<string, { baseUrl: string; model: string; needsKey: boolean }> = {
  groq: { baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.1-8b-instant', needsKey: true },
  nvidia: { baseUrl: 'https://integrate.api.nvidia.com/v1', model: 'meta/llama-3.1-8b-instruct', needsKey: true },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'meta-llama/llama-3.3-70b-instruct:free', needsKey: true },
  gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash-lite', needsKey: true },
  ollama: { baseUrl: 'http://localhost:11434/v1', model: 'llama3.2:3b', needsKey: false },
};

/** Minimal .env loader (no dependency). Existing process.env values win. */
export function loadDotEnv(paths = ['.env', '../.env']): void {
  for (const p of paths) {
    const f = resolve(process.cwd(), p);
    if (!existsSync(f)) continue;
    for (const line of readFileSync(f, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (!m || line.trim().startsWith('#')) continue;
      if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
    return;
  }
}

type Env = Record<string, string | undefined>;

function endpoint(provider: string, baseUrl?: string, apiKey?: string, model?: string): AiEndpoint | null {
  if (provider === 'mock') return null;
  const preset = PRESETS[provider];
  const base = baseUrl || preset?.baseUrl;
  const mdl = model || preset?.model;
  const needsKey = preset ? preset.needsKey : true;
  if (!base || !mdl || (needsKey && !apiKey)) return null;
  return { baseUrl: base.replace(/\/$/, ''), apiKey: apiKey ?? '', model: mdl };
}

export function loadConfig(env: Env = process.env): Config {
  const provider = (env.AI_PROVIDER || 'mock').toLowerCase();
  const fb = env.AI_FALLBACK_BASE_URL
    ? endpoint('custom', env.AI_FALLBACK_BASE_URL, env.AI_FALLBACK_API_KEY, env.AI_FALLBACK_MODEL)
    : null;
  return {
    port: Number(env.PORT || 8787),
    host: env.HOST || '0.0.0.0',
    accessKey: env.APP_ACCESS_KEY || '',
    corsOrigins: (env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
    ai: {
      provider,
      primary: endpoint(provider, env.AI_BASE_URL, env.AI_API_KEY, env.AI_MODEL),
      fallback: fb,
      pretripMs: Number(env.AI_TIMEOUT_PRETRIP_MS || 5000),
      realtimeMs: Number(env.AI_TIMEOUT_REALTIME_MS || 2500),
    },
    webDist: env.WEB_DIST || resolve(process.cwd(), env.npm_package_name ? '../web/dist' : 'web/dist'),
  };
}
