import { z } from 'zod';
import type { ClientMsg } from './types';

const num = z.number().finite();
const latLng = z.object({ lat: num.min(-90).max(90), lng: num.min(-180).max(180) });
const id = z.string().min(1).max(64);

const plan = z.object({
  origin: latLng,
  destination: latLng,
  destinationName: z.string().max(200).optional(),
  vehicle: z.enum(['MOTOR', 'CAR']),
  avoidTolls: z.boolean().optional(),
  pref: z.enum(['ANTI_NYASAR', 'FASTEST', 'MAIN_ROADS']),
});

const finiteOr = (d: number) => z.preprocess((v) => (typeof v === 'number' && Number.isFinite(v) ? v : d), z.number().finite());

const gps = z.object({
  sessionId: id,
  lat: num.min(-90).max(90),
  lng: num.min(-180).max(180),
  speedMps: finiteOr(0).pipe(z.number().min(0).max(120)),
  heading: finiteOr(0).pipe(z.number().min(0).max(360)),
  accuracy: finiteOr(0).pipe(z.number().min(0).max(5000)),
});

export const clientMsgSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('session:plan'), payload: plan }),
  z.object({ type: z.literal('route:select'), payload: z.object({ sessionId: id, routeId: id }) }),
  z.object({ type: z.literal('gps:update'), payload: gps }),
  z.object({ type: z.literal('nav:clarify'), payload: z.object({ sessionId: id, lat: num, lng: num, question: z.string().max(200).optional() }) }),
  z.object({ type: z.literal('nav:avoid_ahead'), payload: z.object({ sessionId: id, lat: num, lng: num }) }),
  z.object({ type: z.literal('session:resume'), payload: z.object({ sessionId: id, activeRouteId: id, stepIndex: z.number().int().min(0) }) }),
  z.object({ type: z.literal('ping'), payload: z.object({}).optional() }),
]);

export function parseClientMsg(raw: string): ClientMsg | null {
  try {
    const r = clientMsgSchema.safeParse(JSON.parse(raw));
    return r.success ? (r.data as ClientMsg) : null;
  } catch {
    return null;
  }
}
