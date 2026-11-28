import type { LatLng, Vehicle } from '@nav/shared';

export interface RawStep {
  maneuver: string;
  instruction: string;
  roadName: string;
  distanceM: number;
  start: LatLng;
}
export interface RawRoute {
  id: string;
  durationSec: number;
  distanceM: number;
  poly: LatLng[];
  steps: RawStep[];
}
export interface RouteRequest {
  origin: LatLng;
  destination: LatLng;
  via?: LatLng;
  vehicle: Vehicle;
  avoidTolls?: boolean;
  alternatives: boolean;
}
export interface RoutingProvider {
  readonly name: string;
  compute(req: RouteRequest): Promise<RawRoute[]>;
}
export interface PlacesProvider {
  readonly name: string;
  search(q: string): Promise<Array<{ label: string; lat: number; lng: number }>>;
  /** one prominent landmark within ~150 m of p, optionally oriented by approach heading */
  landmark(p: LatLng, heading?: number): Promise<string | undefined>;
}
