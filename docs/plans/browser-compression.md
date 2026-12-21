# Browser compression engines

Status: active. C1 (engine registry + arbitration + config) is the scheduled slice; C2 (browser runtime) and C3 (browser wiring + status/config surface) stay deferred. No manual per-turn compression control is planned: compression is contextual (edits clear compressed state).

## Purpose

Compression is an OPTIONAL field on the chat row (`compressed_text`, `compressed_at`, `compressed_model`, `summary`; columns `server/internal/chat/rows.go:64-65`). The prompt builder reads it when present and falls back to raw row text when it is absent or stale (`scroll.Block.Compressed` flags usage; `server/internal/scroll/types.go:110-122`). Compression therefore never gates correctness, latency, or prompt assembly. Optimize for opportunistic, low-priority work instead of urgency.

Settled decisions:

- **Engines are a priority ORDER, not one sacred writer.** Browser engine first, server engine (companion sidecar LLMLingua-2, else heuristic) as fallback. Every engine has an enable switch; all-off means no compression at all.
- **Only older turns are eligible.** Compression never runs on the reply path and never blocks a reply. Existing scan policy (`keep_turns`/`min_chars`/`max_per_scan`, `server/internal/compressor/scan.go:21-28`) defines eligibility.
- **Lease + CAS remains the write mechanism, but ownership becomes multi-owner.** The lease owner carries an engine-scoped id (`browser:<session>`, `server`); arbitration prefers the higher-priority engine, and preemption happens only for EXPIRED leases (never steals in-flight work). `compress.Acquire`/`WriteCompressed` (`server/internal/compress/lease.go:29`, `repo.go:18`) stay the single write path.
- **No manual per-turn compression control.** Compression is contextual: editing a turn clears its compressed state and revokes its lease in the same row transaction (`server/internal/chat/rows.go:335-360`, `compress_store.go:82-107`), and the server scan policy recompresses eligible older turns. A force-regenerate control adds nothing - the edit already invalidates the stored compression, and the edit itself breaks the prompt cache at that point.
- **Browser compression is planned, implemented later.** Its runtime (ONNX LLMLingua-2, WebGPU/WASM, model download/cache, quantization, chunking, forced tokens, health) is the largest unknown and is not on the critical path for anything else.

## Ownership

| Concern | Owner | Anchor |
|---|---|---|
| Compressed row fields, lease, CAS write | `server/internal/compress` | `repo.go:18`, `lease.go:29` (`Release :80`, `RevokeLeaseTx :94`) |
| Engine order, per-engine enable, arbitration | `server/internal/compressor` | `config.go:52-70` (`SelectProvider`), `scan.go:21-28` |
| Server engine execution (fallback) | `server/internal/compressor` + `companion/` | `runner.go:11` (30s tick), `llmlingua.go:70-81` (request/response) |
| Scan trigger and wake | `server/internal/space/compress_worker.go` | `TopicChanged` wake `:329-351`, `EnqueueCompression :75-80`; owner const `:20` |
| Sidecar readiness | `server/internal/companion` | `supervisor.go:281` (`Healthy`), `/health` + 503 gate in `companion/compressor_server.py:312-343` |
| Browser engine execution | `ui/nuxtui` browser worker | new; no browser runtime exists today |
| Row exposure to clients | `server/internal/httpapi` | `chat_dto.go:24-40` (no compression fields; `chat_test.go:466` asserts no leak), `/chats/{id}/context` (`prompt_routes.go:31-32`) |
| Turn-info compression state | `ui/nuxtui` | `TurnInfoPanel.vue` (contextual note), `turn-info-helpers.ts:241-258` (derived from `block.compressed`) |

## Contracts (planned)

### Engine registry + arbitration (server, slice C1)

- `compression.engines`: ordered list of engine ids with per-engine `enabled` and engine-specific settings; profile-level (today's knobs live under `compression.server.*` app keys and `compression.use_server|server_profile|server_rate|keep_turns|min_chars` profile keys, `server/internal/compressor/config.go:116-325`).
- Arbitration on a scan tick: eligible turns are offered to engines in priority order; an engine claims a turn only if it holds a lease and the lease is free or expired; the server engine is the terminal fallback.
- Priority arbitration NEVER preempts a live (unexpired) lease held by another engine. Expiry semantics stay `compress.Lease` (`ExpiresAt`), with the existing `2 x provider timeout` clamp (`compress_worker.go:21-23`) per engine.
- Config surface: server-side only for C1; browser-side engine config is added in C3. Any browser key stored before C3 fails read validation (pre-1.0 fail loud), matching `server/docs/configuration.md:56`.

### Compression state exposure (unchanged)

- Per-turn compression state stays derived from prompt block flags (`blocks[].compressed`), as the `chat.turn-info` surface already does. The row DTO keeps `summary`/`compressed_*` unexposed (`httpapi/chat_dto.go:24-40`, asserted by `chat_test.go:466`); no new fields are needed for C1.
- Engine attribution (which engine produced a turn's compression) is optional and only required for the C3 status/debug surface.

### Browser engine (slices C2, C3)

- Browser worker runs LLMLingua-2 in ONNX Runtime Web (WebGPU preferred, WASM fallback) with the same knobs the server sidecar exposes (`rate`, `quantize {auto,int8,fp16}`, `force_tokens`, `drop_consecutive`; `companion/compressor_server.py:58-77`, `:364-386`) and the same chunking/overlap semantics as the server compressor.
- Model lifecycle: download, cache, integrity check, quantization choice, health reporting; the browser reports readiness so the server can demote itself to "browser unavailable" and still compress via its own engine.
- Server mediation: the browser leases eligible turns and posts compressed text through a server route that reuses `compress.Acquire` + `compress.WriteCompressed` CAS (no browser-side direct SQLite writes; the browser has no server DB access).
- Status surface: extend the existing compression status (`syscontrol.CompressionStatus{Provider,Enabled,Ready}`, `server/internal/syscontrol/syscontrol.go:16-19`, admin route `httpapi/admin_ops_routes.go:20`) with per-engine state (enabled, ready, engine id) instead of a new parallel status concept.
- Mock parity: `ui/nuxtui/scripts/mock-api.mjs` (`compressionStatusDto :949`), `mock-contract.mjs` (compression config keys `:1210`), `mock-smoke.mjs` (`:4478-4495`, `:7045-7066`, `:7748-7836`).

## Phases (planned, unscheduled)

- [ ] **C1 - engine registry and arbitration.** Engine order, per-engine enable switches, lease arbitration between engines, config surface. Exit: server build/vet/tests green; arbitration respects live-lease ownership; disabling one engine leaves the other working; no new action/job kind and no new route.
- [ ] **C2 - browser compression runtime.** ONNX LLMLingua-2 worker in `ui/nuxtui` (WebGPU/WASM), model download/cache/integrity, quantization, chunking/forced tokens, health + readiness reporting. Exit: worker compresses a text chunk in-browser with quality parity against the sidecar on a fixture set; model cache survives reload; offline failure degrades to "browser engine unavailable".
- [ ] **C3 - browser engine wiring + priority arbitration.** Browser lease/write routes through the server CAS path, engine priority resolution with server fallback, per-engine status surface, config knobs, mock parity, docs reconciliation. Exit: browser-compressed text lands through the CAS path; server engine covers turns the browser does not claim; both can be disabled independently.

## Risks / open questions

- Priority arbitration between two live engines needs a deterministic tie-break (engine order + lease expiry) and a way to observe which engine owns a turn; the current lease table has no engine column.
- Browser engine quality parity with the Python sidecar is unproven; differing quantization or forced-token handling changes prompt content.
- Model download size/bandwidth and cache eviction policy for the browser are unspecified.
- The existing scan policy assumes a single writer; multi-engine claiming may need per-engine scan budgets to avoid duplicated work.
- Edit semantics stay authoritative: a turn edit clears compressed state and revokes the lease in the row transaction, so an edited turn re-enters compression through the normal scan policy. Any engine arbitration must not resurrect compression for text that changed.
- Compression write contention with the reply path: a turn being compressed while it is regenerated must not resurrect stale compressed text (CAS on `text` covers this; confirm the reply/regenerate path re-checks).

## Out of scope

- Compressing live/streaming text; compressing before a turn is "old" enough.
- Making the browser a second SQLite writer.
- Replacing the server engine entirely with the browser engine.
- Cost/capacity accounting for browser compute.

## Next entry

Slice C1 when scheduled. Read `server/internal/compress/repo.go`, `lease.go`, `server/internal/compressor/config.go`, `server/internal/space/compress_worker.go`, and `server/docs/companion.md` (engine selection and scan policy). C1 needs no generation action/job kind and no new route: the engine registry lives in the compressor config layer, and the server engine keeps its current runner.
