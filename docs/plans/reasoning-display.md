# Reasoning display (provisional live reasoning lane)

**Status:** planned (contract frozen; implementation not started).
**Owner:** server provider/reply pipeline + job event log ([streaming.md](../../server/docs/streaming.md), [generation.md](../../server/docs/generation.md), [chat-reply.md](../../server/docs/chat-reply.md)); UI sync/store/renderer ([blueprint.md](../../ui/default/docs/blueprint.md), [functional-spec.md](../../ui/default/docs/functional-spec.md)).
**Backlog:** [backlog.md](backlog.md) (Reasoning display; scheduled from Wave B).

## Purpose

Expose provider reasoning (`reasoning` stream deltas) while a reply is being generated so users can watch model thinking in the live tail, without ever storing, committing, or re-injecting reasoning. Reasoning is provisional UI state only: it is never a chat row, never enters history/exports/search, and never enters prompts or the prefix cache.

## Frozen contract

### Provider layer (already parses reasoning)

- `api.StreamEvent{Kind: "reasoning", Text}` is the existing normalized reasoning chunk event ([protocol.go](../../server/internal/api/protocol.go)); OpenAI-compatible protocols already emit it for streamed and non-streamed responses from `reasoning_content`/`reasoning`/`thinking` ([openai.go](../../server/internal/api/openai.go)). No provider wire change.
- `generation.PreDeltaCall` gains `OnReasoning func(text string)`: called per non-empty reasoning chunk during an attempt (chunk semantics, not cumulative). Reasoning is not gate-processed (no markup withholding, no retraction; raw model text).
- Pre-delta retry classification unchanged in spirit: a non-empty reasoning or text delta marks `gotDelta`; failures after reasoning starts are terminal (no retry) and partial visible raw text is returned as today; reasoning from a failed pre-delta attempt is discarded because none was emitted. Guided executor leaves `OnReasoning` nil.

### Job stream event + snapshot

- New event name `reasoning`, payload `{stage, sequence, text}` (`ReasoningPayload`, same JSON shape as `DeltaPayload`): one append-only provisional reasoning increment for the stage. `sequence` is per-stage monotonic for reasoning dedupe (independent of visible `delta` sequence), starting at 1.
- Emitted for every text stage that receives reasoning (primary, party member/group, universe), not just `main`; stage scoping matches `delta`/`snapshot`.
- Coalesced ~40 ms through the same pending/flush path as visible deltas; pending reasoning flushes before `commit`, any `stage` event, `job_done`/`cancelled`/`error`, cancel settlement, and explicit flush. Late reasoning after a terminal event is dropped (`j.state != stateRunning`).
- Rollup: stage carries `reasoning` + `reasoningSeq`; `reasoning` appends; `commit` for a stage clears its provisional text and reasoning; stage terminal (`done|remove|error`) clears both. Write events never route through the stream gate.
- `SnapshotPayload` gains `reasoning map[string]string` (`omitempty`, per stage) beside `provisional`; a gap/resume snapshot replaces job-local state including reasoning. Terminal snapshots contain no reasoning (cleared on stage terminal); minimal synthetic terminal logs contain none.
- Memory-only invariants: reasoning never enters `commit` rows, `chatlog`/SQLite tables, prompt assembly, prefix/prompt-cache keys, regex/action transforms, search, exports, or logs. Job event log stays in memory with the existing cap/retention; terminal replay emits only the snapshot (without reasoning) plus terminal event.
- UX defaults: `LiveStageRow` shows a collapsible reasoning lane above the stage text whenever the live stage has reasoning. It is auto-expanded while reasoning streams with no visible text yet, auto-collapses once visible text starts, and a manual toggle overrides auto behavior for that stage. Plain escaped text (no markdown/v-html), muted/pre-wrap, bounded height. Lane disappears when reasoning clears (stage terminal/commit); committed rows never show it.

### UI sync + store

- `src/sync/db.ts`: `LiveStageDoc` gains `reasoning?: string` (default `''`) and `reasoningSeq?: number`.
- `src/sync/streams.ts`: `ReasoningPayload` + `ReasoningEventSchema` (loose object), union member `{event:'reasoning'} & DeltaPayload`, `STREAM_EVENT_NAMES` entry, `parseStreamFrame` case, `applyStreamEvent` case mirroring `delta` (unknown stage -> `StreamProtocolError`; terminal stage drops; sequence dedupe via `reasoningSeq`; append `stage.reasoning`), `snapshot` maps `event.reasoning?.[stage]` onto stage docs, stage terminal clears `text` and `reasoning`, terminal events drop stages; `liveStateToDoc`/`liveDocToState` carry reasoning; `StreamSession` coalesces `reasoning` like `delta` (dirty + 40 ms timer) and flushes before every other event; state derived purely from live docs so all windows/tabs share it.
- `src/stores/chat-core.ts`: `LiveStageVM` gains `reasoning: string`; `stageToVM` copies `stage.reasoning ?? ''`.
- `src/components/chat/LiveStageRow.vue`: render reasoning disclosure via vendor OpenVue disclosure (Accordion/Panel, compose props/slots; no hand-rolled widget) with an accessible toggle (`aria-expanded`, label), text in `{{ }}` pre-wrap, streaming indicator while active, never markdown-rendered.

## Phases

### Phase 1 [ ] Server provider + job stream rollup/snapshot

- `server/internal/generation/stream_retry.go`: add `OnReasoning` to `PreDeltaCall`; in `case "reasoning"` accumulate per-attempt raw reasoning (for callback chunk semantics pass chunk or diff; pick chunk callback) and emit `OnReasoning(ev.Text)`; mark `gotDelta` only for non-empty reasoning/text; update comment.
- `server/internal/generation/provider_call.go`: wire `OnReasoning` in `streamStageMessages` to `r.j.emitReasoning(gate.stage, text)` (gate already holds the stage; nil gate is a safe no-op).
- `server/internal/generation/types.go`: add `ReasoningPayload{Stage, Sequence, Text}`; add `Reasoning map[string]string` to `SnapshotPayload`.
- `server/internal/generation/job.go`: stage rollup `reasoning` + `reasoningSeq`; `applyRollupLocked` `case "reasoning"`; clear reasoning in `commit` and terminal `stage` rollup; `emitReasoning` with ~40 ms per-stage coalescing and shared flush (`flushDeltasLocked` extended to flush both pending buckets in deterministic order; every existing flush point covers reasoning); `emit` (stage terminal/commit) already calls flush so ordering is preserved; `buildSnapshotLocked` fills `sp.Reasoning`.
- Tests: `stream_retry_test.go` (chunk callback; post-reasoning error is terminal/no retry; pre-reasoning retry discards nothing); `stream_test.go` (reasoning rollup + sequence, coalesced flush ordering before stage terminal/commit, snapshot includes reasoning, commit/stage terminal clear reasoning, terminal replay has none); reply pipeline streaming test with a fake provider SSE emitting reasoning before text (reasoning events precede deltas, never in commit rows; stop/cancel clears reasoning). Existing `api_test.go` reasoning alias tests already cover provider parse.
- Docs: update [streaming.md](../../server/docs/streaming.md) (event table row + snapshot `reasoning` + invariants/resume/failure notes), [generation.md](../../server/docs/generation.md) (event vocabulary/invariants), [chat-reply.md](../../server/docs/chat-reply.md) (stream + settlement clear reasoning), [providers.md](../../server/docs/providers.md) (streaming seam mentions normalized `reasoning` events + callback).

### Phase 2 [ ] UI sync/store/renderer + mock contracts

- `ui/default/src/sync/db.ts`, `src/sync/streams.ts` per contract above.
- `ui/default/src/stores/chat-core.ts`: `LiveStageVM.reasoning`; `ui/default/src/components/chat/LiveStageRow.vue`: reasoning disclosure per UX defaults (vendor-first; check OpenVue docs before choosing Accordion vs Panel props).
- Tests: `src/sync/__tests__/streams.test.ts` (parse/reject unknown-stage reasoning, sequence dedupe, snapshot reasoning map, terminal/commit clearing, coalesce+flush before retract/stage/commit/terms); `src/stores/__tests__/chat-core.test.ts` (VM reasoning); `src/components/chat/__tests__/a11y-stream-message.test.ts` (reasoning lane renders/expands/collapses, absent on committed/done, label/aria state).
- Mock: `ui/default/scripts/mock-chat.mjs` emits reasoning chunks before visible deltas in `deliver()` and handles `reasoning` in the job rollup/snapshot builder; `ui/default/scripts/mock-smoke.mjs` updates expected send frame ordering and adds reasoning event/snapshot assertions.
- Docs: update [functional-spec.md](../../ui/default/docs/functional-spec.md) live tail line (replace "no reasoning channel" with provisional collapsible reasoning lane, never rows/history/prompt, cleared on commit/stage terminal) and [blueprint.md](../../ui/default/docs/blueprint.md) stream events + live doc fields.

### Phase 3 [ ] Contract/docs regeneration + handoff

- Run root `scripts/docs.ps1` to regenerate `docs/generated/*` (API contract/requests) after Go struct changes; run `npm run contracts:gen` only if generated wire schemas change (stream events are hand-typed in `streams.ts`; expect no wire change, verify `check:contract`).
- Update `docs/plans/backlog.md` (Reasoning display -> implemented/archived), `docs/plans/PLAN.md`, archive this topic on completion, append changelog line.
- Verification: server `go vet ./...` + scoped `go test ./internal/generation ./internal/api ./internal/provider ./internal/httpapi`; root `scripts/verify.ps1` (or project verify); UI `npm run verify` from `ui/default` (typecheck, Vitest, boundary/allowlist/vendor/deps/contract checks, mock smoke). No browser smoke required (mock smoke + component tests cover wiring).

## Non-goals / invariants to preserve

- No persistence of reasoning (no rows, no SQLite columns/tables, no prompt/history/prefix/search/export). No provider options or request-shape changes. No reasoning display on committed/history rows or after stage terminal. No stream-gate filtering/retraction for reasoning. Unknown-event tolerance stays: clients that do not know `reasoning` ignore it; older UI never renders it. Multiple windows see the same live lane through the shared Dexie live doc; resync/gap snapshot restores it; process restart loses it (memory-only, like live text).

## Failure modes

- Provider returns no reasoning -> no events, no UI lane (existing behavior).
- Error after reasoning started -> terminal error event; stage error clears provisional text/reasoning in UI and rollup; no retry (existing post-delta rule).
- Cancel/Stop -> pending reasoning flushed or dropped through settlement; terminal clears stage; no partial reasoning persists.
- Snapshot gap/resume -> snapshot replaces all stages incl. reasoning map; replay sequence dedupe prevents duplicate reasoning text.
- Subscriber lag/event log cap -> snapshot baseline; reasoning beyond cap is reflected in rollup snapshot only until cleared.
