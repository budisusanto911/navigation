# AI-Navigation — Project Rules

Ultra-lightweight, offline-resilient, anti-nyasar AI navigation co-pilot (Web PWA + Android) backed by Google Maps Platform and free-tier OpenAI-compatible LLMs.

## Monorepo Layout
- `shared/` — Pure TypeScript types, Zod WebSocket schemas, and deterministic Geo-Engine math (shared by `backend/` and `web/`).
- `backend/` — Fastify + TypeScript + `@fastify/websocket`, Google Maps & Places clients, Route Compressor, LRU cache, and Pluggable AI Adapter.
- `web/` — Ultra-lightweight Vite + TypeScript PWA (`MapAdapter`, Web Speech Priority Queue, Local Offline Geo-Engine, Built-in GPS Simulator).
- `android/` — Native Kotlin + Jetpack Compose + OkHttp WebSocket + FusedLocation + Foreground Service + Android TTS.

## Non-Negotiable Budgets & Constraints
1. **Ultra-Lightweight Web:** Keep app JS bundle `< 60 KB` gzipped (excluding external map SDK). Prefer Vanilla TS or Preact; avoid heavy frameworks (no Next.js, no Redux, no bloated UI kits).
2. **Zero-Delay Navigation (< 10 ms):** Never call an LLM per GPS tick. Pre-compute route scripts once on trip start; trigger alerts deterministically via Geo-Engine; call AI on-demand ONLY for Wrong Turn Recovery or user Q&A.
3. **Zero-Failure Resilience:**
   - Every AI call MUST enforce strict timeouts (`2.5s` real-time, `5s` pre-trip) and fall back cleanly to the deterministic Indonesian Template Engine on timeout or HTTP 429.
   - Clients MUST cache the active `NavigationBundle` and run local Geo-Engine fallback when WebSocket disconnects.
4. **Unified Real-Time Protocol:** Use WebSocket (WSS) with JSON schemas from `shared/` for both Web and Android. Never duplicate event schemas.
5. **Token Economy (Runtime & Dev):**
   - Always compress Google Routes JSON via `RouteCompressor` before sending to any LLM (target `< 400` input tokens).
   - Cache route analyses and turn landmarks (LRU/SQLite) to avoid redundant API calls.
   - Enforce strict JSON output + tight `max_tokens` on every AI prompt.
6. **Provider-Agnostic Free AI:** All LLM calls go through the OpenAI-compatible adapter configured purely via `.env` (`AI_PROVIDER`, `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`, plus `mock` mode).
7. **Security:** Never expose Google Routes/Places or AI API keys in frontend bundles. Validate all WS/HTTP payloads with Zod.

## Agent Efficiency Rules (Save Tokens & Move Fast)
- Read `shared/` schemas first before touching `backend/`, `web/`, or `android/`.
- Load the relevant workspace skill in `.agents/skills/` before implementing a subsystem—do not reinvent conventions.
- Batch independent file reads/edits and chain verification commands (`npm run typecheck && npm test`).
- Use `mock` mode + GPS Simulator to verify changes locally before requiring live API keys.

## Workspace Skills (Load On-Demand)
- `nav-ai-prompt-optimizer` — Route compression, ultra-compact JSON prompts, free AI adapter, and Indonesian rule-based fallback.
- `nav-protocol-and-geo` — Unified WS contract, Geo-Engine math, adaptive GPS, lookahead lane guidance, and offline sync.
- `nav-web-lightweight` — Lean Vite PWA, dual MapAdapter, Glanceable Driving UX, WakeLock, Web Speech queue, and GPS Simulator.
- `nav-android-client` — Kotlin/Compose architecture, OkHttp WS reconnect, Foreground Service, FusedLocation, and AudioFocus TTS.
- `nav-fast-verify` — Fast headless simulation, bundle budget checks, and mock route generators.
