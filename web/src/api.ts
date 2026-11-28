import type { AgentChatRequest, AgentChatResponse, PlaceHit } from '@nav/shared';
import { store } from './store';

export interface AppConfig { maps: 'google' | 'mock'; mapsJsKey: string; ai: string }

const headers = (): Record<string, string> => {
  const k = store.key();
  return k ? { 'x-access-key': k } : {};
};

export async function getConfig(): Promise<AppConfig> {
  try {
    const r = await fetch('/api/config', { headers: headers() });
    if (r.ok) return (await r.json()) as AppConfig;
  } catch { /* offline */ }
  return { maps: 'mock', mapsJsKey: '', ai: 'mock' };
}

export async function searchPlaces(q: string, signal?: AbortSignal): Promise<PlaceHit[]> {
  try {
    const r = await fetch(`/api/places/search?q=${encodeURIComponent(q)}`, { headers: headers(), signal });
    return r.ok ? ((await r.json()) as { results: PlaceHit[] }).results : [];
  } catch { return []; }
}

export async function resolveUrl(url: string): Promise<PlaceHit | null> {
  try {
    const r = await fetch('/api/places/resolve-url', { method: 'POST', headers: { 'content-type': 'application/json', ...headers() }, body: JSON.stringify({ url }) });
    return r.ok ? ((await r.json()) as PlaceHit) : null;
  } catch { return null; }
}

export async function agentChat(req: AgentChatRequest): Promise<AgentChatResponse | null> {
  try {
    const r = await fetch('/api/agent/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers() },
      body: JSON.stringify(req),
    });
    return r.ok ? ((await r.json()) as AgentChatResponse) : null;
  } catch { return null; }
}

export async function reverseGeocode(lat: number, lng: number): Promise<string | null> {
  try {
    const r = await fetch(`/api/places/reverse?lat=${lat}&lng=${lng}`, { headers: headers() });
    return r.ok ? ((await r.json()) as { label: string | null }).label : null;
  } catch { return null; }
}

export async function getTurnInfo(lat: number, lng: number, heading?: number): Promise<{ landmarks: string[]; photoUrl?: string }> {
  try {
    const h = heading !== undefined && Number.isFinite(heading) ? `&heading=${Math.round(heading)}` : '';
    const r = await fetch(`/api/places/turn-info?lat=${lat}&lng=${lng}${h}`, { headers: headers() });
    return r.ok ? ((await r.json()) as { landmarks: string[]; photoUrl?: string }) : { landmarks: [] };
  } catch { return { landmarks: [] }; }
}

export function wsUrl(): string {
  const k = store.key();
  const base = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  return k ? `${base}?key=${encodeURIComponent(k)}` : base;
}
