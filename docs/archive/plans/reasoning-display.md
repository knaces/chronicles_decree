# Reasoning display (provisional live reasoning lane)

**Status:** implemented (contract frozen; UI lane landed in `ui/nuxtui` Phase 2; server Phase 1 landed; Phase 3 docs regeneration/handoff closed via remediation-2 R2; archived).
**Owner:** server provider/reply pipeline + job event log ([streaming.md](../../../server/docs/streaming.md), [generation.md](../../../server/docs/generation.md), [chat-reply.md](../../../server/docs/chat-reply.md)); UI sync/store/renderer ([nuxtui functional-spec](../../../ui/nuxtui/docs/functional-spec.md), [nuxtui blueprint](../../../ui/nuxtui/docs/blueprint.md); `ui/default` unchanged).
**Backlog:** [backlog.md](../../plans/backlog.md) (Reasoning display; implemented from Wave B schedule).

## Purpose

Expose provider reasoning (`reasoning` stream deltas) while a reply is being generated so users can watch model thinking in the live tail, without ever storing, committing, or re-injecting reasoning. Reasoning is provisional UI state only: it is never a chat row, never enters history/exports/search, and never enters prompts or the prefix cache.

## Frozen contract

### Provider layer (already parses reasoning)

- `api.StreamEvent{Kind: "reasoning", Text}` is the existing normalized reasoning chunk event ([protocol.go](../../../server/internal/api/protocol.go)); OpenAI-compatible protocols already emit it for streamed and non-streamed responses from `reasoning_content`/`reasoning`/`thinking` ([openai.go](../../../server/internal/api/openai.go)). No provider wire change.
- `generation.PreDeltaCall` gains `OnReasoning func(text string)`: called per non-empty reasoning chunk during an attempt (chunk semantics, not cumulative). Reasoning is not gate-processed (no markup withholding, no retraction; raw model text).
- Pre-delta retry classification unchanged in spirit: a non-empty reasoning or text delta marks `gotDelta`; failures after reasoning starts are terminal (no retry) and partial visible raw text is returned as today; reasoning from a failed pre-delta attempt is discarded because none was emitted. Guided executor leaves `OnReasoning` nil.

### Job stream event + snapshot

- New event name `reasoning`, payload `{stage, sequence, text}` (`ReasoningPayload`, same JSON shape as `DeltaPayload`): one append-only provisional reasoning increment for the stage. `sequence` is per-stage monotonic for reasoning dedupe (independent of visible `delta` sequence), starting at 1.
- Emitted for every text stage that receives reasoning (primary, party member/group, universe), not just `main`; stage scoping matches `delta`/`snapshot`.
- Coalesced ~40 ms through the same pending/flush path as visible deltas; pending reasoning flushes before `commit`, any `stage` event, `job_done`/`cancelled`/`error`, cancel settlement, and explicit flush. Late reasoning after a terminal event is dropped (`j.state != stateRunning`).
- Rollup: stage carries `reasoning` + `reasoningSeq`; `reasoning` appends; `commit` for a stage clears its provisional text and reasoning; stage terminal (`done|remove|error`) clears both. Write events never route through the stream gate.
- `SnapshotPayload` gains `reasoning map[string]string` (`omitempty`, per stage) beside `provisional`; a gap/resume snapshot replaces job-local state including reasoning. Terminal snapshots contain no reasoning (cleared on stage terminal); minimal synthetic terminal logs contain none.
- Memory-only invariants: reasoning never enters `commit` rows, `chatlog`/SQLite tables, prompt assembly, prefix/prompt-cache keys, regex/action transforms, search, exports, or logs. Job event log stays in memory with the existing cap/retention; terminal replay emits only the snapshot (without reasoning) plus terminal event.
- UX defaults: `ui/nuxtui` renders reasoning as an always-precollapsed `UChatReasoning` disclosure in the live `TurnCard` (auto-open off, default-open off; a manual toggle expands while live; plain escaped text; cleared when the stage ends/commits and never shown on committed rows/history). `ui/default` is not modified for reasoning.

### UI sync + store (landed in `ui/nuxtui`)

- The UI lane below landed in the Nuxt UI sister rebuild ([nuxtui-rebuild.md](../../plans/nuxtui-rebuild.md) Phase 2) instead of `ui/default`; the server contract and Phase 1 remain unchanged. Mock/UI tests for reasoning live with that project's mock and chat tests. Keep this section as the frozen UI contract: `LiveStageDoc`/`LiveStageVM` reasoning field, `reasoning` event schema/union/reducer dedupe by `reasoningSeq`, snapshot `reasoning` map, stage terminal/commit clears, coalescing/flush before other events, `UChatReasoning` always precollapsed with theme override for no nested scroll, sidebar Starred/lore placement unchanged (reasoning lane only in live turn cards), never persisted.

## Phases

### Phase 1 [x] Server provider + job stream rollup/snapshot

- `server/internal/generation/stream_retry.go`: add `OnReasoning` to `PreDeltaCall`; in `case "reasoning"` accumulate per-attempt raw reasoning (for callback chunk semantics pass chunk or diff; pick chunk callback) and emit `OnReasoning(ev.Text)`; mark `gotDelta` only for non-empty reasoning/text; update comment.
- `server/internal/generation/provider_call.go`: wire `OnReasoning` in `streamStageMessages` to `r.j.emitReasoning(gate.stage, text)` (gate already holds the stage; nil gate is a safe no-op).
- `server/internal/generation/types.go`: add `ReasoningPayload{Stage, Sequence, Text}`; add `Reasoning map[string]string` to `SnapshotPayload`.
- `server/internal/generation/job.go`: stage rollup `reasoning` + `reasoningSeq`; `applyRollupLocked` `case "reasoning"`; clear reasoning in `commit` and terminal `stage` rollup; `emitReasoning` with ~40 ms per-stage coalescing and shared flush (`flushDeltasLocked` extended to flush both pending buckets in deterministic order; every existing flush point covers reasoning); `emit` (stage terminal/commit) already calls flush so ordering is preserved; `buildSnapshotLocked` fills `sp.Reasoning`.
- Tests: `stream_retry_test.go` (chunk callback; post-reasoning error is terminal/no retry; pre-reasoning retry discards nothing); `stream_test.go` (reasoning rollup + sequence, coalesced flush ordering before stage terminal/commit, snapshot includes reasoning, commit/stage terminal clear reasoning, terminal replay has none); reply pipeline streaming test with a fake provider SSE emitting reasoning before text (reasoning events precede deltas, never in commit rows; stop/cancel clears reasoning). Existing `api_test.go` reasoning alias tests already cover provider parse.
- Docs: update [streaming.md](../../../server/docs/streaming.md) (event table row + snapshot `reasoning` + invariants/resume/failure notes), [generation.md](../../../server/docs/generation.md) (event vocabulary/invariants), [chat-reply.md](../../../server/docs/chat-reply.md) (stream + settlement clear reasoning), [providers.md](../../../server/docs/providers.md) (streaming seam mentions normalized `reasoning` events + callback).

### Phase 2 [x] UI lane in `ui/nuxtui` (landed in nuxtui rebuild Phase 2)

- Landed inside [nuxtui-rebuild.md](../../plans/nuxtui-rebuild.md) Phase 2 (chat workspace core): `ui/nuxtui` live docs/stream reducer (`reasoning` event schema, per-stage sequence dedupe, snapshot `reasoning` map, clear on stage terminal/commit, coalescing), `TurnCard` renders `UChatReasoning` always precollapsed with no nested scroll; mock chat/module + mock smoke + UI tests added there (no `ui/default` edits); reasoning behavior is in [ui/nuxtui/docs/functional-spec.md](../../../ui/nuxtui/docs/functional-spec.md) and [design-system.md](../../../ui/nuxtui/docs/design-system.md); server docs update per Phase 1 only; `ui/default` docs unchanged.

### Phase 3 [x] Contract/docs regeneration + handoff

- Run root `scripts/docs.ps1` to regenerate `docs/generated/*` after Go struct changes; run `npm run contracts:gen` in `ui/nuxtui` if generated wire schemas change (stream events are hand-typed in the new project's sync layer; expect no wire change, verify `check:contract`). Mock/UI reasoning tests are owned by `ui/nuxtui` Phase 2, not this plan.
- Update `docs/plans/backlog.md` (Reasoning display -> implemented once server + UI lanes land), `docs/plans/PLAN.md`, archive this topic on completion, append changelog line.
- Verification: server `go vet ./...` + scoped `go test ./internal/generation ./internal/api ./internal/provider ./internal/httpapi`; root `scripts/verify.ps1`; when UI lane lands, `ui/nuxtui` `npm run verify`. No browser smoke required for server-only phase.

## Non-goals / invariants to preserve

- No persistence of reasoning (no rows, no SQLite columns/tables, no prompt/history/prefix/search/export). No provider options or request-shape changes. No reasoning display on committed/history rows or after stage terminal. No stream-gate filtering/retraction for reasoning. Unknown-event tolerance stays: clients that do not know `reasoning` ignore it; older UI never renders it. Multiple windows see the same live lane through the shared Dexie live doc; resync/gap snapshot restores it; process restart loses it (memory-only, like live text).

## Failure modes

- Provider returns no reasoning -> no events, no UI lane (existing behavior).
- Error after reasoning started -> terminal error event; stage error clears provisional text/reasoning in UI and rollup; no retry (existing post-delta rule).
- Cancel/Stop -> pending reasoning flushed or dropped through settlement; terminal clears stage; no partial reasoning persists.
- Snapshot gap/resume -> snapshot replaces all stages incl. reasoning map; replay sequence dedupe prevents duplicate reasoning text.
- Subscriber lag/event log cap -> snapshot baseline; reasoning beyond cap is reflected in rollup snapshot only until cleared.
