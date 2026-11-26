---
name: nav-fast-verify
description: >-
  Use when running fast automated checks, unit tests, headless GPS route simulations,
  bundle size budgets, or generating realistic mock navigation fixtures without
  calling paid APIs.
---

# Fast Verification & Mock Simulation Harness

Verify all 5 AI-Navigation features in seconds without external API keys or outdoor drives.

## Standard Verification Flow
Run checks in one chained command after edits:
1. Type-check & unit tests (`shared/` + `backend/`):
   `npm run typecheck && npm test`
2. Web production build & bundle size check (`< 60 KB` gzipped app code):
   `npm run build --workspace=web`

## Required Automated Scenarios
Every backend/Geo-Engine change must keep these deterministic test scenarios green:
1. **Route Understanding & Compression:** Raw mock Google Routes payload compresses to `< 400` tokens; Anti-Nyasar Score ranks simple main-road route above narrower zig-zag route.
2. **Smart Turn & Lane Lookahead:** Replaying synthetic GPS points fires `PREP`, `NEAR` (with landmark), and `NOW` strictly once per step, plus lookahead lane shift when two turns are `< 200m` apart.
3. **Anti-False-Positive GPS Jitter:** A single 50m GPS jump must NOT trigger `OFF_ROUTE`.
4. **Wrong Turn Recovery:** 3 consecutive points `> 40m` off-polyline trigger `OFF_ROUTE`, return recovery guidance, and respect the 10s reroute cooldown.
5. **AI Timeout / HTTP 429 Fallback:** Mocked failing AI provider falls back to Indonesian template engine in `< 10 ms`.
6. **Offline Continuity:** Closing WebSocket mid-route allows local Geo-Engine to continue emitting turn alerts from `NavigationBundle`.

## Mock Fixture Design
Keep mock routes realistic for Indonesian roads (e.g., Jakarta South corridor: main road with flyover fork vs narrow shortcut with many turns, plus realistic landmarks like `SPBU Pertamina`, `Indomaret`, `Masjid Al-Azhar`) so manual UI demos immediately showcase the Anti-Nyasar advantage.
