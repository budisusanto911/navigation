import { bearing } from '@nav/shared';
import type { LatLng, NavigationBundle, Telemetry } from '@nav/shared';
import { finalizeBundle, draftSteps, pickLandmarkSteps } from './bundle';
import type { Texts } from './bundle';
import type { Brain } from './brain';
import type { PlacesProvider, RawRoute } from './types';

export interface PrepDeps { places: PlacesProvider; brain: Brain }

/**
 * Turn a raw route into a self-contained NavigationBundle.
 * Cost guards: max 5 Places lookups (high-risk first), one batched AI call, template fallback for everything.
 */
export async function prepareBundle(
  d: PrepDeps, raw: RawRoute, routeId: string, dest: LatLng, destName: string | undefined, useAi: boolean,
): Promise<{ bundle: NavigationBundle; telemetry: Telemetry }> {
  const { steps } = draftSteps(raw);
  const picks = pickLandmarkSteps(steps, 12);
  const names = await Promise.all(
    picks.map((s) => {
      const prev = raw.poly[Math.max(0, s.polyIdx - 1)];
      const cur = raw.poly[s.polyIdx];
      const h = prev && cur && (prev.lat !== cur.lat || prev.lng !== cur.lng) ? bearing(prev, cur) : undefined;
      return d.places.landmark({ lat: s.lat, lng: s.lng }, h).catch(() => undefined);
    }),
  );
  picks.forEach((s, i) => { s.landmark = names[i]; });

  let texts = new Map<number, Texts>();
  let telemetry: Telemetry = { aiMs: 0, tokens: 0, cached: false, provider: 'template' };
  if (useAi) {
    const r = await d.brain.enrichTurns(steps);
    texts = r.texts;
    telemetry = r.telemetry;
  }
  return { bundle: finalizeBundle(raw, routeId, steps, texts, dest, destName), telemetry };
}
