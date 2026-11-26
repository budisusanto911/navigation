# Unified WebSocket Event Contract (`shared/`)

All frames are JSON: `{ "type": "<event>", "ts": 1700000000000, "payload": { ... } }`.

## Client -> Server
- `session:plan` — `{ origin: LatLng, destination: LatLng, vehicle: "MOTOR" | "CAR", avoidTolls?: boolean, pref: "ANTI_NYASAR" | "FASTEST" | "MAIN_ROADS" }` *(Note: `MOTOR` always enforces `avoidTolls: true`)*
- `route:select` — `{ sessionId: string, routeId: string }`
- `gps:update` — `{ sessionId: string, lat: number, lng: number, speedMps: number, heading: number, accuracy: number }`
- `nav:clarify` — `{ sessionId: string, lat: number, lng: number, question?: string }` *(1-tap "Bingung? Jelaskan Ulang" trigger)*
- `session:resume` — `{ sessionId: string, activeRouteId: string, stepIndex: number }`
- `ping` — `{}`

## Server -> Client
- `route:options` — `{ sessionId: string, recommendedId: string, routes: RouteOption[], telemetry: { aiMs: number, tokens: number, cached: boolean, provider: string } }`
- `nav:bundle` — `{ sessionId: string, routeId: string, polyline: LatLng[], steps: EnrichedStep[], destination: LatLng }`
- `nav:turn_alert` — `{ stepIndex: number, stage: "PREP" | "NEAR" | "NOW", distanceMeters: number, instruction: string, landmark?: string, lane: LaneType, nextLaneHint?: string, isHighRiskJunction: boolean, priority: "NORMAL" | "HIGH" | "CRITICAL" }`
- `nav:wrong_turn` — `{ status: "DETECTED" | "RECOVERED", spoken: string, banner: string, newBundle?: NavigationBundle }`
- `nav:clarify_reply` — `{ spoken: string, banner: string, lane?: LaneType, landmark?: string }`
- `nav:arrived` — `{ spoken: string, destinationName?: string, side?: "LEFT" | "RIGHT" | "AHEAD" }`
- `nav:voice_cue` — `{ id: string, text: string, priority: "NORMAL" | "HIGH" | "CRITICAL" }`
- `pong` — `{}`
- `error` — `{ code: string, message: string, recoverable: boolean }`

## REST Helpers (`backend/`)
- `GET /api/places/search?q=...&sessionToken=...` — Place autocomplete (Google Places w/ session token or free Nominatim fallback in mock/free mode).
- `POST /api/places/resolve-url` — Resolve pasted Google Maps / WhatsApp short links (`maps.app.goo.gl/...`) into `{ lat, lng, label }`.

## Key Types
- `LaneType`: `"LEFT" | "KEEP_LEFT" | "CENTER" | "KEEP_RIGHT" | "RIGHT" | "UTURN"`
- `EnrichedStep`: `{ index, lat, lng, maneuver, roadName, distanceMeters, landmark?, lane, isHighRiskJunction, prep300, near100, now30 }`
