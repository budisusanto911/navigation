// Pure types (no runtime deps) shared by backend, web and (ported to) android.
export interface LatLng { lat: number; lng: number }
export type Vehicle = 'MOTOR' | 'CAR';
export type Pref = 'ANTI_NYASAR' | 'FASTEST' | 'MAIN_ROADS';
export type Priority = 'NORMAL' | 'HIGH' | 'CRITICAL';
export type Stage = 'PREP' | 'NEAR' | 'NOW';
export type LaneType = 'LEFT' | 'KEEP_LEFT' | 'CENTER' | 'KEEP_RIGHT' | 'RIGHT' | 'UTURN';

export interface GpsFix {
  lat: number;
  lng: number;
  speedMps: number;
  heading: number;
  accuracy: number;
}

export interface EnrichedStep {
  index: number;
  lat: number;
  lng: number;
  /** index of polyline vertex where the maneuver happens */
  polyIdx: number;
  maneuver: string;
  roadName: string;
  /** meters from this maneuver to the next maneuver (or destination) */
  distanceMeters: number;
  landmark?: string;
  lane: LaneType;
  nextLaneHint?: string;
  isHighRisk: boolean;
  /** distance-free spoken texts (distance is prepended at runtime) */
  prep300: string;
  near100: string;
  now30: string;
}

export interface NavigationBundle {
  routeId: string;
  /** Google encoded polyline (precision 5) */
  polyline: string;
  steps: EnrichedStep[];
  destination: LatLng;
  destinationName?: string;
  distanceMeters: number;
  durationSec: number;
}

export interface RouteOption {
  id: string;
  durationMin: number;
  distanceKm: number;
  turnCount: number;
  complexCount: number;
  narrowRatio: number;
  antiNyasarScore: number;
  badge: string;
  reason: string;
  mainRoads: string[];
  /** encoded, decimated polyline for map preview */
  polyline: string;
}

export interface Telemetry { aiMs: number; tokens: number; cached: boolean; provider: string }

export interface TurnAlert {
  stepIndex: number;
  stage: Stage;
  distanceMeters: number;
  instruction: string;
  landmark?: string;
  lane: LaneType;
  nextLaneHint?: string;
  isHighRisk: boolean;
  priority: Priority;
}

// ---------- Client -> Server ----------
export interface PlanPayload {
  origin: LatLng;
  destination: LatLng;
  destinationName?: string;
  via?: LatLng;
  viaName?: string;
  vehicle: Vehicle;
  avoidTolls?: boolean;
  pref: Pref;
}
export type ClientMsg =
  | { type: 'session:plan'; payload: PlanPayload }
  | { type: 'route:select'; payload: { sessionId: string; routeId: string } }
  | { type: 'gps:update'; payload: GpsFix & { sessionId: string } }
  | { type: 'nav:clarify'; payload: { sessionId: string; lat: number; lng: number; question?: string } }
  | { type: 'nav:avoid_ahead'; payload: { sessionId: string; lat: number; lng: number } }
  | { type: 'session:resume'; payload: { sessionId: string; activeRouteId: string; stepIndex: number } }
  | { type: 'ping'; payload?: Record<string, never> };

// ---------- Server -> Client ----------
export type ServerMsg =
  | { type: 'route:options'; payload: { sessionId: string; recommendedId: string; routes: RouteOption[]; telemetry: Telemetry } }
  | { type: 'nav:bundle'; payload: { sessionId: string; bundle: NavigationBundle; telemetry?: Telemetry } }
  | { type: 'nav:turn_alert'; payload: TurnAlert }
  | { type: 'nav:wrong_turn'; payload: { status: 'DETECTED' | 'RECOVERED'; spoken: string; banner: string; newBundle?: NavigationBundle } }
  | { type: 'nav:clarify_reply'; payload: { spoken: string; banner: string; lane?: LaneType; landmark?: string } }
  | { type: 'nav:confirmed'; payload: { roadName: string; spoken: string; banner: string } }
  | { type: 'nav:arrived'; payload: { spoken: string; destinationName?: string } }
  | { type: 'nav:voice_cue'; payload: { id: string; text: string; priority: Priority } }
  | { type: 'session:resumed'; payload: { sessionId: string; ok: boolean } }
  | { type: 'pong'; payload: Record<string, never> }
  | { type: 'error'; payload: { code: string; message: string; recoverable: boolean } };

export interface PlaceHit { label: string; lat: number; lng: number }

export interface PlaceRecommendation {
  label: string;
  lat: number;
  lng: number;
  category?: string;
  address?: string;
  note?: string;
  photoUrl?: string;
}

export type AgentIntent = 'SET_TRIP' | 'UPDATE_PREF' | 'SELECT_ROUTE' | 'START_NAV' | 'CLARIFY' | 'CHAT';

export interface AgentTurn { role: 'user' | 'assistant'; text: string }

export interface AgentRouteSummary {
  id: string;
  badge: string;
  durationMin: number;
  distanceKm: number;
  antiNyasarScore: number;
  mainRoads: string[];
}

export interface AgentChatRequest {
  message: string;
  context: {
    originLabel?: string;
    destLabel?: string;
    vehicle: Vehicle;
    pref: Pref;
    phase: 'plan' | 'routes' | 'nav' | 'arrived';
    routes?: AgentRouteSummary[];
    selectedRouteId?: string;
  };
  history?: AgentTurn[];
}

export interface AgentChatResponse {
  reply: string;
  intent: AgentIntent;
  originQuery?: string;
  destQuery?: string;
  viaQuery?: string;
  vehicle?: Vehicle;
  pref?: Pref;
  selectRouteId?: string;
  shouldPlan?: boolean;
  quickReplies?: string[];
  recommendations?: PlaceRecommendation[];
  telemetry?: Telemetry;
}
