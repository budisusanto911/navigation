---
name: nav-ai-prompt-optimizer
description: >-
  Use when implementing or tuning the backend AI Provider Adapter, Route Compressor,
  caching layer, structured JSON prompts, or deterministic Indonesian fallback templates
  for Route Understanding, Smart Turn Prediction, Lane Guidance, and Wrong Turn Recovery.
---

# Navigation AI Prompt & Cost Optimizer

Keep runtime AI generation fast (`< 1s` on Groq/Flash-Lite), ultra-cheap (`< 400` input tokens), and 100% resilient to free-tier rate limits (`429`) or timeouts.

## Core Rules
1. **Never send raw Google Routes JSON to an LLM.** Always run `RouteCompressor` first to strip polylines, raw geometry, and unused metadata into a compact summary.
2. **One Call Per Trip Start:** Generate Route Understanding (Anti-Nyasar Score + comparison) and Smart Turn + Lane Scripts in a single structured JSON call when selecting/analyzing routes.
3. **Strict Timeouts & Fallback Chain:**
   - Pre-trip analysis timeout: `5000 ms`
   - Real-time Wrong Turn Recovery timeout: `2500 ms`
   - Fallback order: Primary Provider (`AI_BASE_URL`) -> Optional Secondary (`AI_FALLBACK_BASE_URL`) -> Deterministic Indonesian Template Engine (`0 ms`, never fails).
4. **Provider-Agnostic OpenAI-Compatible Client:** Use native `fetch` against `${AI_BASE_URL}/chat/completions` so switching between Groq, NVIDIA NIM, OpenRouter, Gemini OpenAI-compat, Ollama, or `mock` requires zero code changes.
5. **Spatial & Route Caching + Cost Caps:**
   - Cache route analysis by SHA-256 hash of `(compressedSteps + vehicleMode + preference)` (TTL: 30 min).
   - Cache nearby landmark lookups by rounded lat/lng grid (`4` decimal places, ~11m precision, TTL: 24h).
   - **Hard Cost Guardrail:** Cap Google Places landmark lookups to at most **5 critical/high-risk turns per route** (prioritizing `FORK`, `RAMP`, flyovers, and complex junctions) to stay safely within free-tier quotas.

## Provider Presets (Reference)
| Provider | Base URL | Recommended Fast Model |
| :--- | :--- | :--- |
| Groq (Free, Fastest) | `https://api.groq.com/openai/v1` | `llama-3.1-8b-instant` / `llama-3.3-70b-versatile` |
| NVIDIA NIM (Free Credits) | `https://integrate.api.nvidia.com/v1` | `meta/llama-3.1-8b-instruct` / `qwen/qwen2.5-7b-instruct` |
| OpenRouter (`:free`) | `https://openrouter.ai/api/v1` | `meta-llama/llama-3.3-70b-instruct:free` |
| Gemini (Free Tier) | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-2.5-flash-lite` |
| Ollama (Local) | `http://localhost:11434/v1` | `qwen2.5:3b` / `llama3.2:3b` |

## Detailed Prompts & Fallback Templates
Read [prompt-templates.md](./references/prompt-templates.md) only when writing or editing prompt strings, JSON schemas, or fallback templates.

## Verification
- Confirm compressed prompt payload stays under `1,600` characters (~400 tokens) for a typical 15-step city route.
- Simulate HTTP 429 and artificial 3s timeout in unit tests and verify deterministic Indonesian fallback responds in `< 5 ms`.
