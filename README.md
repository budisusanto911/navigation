# navigation — AI-Navigation (Smart Anti-Nyasar Co-Pilot)

Ultra-lightweight, offline-resilient AI navigation co-pilot (Web PWA + Native Android) powered by OpenStreetMap (OSRM, Valhalla, Photon, Nominatim) and free-tier OpenAI-compatible LLMs (Groq, NVIDIA NIM, OpenRouter, Gemini, Ollama).

## Structure
- `shared/` — Pure TypeScript types, Zod WebSocket schemas, deterministic `NavEngine`, and Indonesian template engine.
- `backend/` — Fastify + WebSocket gateway, Route Compressor, LRU cache, OSM/Valhalla/OSRM routing, and pluggable AI Adapter.
- `web/` — Ultra-lightweight Vite + TypeScript PWA (`~11.5 KB` gzipped JS) with Leaflet + OSM, junction zoom inset, visual lane guidance, priority Web Speech TTS, and built-in GPS Simulator.
- `android/` — Native Kotlin + Jetpack Compose + OSMDroid + OkHttp WebSocket + Adaptive Foreground Service + AudioFocus TTS.

## Quick Start
```bash
cp .env.example .env
npm install
npm run dev:backend
npm run dev:web
```
