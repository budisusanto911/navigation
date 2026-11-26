# AI Navigasi — Android Client (Kotlin + Jetpack Compose)

Native Android client connecting to the same WebSocket + REST backend as the Web PWA.

## Features
- **Glanceable Driving HUD:** Large turn arrow, rounded distance, visual 3-lane bar, landmark pill, high-risk flyover/underpass warning, and 1-tap **"Bingung? Jelaskan Ulang"**.
- **Adaptive Foreground Service:** `FusedLocationProviderClient` polls every `3s` on straight stretches and ramps up to `1s` (`PRIORITY_HIGH_ACCURACY`) within `400m` of a turn or when off-route.
- **Offline Local Geo-Engine:** Exact Kotlin port of `shared/` (`GeoEngine.kt`). Automatically takes over turn alerts & voice cues if WebSocket disconnects, and sends `session:resume` on reconnect.
- **AudioFocus TTS:** `VoiceQueue.kt` uses Indonesian `TextToSpeech` with `AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK` and `CRITICAL` interruption.
- **Zero-Key Fallback:** Leave `MAPS_API_KEY` empty to use the built-in Canvas route/marker fallback while testing all navigation & voice features.

## Configuration
Edit `android/local.properties` (git-ignored):
```properties
sdk.dir=/home/gli-budi-agf/Android/Sdk
NAV_BACKEND_URL=http://10.0.2.2:8787
MAPS_API_KEY=
NAV_ACCESS_KEY=
```
*(Use `10.0.2.2` for the Android Emulator, or your computer's LAN IP e.g. `http://192.168.1.10:8787` for a physical phone).*

## Build & Test
Open `android/` in Android Studio (which provides the Gradle wrapper) or run with Gradle:
```bash
cd android
gradle :app:testDebugUnitTest :app:assembleDebug
```
