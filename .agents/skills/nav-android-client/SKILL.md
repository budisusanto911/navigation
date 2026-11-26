---
name: nav-android-client
description: >-
  Use when creating, modifying, or debugging the native Android app in android/
  (Kotlin + Jetpack Compose + OkHttp WebSocket + FusedLocationProvider +
  Foreground Service + Android TextToSpeech with AudioFocus ducking).
---

# Native Android Client (`android/`)

Build a lightweight, battery-friendly Kotlin + Jetpack Compose client that connects to the exact same backend WebSocket contract as the Web PWA.

## Core Architecture
- **Networking:** `OkHttp` WebSocket client with exponential backoff reconnect (`1s..15s`) and `kotlinx.serialization` matching `shared/` JSON contracts.
- **Location Tracking:** `FusedLocationProviderClient` with **adaptive intervals**:
  - `3000 ms` (`PRIORITY_BALANCED_POWER_ACCURACY` / `HIGH_ACCURACY`) when `> 500m` from next maneuver.
  - `1000 ms` (`PRIORITY_HIGH_ACCURACY`) when `<= 400m` from next maneuver or `OFF_ROUTE`.
- **Background Reliability:** Run active navigation inside a **Foreground Service** (`foregroundServiceType="location"`) with an ongoing notification showing the next turn + distance so voice cues continue if the screen is locked or user switches apps.
- **Offline Local Geo-Engine:** Port the pure Haversine + point-to-polyline functions from `shared/` into a small `GeoEngine.kt` utility so turn alerts continue uninterrupted during cellular dead zones.
- **AI Voice & AudioFocus:**
  - Use Android `TextToSpeech` with `Locale("id", "ID")`.
  - Request `AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK` before speaking so background music ducks smoothly and resumes after `onDone`.
  - Priority queue: `CRITICAL` uses `TextToSpeech.QUEUE_FLUSH`; `HIGH`/`NORMAL` use `QUEUE_ADD` with stale-cue eviction.
- **Glanceable Compose UI:**
  - Keep screen awake (`WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON`) during active navigation.
  - High-contrast Day/Night theme, large lane arrows, and Google Maps Compose (`maps-compose`) with minimal recompositions (`remember` polyline state).

## Verification
- Run `./gradlew :app:testDebugUnitTest` (verify `GeoEngine.kt` matches `shared/` test vectors) and `./gradlew :app:assembleDebug`.
- Test mock location replay on an Android emulator or device with airplane-mode toggle to verify offline continuity.
