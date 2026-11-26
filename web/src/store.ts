import type { PlaceHit } from '@nav/shared';

export interface FavPlace { name: string; lat: number; lng: number; label: string }

const get = <T>(k: string, d: T): T => { try { return JSON.parse(localStorage.getItem(k) ?? '') as T; } catch { return d; } };
const set = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* quota/private mode */ } };

export const store = {
  key: (): string => {
    const u = new URLSearchParams(location.search).get('key');
    if (u) set('nav.key', u);
    return get<string>('nav.key', '');
  },
  favs: () => get<FavPlace[]>('nav.favs', []),
  addFav(f: FavPlace) { set('nav.favs', [f, ...this.favs().filter((x) => x.name !== f.name)].slice(0, 6)); },
  hist: () => get<PlaceHit[]>('nav.hist', []),
  addHist(h: PlaceHit) { set('nav.hist', [h, ...this.hist().filter((x) => x.label !== h.label)].slice(0, 5)); },
  prefs: () => get<{ vehicle: 'MOTOR' | 'CAR'; pref: string; theme: string }>('nav.prefs', { vehicle: 'MOTOR', pref: 'ANTI_NYASAR', theme: 'auto' }),
  savePrefs(p: Partial<{ vehicle: 'MOTOR' | 'CAR'; pref: string; theme: string }>) { set('nav.prefs', { ...this.prefs(), ...p }); },
};
