---
name: nav-web-lightweight
description: >-
  Use when building, optimizing, or debugging the lightweight cross-platform Web PWA
  in web/ (Vite + TS), including MapAdapter (Google Maps / OSM fallback), Glanceable
  Driving UX, WakeLock, Web Speech API Priority Audio Queue, Offline Geo-Engine, and
  the Built-in GPS Simulator.
---

# Ultra-Lightweight Cross-Platform Web PWA (`web/`)

Deliver instant load and smooth 60fps map rendering on low-end Android phones, iOS Safari, and desktops while staying under the `< 60 KB` gzipped app bundle budget.

## Architecture & Performance Rules
1. **Zero Bloat Stack:** Vite + TypeScript (Vanilla DOM or Preact). No heavy component libraries, no moment/lodash, no heavy CSS runtime. Use clean modern CSS custom properties for Daylight High-Contrast and Night Mode.
2. **Dual `MapAdapter` Interface:**
   - Implement a tiny `MapAdapter` interface (`init`, `drawRoutes`, `highlightRoute`, `updateUserMarker`, `panTo`, `destroy`).
   - `GoogleMapsAdapter`: Used when `VITE_GOOGLE_MAPS_KEY` is provided.
   - `LightweightOsmAdapter` (Leaflet / Canvas tile layer loaded lazily): Used automatically in Mock/Free Dev mode so the full app works without billing.
3. **Glanceable Driving UX (Safety First):**
   - **Easy Destination Input:** Place Autocomplete (debounced 350ms), **"Lokasi Saya"**, tap-on-map, local Favorites, and **Paste Google Maps / WhatsApp Link** (`maps.app.goo.gl/...`).
   - Top banner: Single high-contrast maneuver card (huge distance number, visual Lane Guidance arrows, short bold landmark text, distinct badge for Flyover/Underpass High-Risk Junctions).
   - Map Controls: **Heading-Up** rotation + speed-based auto-zoom + 1-tap **Re-center** button.
   - Bottom sheet: Collapsible route cards (Anti-Nyasar Score badge + 1-line AI reason + Motor/Mobil toggle) before trip; compact ETA + **"Bingung? Jelaskan Ulang"** 1-tap clarify button + Mute/Stop during trip; clean Arrival screen (`< 25m`).
   - Minimum tap target: `48x48px`. Support `Daylight High-Contrast` and `Auto Night` themes. Include `manifest.json` + lightweight Service Worker (app-shell cache) for instant launch on 3G.
4. **Mobile Browser Realities (iOS Safari & Android Chrome):**
   - **Audio Unlock:** Call an empty/short `speechSynthesis.speak()` inside the user's click handler on **"Mulai Navigasi"** so iOS Safari unlocks voice output.
   - **Priority Audio Queue:** `CRITICAL` calls `speechSynthesis.cancel()` immediately before speaking; `HIGH` queues next; `NORMAL` drops if older than 6s. Auto-select `id-ID` voice.
   - **Screen Wake Lock:** Request `navigator.wakeLock?.request('screen')` while navigating and re-acquire on `visibilitychange`.
   - **HTTPS Warning:** Display a subtle non-blocking hint if `location.protocol !== 'https:' && location.hostname !== 'localhost'` explaining that mobile GPS requires HTTPS.
5. **Built-in GPS Simulator (Dev & Demo Mode):**
   - Allow testing all 5 features at a desk without moving: Play/Pause, speed (`1x`, `2x`, `5x`), **"Simulasi Salah Belok"** (offsets GPS 60m off-polyline for 4 ticks), and **"Simulasi Putus Sinyal"** (closes WS to verify Offline Local Geo-Engine).
   - Show an optional compact **Perf & Token HUD** (`WS ms | AI ms | Tokens | Cache | Online/Offline`).

## Verification
- Run `npm run build --workspace=web` and inspect Vite's gzipped JS bundle size (`< 60 KB` target for app code).
- Test in Simulator: normal route replay -> verify 300m/100m/30m voice & lane cues -> trigger Wrong Turn -> verify recovery -> toggle Offline -> verify alerts still fire.
