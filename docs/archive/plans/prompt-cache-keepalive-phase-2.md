# Phase 2 - scroll warm seam, provider override, generation auxiliary lane

Status: [x] complete. Landed: scroll warm/cold seam (`WarmSnapshot`, `TouchCacheWarm`, `MarkCacheCold`), provider per-call output-cap override, non-stream `OpenChatOnce`, and the generation auxiliary non-job lane (`RunAuxiliaryChat`).
Depends on: Phase 1 policy/config foundations (decision inputs and contract types exist).

## Decisions (planner, phase 2)

- **Per-call `max_tokens` override wins over stored options AND over `extra_params.max_tokens` for that field.** The wire merge order is `Frame -> Typed -> Params -> routing -> RawRequest` (`server/internal/api/protocol.go:435-471`), and `extra_params` lives in `Params`, so a typed-only override would be silently ignored for connections that set `extra_params.max_tokens`. A per-call cap that can be ignored is worse than useless; the probe depends on `max_tokens=1` actually reaching the wire. The override is applied last for that field; stored connection options are never mutated.
- **The auxiliary lane needs its own in-flight accounting at the single enforcement point.** `runningMetricsLocked` (`server/internal/generation/scheduler.go:29-44`) counts only `m.jobs`, so an auxiliary call would be invisible to `APISlots`, per-connection `ConnectionSlots`, and the adaptive pool limits. Add an auxiliary counter at that same point instead of bypassing admission.
- **Auxiliary calls never feed throttle learning.** `NoteThrottle`/`NoteSuccess` are wired only inside `streamStageMessages` (`generation/provider_call.go:101-102`); the auxiliary path must not call them, and must not alter adaptive pool state beyond its own occupancy.
- **The warm snapshot carries prepared blocks plus render rules**, and slice C renders messages with the existing `scroll.RenderMessages(blocks, rules)` (the same renderer `providerMessages` uses over `payload.Blocks` + `payload.Main`); the auxiliary lane needs no second renderer and no payload copy.
- **`scroll.Engine` has exactly one implementer** (`*ScrollEngine`, `server/internal/scroll/engine.go:90-97`); there are no mock implementers to update, so growing the interface touches only the engine.
- **`WarmSnapshot` predicts on a clone.** The reported prefix is computed through the `Preview` path (clone + `pullEntry`), so `PrefixHash` equals the hash the next pull emits for the same snapshot, and `PrefixMatched` compares it with the entry's stored prefix hash. Cold = missing, unbuilt, expired (TTL/death), or prefix mismatch; a dirty entry whose prefix still matches stays warmable because the next pull rebuilds to the same prefix.
- **The per-call output cap lives in `api.Request.Overrides`.** It merges after typed/params/routing/raw and is translated by the protocol (`MapTyped`), so it wins over a stored `extra_params` value and still reaches protocols that rename the field (Kobold `max_tokens` -> `max_length`). Stored options are never mutated.

## Purpose and exit

Give the future keeper safe, explicit seams: scroll can produce a read-only warm snapshot and apply result-aware lifecycle updates without touching response chains; provider accepts a per-call output cap override without mutating stored connection options; generation admits and performs a non-job provider call under the same concurrency limits with zero durable queue/job/row/event pollution. Exit: build/vet + targeted package tests green; invariants proven by tests.

## Scope

- `server/internal/scroll`: extend engine contract with warm snapshot + lifecycle touch/cold methods; keep `Preview` non-mutating and `RecordResponse` behavior unchanged.
- `server/internal/provider`: per-call `max_tokens`/typed request option override on `OpenChatRequest`.
- `server/internal/generation`: internal auxiliary chat call lane sharing scheduler admission metrics/pools/pins, no job/action/row/live-action/event.
- No keeper loop, no HTTP route, no UI work.

## Detailed design

### Scroll warm/cold seam

- Extend `scroll.Engine` (and mocks/tests implementers) with:
  - `WarmSnapshot(ctx, source, PullRequest) (WarmSnapshot, error)` read-only; never mutates entries, clocks, chains, or rebuild state.
    - Resolves same profile/surface/grouping/scope/entry key/cache config as the next Pull for the chat scene entry (`main` scope default; profile-aware).
    - Returns entry state: `exists`, `built`, `dirty`, `prefixMatched` (current snapshot prefix hash equals stored entry prefix hash), `cold` (missing/unbuilt/dirty/expired TTL or death/activity gap), `lastCacheActivityAt`, `expired`; refuses (returns cold/unusable state or typed reason, no panic) when unstable/missing/expired.
    - Returns `BaseBlocks` (static-section blocks within the profile prefix boundary, prepared/rendered text after macros/regex) and `PrefixBlocks` (exact full prefix boundary: `prefixBlocks()` static + scroll history + lore appends; short/image profiles use their existing leading-prefix boundary logic; reuses scroll-owned profile functions, no duplicated filtering), plus render rules/render-ready blocks needed by the existing single block-to-message renderer, `BaseTokens`, `PrefixTokens`, `PrefixHash`, `PromptCacheKey` identical to what next Pull emits when stable, and `ProfileKind`/`Surface`/`ScopeID`.
    - Never includes transient lore, action writer, volatile turns, extension state, post instructions, or main blocks.
  - `TouchCacheWarm(key EntryKey, expectedPrefixHash string, now int64) bool` -- if entry exists, not dead (`deathAt == 0 || now <= deathAt`), and current `prefixHash == expectedPrefixHash`: update `cacheActivity = now`, `deathAt = now + deathSecs*1000` (same lifecycle semantics as pull activity); return true; otherwise no-op/false. Must not change `lastActivity`, `built`, `dirty`, blocks, prefix hash, or `response` chain.
  - `MarkCacheCold(key EntryKey, expectedPrefixHash string, now int64) bool` -- if entry exists and hash matches (or entry is mid-build/expired per policy? define: match required to avoid acting on a changed prefix): clear `response` chain (`ResponseChain{}`), mark `dirty=true`/`built=false` as the normal invalidation/rebuild trigger so the next Pull performs a full rebuild/re-allocation/re-trim with existing buckets and stored compressed/summary; do not reject on TTL/death expiry (next Pull confirms expiry); returns whether it marked; never touches provider/provider hints/response recording, never calls `RecordResponse`.
- Keep `Preview` strictly non-mutating (existing clone semantics); keep `RecordResponse` signature/behavior (keeper path never calls it); add tests asserting warm/cold path never mutates response ids except cold chain clear, never changes prefix hash from a warm call.
- `MarkCacheCold` is the only compact action mechanism; next Pull rebuild already exists and activity-gap >300s triggers rebuild too; explicit cold mark covers cases where that gap check would not fire. Scroll's normal rebuild clears response chains, re-allocates buckets, trims, and uses stored compressed/summary via existing code; no compressor/lease/row changes in this phase or later.
- Tests across scene, party-piggyback, party-short, universe-party/universe-short, image-textgen profiles: base vs prefix boundary correctness and token counts; prefix hash equals next Pull hash; warm snapshot leaves entries/clocks/chains untouched; Preview untouched; Touch only on matching non-dead entry and only clocks; MarkCold expected-hash match, clears chain id, next Pull rebuilds/re-trims; expired/dead/dirty/missing cases; cross-profile key isolation; no mutation of `lastActivity`.

### Provider per-call output override

- Extend `OpenChatRequest` with a strict typed per-call option override (e.g., `MaxTokens *int` or `ChatOptionOverrides{MaxTokens *int}`); apply after stored connection options and before merge precedence rules for that field; unset preserves stored option/folded `max_tokens`/`max_completion_tokens`; positive validation; invalid values return typed validation error. Do not mutate stored connection options/config or secrets.
- Hints remain typed request fields (`PromptCacheKey`, `PreviousResponseID`); probe callers pass empty `PreviousResponseID`. Provider remains prompt-agnostic and never retries; support non-stream call (`Stream:false`) with the same error/timeout/sanitized-diagnostics contract; normalize and return `Usage` (`PromptTokens`, `CompletionTokens`, `TotalTokens`, `CacheReadTokens`, `CacheCreationTokens`) on the stream/result. No new provider protocol.
- Tests in `provider` + `api` stack: request body carries overridden `max_tokens` while stored options untouched; unset reverts to stored; multiple override validation; non-stream response usage/response-id capture; no retry on error.

### Generation auxiliary non-job call lane

- Entry point (`server/internal/generation/auxiliary.go`): `RunAuxiliaryChat(ctx, req AuxChatRequest) (AuxChatResult, error)`; request `AuxChatRequest{ChatID, Messages, PromptCacheKey, MaxTokens *int}`; result `AuxChatResult{Usage api.Usage, ResponseID string}`. The connection and its admission hint are resolved together through `ConnectionResolver` CallScene, so the hint always matches the connection that is called.
- Provider call: `m.providers.OpenChatOnce(ctx, provider.OpenChatRequest{ConnectionID, Messages, Stream:false, PromptCacheKey, Overrides: {MaxTokens}})` - the Phase 2 provider seam (no retry, no throttle learning, no scroll response recording).
- Messages: `scroll.RenderMessages(warm.PrefixBlocks, warm.Rules)` - the existing single block-to-message renderer.
- Admission (single enforcement point, `generation/scheduler.go`): reuse the limits of `tryStartCandidate` (APISlots, per-connection slots/`MaxConcurrency`, adaptive pool capacity) but never queue - when any limit has no headroom, DROP the call with a typed `busy` error. `runningMetricsLocked` counts only `m.jobs`, so the auxiliary occupancy (`auxCount`, `auxConnCounts`) is added to the same metrics, which makes API slots, connection buckets, and pool capacity see auxiliary calls while they are in flight. Never create a job/action/row/live-action/event; never register a chat live action (`chat.BeginLiveAction` untouched). Never call `NoteThrottle`/`NoteSuccess` and never mutate adaptive cooldown state (occupancy only, released without the success decay).
- Space pin: hold `Options.JobHold` for the call duration; refuse when the space is closing (`ok == false`).
- Cancellation: ctx cancellation; the auxiliary call must be tracked by the manager waitgroup so `Close` cancels and waits for it.
- Tests (mirror the job-less cancel patterns in `generation/core_test.go`): no durable action/job/row/event/live-action (`GetAction` -> not_found, `ListActiveActions` empty, `ActiveJobsForOwner` == 0); dropped when API/connection slots are full; runs under available headroom while respecting the connection limit; no retry on a pre-delta error; usage and response id returned without recording into scroll; the space pin is held for the call duration and refused while closing.
- Shares the single enforcement point in `generation`: `runningMetrics`, `APISlots`, per-connection `ConnectionSlots`/`MaxConcurrency`, adaptive pool limits/throttle state, and `JobHold` space pinning. Low priority: proceed only when headroom exists; skip/drop (not queue) when API/connection slots occupied, live target lock conflicts, or space closing; never starves/queues behind real actions. Concurrency counts while in flight.
- No durable `owner_action`/`chat_action`, no `job`, no `JobView`/events/SSE, no chat live action registration, no chat row commits; not visible in queue/outbox/REST snapshots. Must not alter adaptive throttle learning (`NoteThrottle`/`NoteSuccess`) from auxiliary calls; single attempt, no `StreamWithPreDeltaRetry`/retries; cancellation via ctx/manager close; tracked in manager waitgroup so Close cancels/waits.
- Uses the existing single block-to-message preparation helper (`providerMessages` equivalent) on the scroll `WarmSnapshot` blocks/rules; calls `provider.OpenChat` non-stream with override `max_tokens=1`, resolved connection, `PromptCacheKey` from warm snapshot, empty `PreviousResponseID`; discards output/response id; returns normalized `Usage` and sanitized error classification for keeper cooldown decisions. Response id is never passed to `scroll.RecordResponse`.
- Hold space pin (`JobHold`/equivalent) for the duration so idle sweep cannot close mid-call; refuses when manager closed; callers pass cancellation context.
- Tests: auxiliary call honors API slot/connection bucket/adaptive limit contention and drops when full; can run concurrently under available headroom without violating connection limit; creates no actions/jobs/events/rows/live actions (assert manager/DB state); uses message helper output (no duplicate renderer); no retry on pre-delta error; close cancels/waits; response id/usage returned without recording.

## Files and anchors

- `server/internal/scroll/engine.go`, `types.go` (Engine interface + snapshot types), `cache.go`/`profile.go` helpers (+ tests `engine_test.go` etc.).
- `server/internal/provider/chat.go`, `types.go`/`options.go` where per-call options merge, tests; `api` non-stream framing tests if needed.
- `server/internal/generation/scheduler.go`, `manager.go`, `pool.go`, `provider_call.go`, `prompt.go`/message helper, tests; space wiring for `JobHold`/closing checks as needed.
- Docs: update `server/docs/prompting-cache.md`, `prompting-scroll.md`, `providers.md`, `generation.md` for the new seams/invariants (full cache-keepalive design page lands Phase 3).

## Verification

- `go build ./...`, `go vet ./...`, `go test ./internal/scroll ./internal/provider ./internal/generation` (targeted + race if practical).
