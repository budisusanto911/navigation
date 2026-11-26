---
name: nav-protocol-and-geo
description: >-
  Use when implementing or modifying shared WebSocket contracts, Zod event schemas,
  Geo-Engine calculations (Haversine, point-to-polyline off-route detection, adaptive
  turn distance triggers, lookahead lane hints), or offline NavigationBundle sync.
---

# Unified WebSocket Protocol & Geo-Engine

All real-time navigation math lives in `shared/` as pure, zero-dependency TypeScript functions so both `backend/` and `web/` execute identical logic (and `android/` ports the exact same formulas).

## Geo-Engine Core Formulas & Thresholds
1. **Distance to Next Maneuver:** Haversine distance (`meters`) along remaining polyline segments to the next critical step.
2. **Speed-Adaptive Turn Triggers:**
   - Speed `< 45 km/h` (city): `prep = 220m`, `near = 90m`, `now = 30m`
   - Speed `>= 45 km/h` (arterial/toll): `prep = 400m`, `near = 150m`, `now = 45m`
   - Track fired triggers per `stepIndex` (`Set<string>`) so each cue fires strictly once.
3. **Anti-False-Positive Off-Route Detection:**
   - Compute perpendicular distance from `(lat, lng)` to the nearest segment on the active route polyline.
   - Threshold: `max(35m, gpsAccuracyMeters * 1.2)`.
   - Require **3 consecutive samples** exceeding threshold (or 2 samples if heading diverges `> 60°` from segment bearing) before emitting `OFF_ROUTE`.
   - Enforce a **10-second cooldown** between reroute API calls to avoid API/token storms.
4. **Lookahead Lane Guidance:**
   - Map `FORK_LEFT`, `RAMP_LEFT`, `KEEP_LEFT`, `TURN_LEFT` -> `LEFT` / `KEEP_LEFT`.
   - Map `FORK_RIGHT`, `RAMP_RIGHT`, `KEEP_RIGHT`, `TURN_RIGHT` -> `RIGHT` / `KEEP_RIGHT`.
   - If the *next* step occurs `< 200m` after a turn, append a lookahead hint (e.g., turn left then immediate right -> `"Setelah belok kiri, segera pindah lajur kanan"`).

## Offline Resilience Protocol
- On `route:select`, server returns a self-contained `NavigationBundle` (encoded polyline, decoded points or lightweight coords, all pre-computed turn scripts, lane hints, landmarks).
- Client stores `NavigationBundle` in memory (and `sessionStorage` / Android `SavedState`).
- If WebSocket closes, client flips `mode = OFFLINE_LOCAL` and continues firing turn alerts & voice cues from the local Geo-Engine.
- Reconnect uses exponential backoff (`1s -> 2s -> 4s -> max 15s`) and sends `session:resume` with `{ sessionId, lastStepIndex }`.

## Event Contract Reference
Read [ws-events.md](./references/ws-events.md) when defining or modifying `shared/` Zod schemas or client/server handlers.

## Verification
- Unit-test Geo-Engine with synthetic coordinates: straight path, 300m/100m/30m thresholds, single GPS jitter spike (must NOT trigger off-route), sustained 45m deviation (MUST trigger off-route), and lookahead lane shift.
