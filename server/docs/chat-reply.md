# Reply pipeline

**Purpose.** Turn a user text action (send, regenerate, continue, party round) into provider calls and one canonical commit while exposing progress as a stream. One primary stage and one settlement path serve every text entry; parties add stages, not pipelines.

## Stages and inputs

- Stages: primary (`main`), `party:<memberId>`, `party:group`, `universe:<n>`. Each settles at most one row; party and reaction stages never open a turn. Party roster, triggers, response modes, positions, and parse policy live in [party.md](party.md).
- A text request resolves to one operation: `reply` (new boundary), `continue`, or `regenerate(keepThrough, stages)`. Party generation maps to R3; `regenerate {row_id}` writes one party member's reply again in its row.
- The prompt manager builds the payload with exactly one `main` slot: `MainText`, `MainTurnRefs` (strips referenced rows from history), or `MainContinue` (keeps tail). The pipeline never assembles prompts.
- The pipeline owns the request token, turn scope, settlement, party phases, and generated commands.

## Pipeline (one primary stage)

1. **Ready gate:** the chat action queue runs one active generation action per owner; validate target/payload shape and admission guards (target lock `(chat, member, turn, type)`; conflicting text action refused 409 naming live action/job; Stop & Send queues one successor text action only after accepted cancel settlement); reserve positions. `start` payload includes job id, operation, ordered stages, reserved targets/positions.
2. **Payload and dispatch:** send pulls the payload with `scroll.Pull` (`Window{ChatID, Surface:user, Grouping: chat scroll.turn_grouping, Profile: scene, ScopeID: main, Main: MainText}`), renders messages, and calls `provider.OpenChat` with pre-delta retry (`throttled{attempt, retry_after, network}` events may precede `start`). After `OpenChat` succeeds, call `chat.Manager.BeginSend`: one owner operation writes the `user` boundary row (role user, origin empty, no meta phase) and atomically reserves `main` at `MainPositionAfter(boundary.Position)`; failure writes nothing. Emit `start`, then boundary `commit`, before any delta. Regenerate/continue let the chat operation delete/reserve and pass `StageRunRequest` (regen uses `MainTurnRefs`, continue uses `MainContinue`). A regenerate that settles with no committed row restores the replaced rows with their variants, also after a process exit ([chat.md](chat.md)) and emits one `commit` with the restored rows before the terminal event.
3. **Stream:** provider deltas pass one stream gate that withholds incomplete markup (registered action tags, response-rule spans, grouped wrappers), emits exact retraction counts, and treats the final provider response as authoritative. A provider call that finishes without any text is an `upstream` stage error naming the finish reason. Gate output feeds the turn overlay and job stream; coalesce tail deltas ~40 ms server-side and flush before commit/stage terminal/terminal/cancel events; the gate is the only provisional-text source. Provider reasoning chunks bypass the gate and emit raw provisional `reasoning` events for the stage (coalesced ~40 ms with tail writes); reasoning never enters gate transforms, commit rows, history, prompts, or prefix caches.
4. **Commit:** apply final transforms (response regex rules, action-tag extraction, command collection; `<db>` body only when chat settings `actions.toggles.db` is absent or true and not party generation; explicit false disables); visible text persisted by settling the reserved stage (`SettleStage`, phase `reply|continue|party|universe`); a regenerated stage passes the replaced reply's texts along as its prior variants; a continue that extends a reply (`ExtendRowID`, `extend_row_id` in `start`) transforms, streams, and runs commands for the new text only, and its `commit` carries the whole row; a new version of a party reply (`RewriteRowID`, `rewrite_row_id` in `start`) settles into its row the same way, with the new text alone. Empty visible text drops the placeholder with no row; when a length limit caused it (thinking used the whole limit), the stage ends as an error that says so. A committed text that a length limit ended (`provider.OutputCapped`) carries `meta.cut_off`, and the UI offers Continue on it. Commit visible text before executing collected commands/action-tag handlers: handlers run once after commit under the owner ctx via `commands.Registry` (`ContextGenerated`), including on cancel/failure settlement with suppressed visible output; failures never fail the reply. Commands carry the committed row id; a suppressed output carries none ([actions.md](actions.md)).
5. **Response id and hints:** only `Pull` returns cache hints (`PromptCacheKey`/`PreviousResponseID`); pass them through the provider request. After the provider call returns a non-empty response id, call `scroll.Engine.RecordResponse(key, responseID)` for the entry that produced it (`key` from `scroll.ResolveEntryKey`), never sharing across scope IDs; a continue that extends a reply records none, because the provider's chain holds two messages where the chat has one; entity/guided non-chat calls record nothing in chat entries.
6. **Party and reaction phases ([party.md](party.md)):** part of the same operation when `party.enabled` effective true (absent enabled; explicit false disables); individual members may stream concurrently and settle in slot order, each member/group commits at its reserved position, then the universe reaction; every stage emits exactly one terminal `done|remove|error` (`error` drops placeholder without separate `remove`); failures never remove the committed main; a stage failure alone leaves job terminal `job_done` with attempt errors.

## Stop, failure, retry

- Guard conflict/duplicate target -> 409 naming the live action/job; queue/limit saturation -> 429.
- **Stop/failure settlement (ordered):** cut the tail from any unclosed response-rule boundary (the stream hid it; nothing left means no row, so a regenerate restores) -> final transforms -> `SettleStage` commit rows (partial text at reserved position; empty placeholder drops; publish after session release) -> stage terminal events (commit/stage terminal clears provisional text and reasoning) -> response-id `RecordResponse` -> generated commands/action-tag handlers (once, owner ctx; errors recorded) -> append terminal job event (`job_done`/`cancelled`/`error`) -> release live action (`chat.ReleaseLiveAction`) -> scheduler may start queued successor. Cancel is a queue control action: running cancel signals ctx and settles; queued cancel writes nothing; cancel with no live action is idempotent success; late deltas/reasoning after terminal dropped. A cancel applied after a job produced a successful result never relabels it cancelled (terminal outcome follows the winning committed/result state); a canceled/failed main commit failure emits exactly one error stage terminal + attempt error; canceled/failed party phases still apply committed-row side effects (presence/last-spoke) and unmatched-section attempt errors. Stop & Send = cancel then send waiting for settlement.
- Provider retry happens only before the first delta (bounded by `generation.adaptive.max_attempts` / `max_retry_wait_secs`, owned by generation); `throttled` events carry attempt, retry-after, and network flag. `OpenChat` returns only after status/stream validation before any delta; errors after first delta are terminal failures and never retried.
- The pipeline never holds the per-chat lock across provider or stream waits; it takes the lock per state transition and commit.

## Streaming view (contract in [streaming.md](streaming.md))

- One ordered event sequence per job/turn starting at job start (no `queued` event): optional `throttled` -> `start` -> boundary/row `commit`/deltas/retractions -> stage terminal -> committed rows/artifacts -> `job_done | cancelled | error`. An action cancelled/errored before job start gets a minimal log containing only its terminal event.
- Tail deltas are coalesced (~40 ms) before stream and client-mirror writes; flush before commit, stage terminal events, terminal events, and cancel.
- Provider reasoning emits provisional `reasoning` events per stage (raw chunks, per-stage sequence independent of `delta`, snapshot `reasoning` map); coalesced/flushed like deltas, cleared on commit/stage terminal and cancel settlement, dropped after terminal, and never committed or replayed in terminal snapshots.
- On commit the canonical row replaces provisional text; clients dedupe by row id.
- `id:` frames and `Last-Event-ID` resume belong to the HTTP streaming layer through one shared SSE framing helper; the pipeline exposes an append-only per-job event log with monotonic sequence.

## Invariants

- One primary stage, one admission path, one settlement path for all text operations.
- Commit is the only source of truth; the stream layer never holds canonical state.
- Stop/failure never marks rows; pending is derived from active generation; no generation state is persisted.
- Every started stage ends in exactly one terminal event (`done`, `remove`, or `error`).
- Suppressed commands and lore/action output never create rows.
- Reasoning is provisional raw provider state: never gate-processed, committed, prompted, cached, or persisted.
- Jobs own execution lifetime; subscriber disconnect never cancels, cancellation is explicit.

## Failure modes

- Gate drift -> the final provider response overwrites tentative text on commit; retractions use exact rune counts.
- Commit failure -> job error event; no partial row; reserved placeholders are dropped on next derive.
- Live target conflict -> 409 with live job id; client hides or disables the affordance.
- Party member failure -> member stage error is an attempt event; other stages follow turn rules; no synthetic boundary.

## Future hooks

- **D-083** stored-request replay: resend through the provider layer's raw-body seam without persisting.
- **D-056** character expressions: action hooks that never touch commit.
