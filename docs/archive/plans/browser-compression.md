# Browser compression engines

Status: active. C1 (engine registry + arbitration + config) landed; C2 (browser runtime) and C3 (browser wiring + status/config surface) stay deferred. No manual per-turn compression control is planned: compression is contextual (edits clear compressed state).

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
| Engine order, per-engine enable, arbitration | `server/internal/compressor` | `config.go` (`reqEngines`, server-engine enable gate), `engines.go` (`EnginesFor`) |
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

- [x] **C1 - engine registry and arbitration.** Engine order, per-engine enable switches, lease arbitration between engines, config surface. Exit: server build/vet/tests green; arbitration respects live-lease ownership; disabling one engine leaves the other working; no new action/job kind and no new route. Verified: build/vet/full `go test ./...` green; expired-lease re-acquire covered by `TestAcquireExpired` (compress), live-foreign-lease skip covered by `TestCompressionAdapterSkipsLeasedAndConflictingCandidates` (space).

  Established decisions and deviations (C1):
  - Registry shape: profile key `compression.engines` is a strictly-required ordered array of `{id: server|browser, enabled}`; duplicates/unknown ids/extra keys rejected. Empty array, all-off, or server-off means no compression at C1 (the browser engine has no executor until C3), so `cfg.Enabled` is additionally gated on the server entry; the browser-only case flips in C3 when browser readiness exists.
  - Server-engine settings stay at app `compression.server.*` (no migration under `engines`); browser settings keys still fail strict read validation until C3, matching `server/docs/configuration.md`.
  - Arbitration: `compressor.EnginesFor(cfg, provider)` resolves the engine set once per scan tick; the space worker offers each candidate to engines in order, first claim wins, `apperr.Conflict` skips the whole candidate (live leases never preempted), provider error releases the lease without cross-engine fallthrough (provider-level heuristic fallback already lives in `failoverProvider`).
  - Lease owner id is `server` (was `compressor`); stale pre-rename leases expire within the existing 5m TTL clamp; no lease schema change (no engine column needed — owner strings carry attribution).
  - Seeds: `Manager.openLocked` runs `seeds.ApplyMissing` before `startCompressionWorker`, so existing profiles gain the `engines` leaf before the runner's first tick.
  - C3 seam: `Engine{ID:"browser", Owner:"browser", Provider:nil}` is the claim slot C3 replaces with the browser claim path and session-scoped owner `browser:<session>`.
  - Docs regeneration (`scripts/docs.ps1`) writes repo-root `docs/generated/`, not `server/docs/generated/`.
- [x] **C2 - browser compression runtime.** ONNX LLMLingua-2 worker in `ui/nuxtui` (WebGPU/WASM), model download/cache/integrity, quantization, chunking/forced tokens, health + readiness reporting. Spec: [browser-compression-c2.md](browser-compression-c2.md). Verified: recorded in-browser parity gate (`smoke:compression`, not in verify) — base tier 12/12 similarity + 11/12 chars-rate (sole residual `short-turn@0.5` delta 0.033, int8 threshold boundary on a short input), large tier canary + representative fixtures pass; canary integrity is fail-closed and caught a real WebGPU q8 divergence; offline/blocked host degrades to `unavailable`; scoped unit suites + full `npm run verify` green. Ships inert (no spawn, no UI surface); C3 wires.

  Established decisions and deviations (C2; details in the phase spec):
  - EP policy supersedes "WebGPU preferred": tier choice (adapter probe) is separate from EP choice; q8 ALWAYS executes on WASM (publisher precision table; measured wrong logits under ORT-WebGPU 1.22.0-dev); WebGPU reserved for fp16 pending an ORT >= 1.30 webgpu build; canary is the permanent integrity backstop.
  - Algorithm fidelity pinned against the venv Python source: cl100k (`oai_tokenizer`) weighted percentile (js-tiktoken exact-pinned), NumPy lerp percentile, fast-tokenizer Rust Metaspace (XLM) / WordPiece cleanup (BERT) recombination; empty sidecar output for `japanese-narrative@large` kept as ground truth.
  - Deps: `@huggingface/transformers` 3.8.1 + `js-tiktoken`, exact pins; ORT wasm self-hosted (no CDN); transformers.js Cache API owns model bytes (never Dexie); HF revisions pinned in `manifest.ts`.
  - Residuals: reload cache-survival FAIL is environment-classified (headless `Cache.put` failure; needs one real-browser confirmation; consider OPFS in C3); base `short-turn@0.5` delta 0.033 accepted as a quantization edge.
- [x] **C3 - browser engine wiring + priority arbitration.** Browser lease/write routes through the server CAS path, engine priority resolution with server fallback, per-engine status surface, config knobs, mock parity, docs reconciliation. Spec: [browser-compression-c3.md](browser-compression-c3.md). Verified: server build/vet/full `go test ./...` green (claim->write->release HTTP path, conflict-skip, readiness TTL, defer-to-browser, disabled-both-independently covered; wrong-token write is a 200 `written:false` CAS no-op, not 409); UI full `npm run verify` green (2537 tests, 179-route contract parity, mock smoke incl. engines round-trip + live browser-rate PATCH + claim/write/release). Exit criteria met: browser-compressed text lands through the CAS path; server engine covers unclaimed turns; both engines disable independently.

  Settled decisions (C3, user-approved):
  - Claim protocol: claim route + poll-as-readiness (`POST /compression/claim|write|release`, client-minted session id, owner `browser:<session_id>`); readiness = claimed within ~2m; server tick defers to ready browsers, never preempts live leases; lease expiry (<=5m clamp) is the tab-death fallback.
  - Browser settings: app `compression.browser.{rate,quantize,model,force_tokens,drop_consecutive}` (strict schema, seeds, live effect); per-engine enable stays on profile `compression.engines[]`; `cfg.Enabled` gate flips to any-engine.
  - C2 cache residual: keep transformers.js Cache API; one manual real-browser reload confirmation (user action); OPFS deferred unless it fails.
  - `/compress` slash command (`commands/registry.go:100-102`) contradicts "no manual per-turn control" but stays out of C3 scope; flagged for a separate decision.

## Risks / open questions

- Priority arbitration between two live engines needs a deterministic tie-break (engine order + lease expiry) and a way to observe which engine owns a turn; the current lease table has no engine column. C3 resolves the tie-break deterministically (registry order + atomic Acquire; readiness TTL yields unclaimed candidates to the browser) and keeps attribution on the owner string.
- Browser engine quality parity with the Python sidecar is unproven; differing quantization or forced-token handling changes prompt content.
- Model download size/bandwidth and cache eviction policy for the browser are unspecified; reload cache-survival is unconfirmed outside headless (manual check pending, see C3 spec).
- The existing scan policy assumes a single writer; multi-engine claiming may need per-engine scan budgets to avoid duplicated work. C3 caps claims per poll (`min(MaxPerScan, 8)`).
- Edit semantics stay authoritative: a turn edit clears compressed state and revokes the lease in the row transaction, so an edited turn re-enters compression through the normal scan policy. Any engine arbitration must not resurrect compression for text that changed.
- Compression write contention with the reply path: a turn being compressed while it is regenerated must not resurrect stale compressed text (CAS on `text` covers this; confirm the reply/regenerate path re-checks).
- Drift notes: scan policy lives at `server/internal/compress/scan.go:24-28` (no `compressor/scan.go`); mock anchors are `mock-api.mjs:956`, `mock-smoke.mjs:7095-7119` and `:7799-7894` (older anchors in early notes were stale); the live `/compress` slash command (`commands/registry.go:100-102`) contradicts "no manual per-turn compression control" and awaits a separate remove-or-keep decision.

## Out of scope

- Compressing live/streaming text; compressing before a turn is "old" enough.
- Making the browser a second SQLite writer.
- Replacing the server engine entirely with the browser engine.
- Cost/capacity accounting for browser compute.

## Next entry

Slice C3 complete (browser engine wiring + priority arbitration landed and verified; details in [browser-compression-c3.md](browser-compression-c3.md)). Residuals (manual real-browser cache-survival confirmation, OPFS contingency, fp16/WebGPU ORT >= 1.30 seam, model cache eviction policy, `/compress` command remove-or-keep) live in [backlog.md](backlog.md). This plan family archives on completion.
