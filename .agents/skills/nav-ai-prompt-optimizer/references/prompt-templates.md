# Compact Prompts & Indonesian Fallback Templates

All prompts use terse Indonesian output tailored for spoken voice (no markdown, no URLs, max 18 words per spoken cue).

## 1. Route Compression Format (Input to LLM)
Transform each Google Route into a tiny object before stringifying:
```json
{
  "id": "r1",
  "min": 24,
  "km": 9.4,
  "turns": 12,
  "complex": 3,
  "roads": ["Jl. Sudirman", "Jl. Antasari", "Jl. Kemang"]
}
```

## 2. Route Understanding Prompt (`max_tokens: 300`, `temperature: 0.2`)
- **System:** `Kamu co-pilot navigasi Indonesia anti-nyasar. Balas HANYA JSON valid.`
- **User:** `Mode:{vehicle},Pref:{pref}. Rute:{compressedRoutesJson}. Kembalikan {"recommendedId":"...","routes":[{"id":"...","antiNyasarScore":0-100,"badge":"Paling Mudah|Tercepat|Hindari Gang","reason":"maks 18 kata bahasa santai jelas"}]}`

## 3. Pre-Trip Turn + Lane Enrichment (`max_tokens: 450`, `temperature: 0.2`)
Send ONLY critical steps (turns, forks, ramps, roundabouts — skip trivial `STRAIGHT` continuations):
```json
[{"i":2,"m":"FORK_LEFT","road":"Jl. TB Simatupang","lm":"SPBU Pertamina","nextM":"TURN_RIGHT","nextDist":140}]
```
- **Output Schema:**
```json
{"steps":[{"i":2,"lane":"LEFT|CENTER|RIGHT|KEEP_LEFT|KEEP_RIGHT","prep300":"maks 14 kata","near100":"maks 14 kata pakai patokan","now30":"maks 6 kata"}]}
```

## 4. Wrong Turn Recovery Prompt (`max_tokens: 120`, `temperature: 0.1`, timeout `2500ms`)
- **System:** `Co-pilot navigasi tenang. 1-2 kalimat pendek (<20 kata) bahasa Indonesia natural. Jangan suruh mundur/putar balik berbahaya. Balas JSON {"spoken":"...","banner":"..."}.`
- **User:** `User keluar rute ke {currentRoad}. Rute baru: {firstNewStep}, tambah {extraMin} menit.`

## 5. Deterministic Indonesian Fallback Templates (0 ms)
Use whenever AI provider fails, times out, or is in `mock` mode:
- **Anti-Nyasar Heuristic Score:**
  `score = clamp(100 - turns * 2.5 - complex * 8 - narrowRatio * 25, 10, 99)`
- **Prep (300m):** `"{dist} meter lagi, siap ambil jalur {laneId} menuju {road}."`
- **Near (100m, with landmark):** `"Sebentar lagi {maneuverId} di dekat {landmark}."`
- **Now (30m):** `"{maneuverId} sekarang."`
- **Wrong Turn:** `"Tenang, kamu keluar jalur. Tetap jalan aman, ikuti arahan baru: {firstNewStep}."`
