# Generation, jobs, and streaming

**Purpose.** Run provider work (text turns, party and followup stages, images, entity images, guided, future TTS) as server-owned jobs with owner action queues, concurrency limits, retries, cancellation, and resumable event streams. One action stream contract serves every async operation.

## Action queue and job model

- **Actions** are submitted to the owner's FIFO queue ([streaming.md](streaming.md)): chat `send`, `regenerate`, `continue`, `party`, `image`, `image.regenerate`, `cancel`; entity `image.generate`, `cancel`; guided `card`, `cancel`. Actions are idempotent (key + body hash) and durable records keep terminal outcomes across restarts.
- Per owner, generation actions execute one at a time in order; `cancel` is applied immediately to the active action/job; queued actions behind a cancel start after settlement. A guard conflict refuses the action with 409 naming the live action/job.
- A **job** is the async work created when an action starts: id, kind, priority, state, owner, target lock, event log. Kinds: `reply`, `continue`, `regenerate` (party/followup are stages, not kinds), `image`, `entity_image`, `guided`, future `tts`.
- States: `queued -> running -> done | cancelled | error`; terminal events `job_done`, `cancelled`, `error`. Queue existence/state is observable through job/action views and the state snapshot; a vanished action is no longer queued. State snapshot `jobs` carries running in-memory job views only (queued work appears in `actions`; no empty-id synthetic queued jobs).
- Job state is in memory per profile; a restart loses queued/running jobs (interrupted image rows marked error `job_lost`); on space open (`generation.New`) non-terminal `owner_action` rows and non-terminal `chat_action` rows for registered chats become terminal `state=error` outcome `{code:"job_lost"}` (missing/locked chat files skipped without materializing; no auto-resume); clients reconcile from state snapshot/action replay. Unknown/lost job id returns 410 `job_lost` before stream headers.
- Action payload validation: generation transport checks owner action type (`card`/`cancel`) and object payload; full type-specific validation is `Options.ValidateAction` composed in space (images/entity-image -> `images.Manager.ValidateAction`; guided card -> `guided.Manager.ValidateAction` strict payload, registry kind membership, template/schema resolution, connection, fit). It runs under `opMu` after replay resolution and before guards/insert; idempotent replays skip validation; profile reset/entity delete remove matching `owner_action` rows via generation profile-tx methods.
- Correlation: rows created by a job carry `meta.job_id`; the job view exposes `turn_id`/`image_id`/`request_id`/state/phase/error/code/retry fields. Text `send` writes its boundary+main reservation atomically via `chat.Manager.BeginSend` only after successful provider `OpenChat` dispatch, before first delta and `start`; boundary/ops `start` events and protocol frames share one HTTP SSE framing helper.
- Event log starts at job start (no `queued` event); pre-start terminal actions log a minimal terminal event. `throttled` may precede `start`; commits precede dependent events; `job_done` follows all stage/commit/artifact events; snapshot/replay/terminal idempotent.

## Scheduling and limits

- One scheduler per profile with a priority queue across jobs: text > tts > image, FIFO by creation time then id.
- Job admission (after the action starts) requires: free target lock `(chat, member, turn, type)`, API slot capacity, connection slot capacity, pool memory. Concurrency is bounded by the user's API and connection max concurrency (the lower of the two) and the adaptive pool; `api_slots` and `connection_slots` are optional extra ceilings, off (0) by default. Queue defaults: caps 32 global / 32 per chat. Connection/pool identity comes from the per-job-kind `Options.AdmissionHint` hook resolved in space composition (text falls back to `ConnectionResolver` CallScene; image/entity image use effective image settings plus action override; guided uses request/profile connection resolution); the scheduler enforces connection and pool caps and increments/releases pool active for every provider-calling job kind.
- Pool saturation -> job queued or 429 `queue_full` `{limit, retry_after}` before creating action/job; duplicate text target -> 409 naming live action/job; duplicate non-text target lock matching a queued or running action -> 409 naming the live action/job (admission rejects duplicates among owner queued/running actions; the scheduler never starts a later queued action ahead of an earlier queued action holding the same target lock); Stop & Send is the only queued-successor path for text and starts only after active settlement. Chat live actions register synchronously before the job runs and release after the terminal event/durable write, so REST mutations cannot interleave with startup or settlement; text/operation reads resolve targets over full chat rows, not a bounded newest page.
- Pools key by upstream base URL/account/provider/model (`ProviderIdentityKey` family), track concurrency/cooldown, and own adaptive limits. A new pool starts at `pool_max`. A provider refusal (not a network failure) lowers the limit to one below the calls in flight, never under `min_concurrency`, and pauses the pool; refusals during that pause are the same burst. The limit rises by one per `increment_timer_secs` (`generation.adaptive.*`: `min_concurrency`, `pool_max`, `increment_timer_secs`, `initial_cooldown_secs`, `max_cooldown_secs`, `max_retry_wait_secs`, `max_attempts`). One shared `generation.StreamWithPreDeltaRetry` helper (`stream_retry.go`) serves the reply pipeline and guided executor: open-before-delta, retry classification via `provider.ErrorRetry`, bounded `max_attempts`/`max_retry_wait_secs`, `throttled{attempt, retry_after, network}` events, and single pool throttle accounting (pool state mutated once per throttle via `NoteThrottle`; cooldown doubles once per throttle and decays on success; throttled event sink only records job retry fields). Post-delta errors are terminal and never retried; provider never retries.
- Calls inside a running reply job (`capacity.go`): one call uses the occupancy the job already holds, moved to the call's connection when that differs (the API slot stays, the old connection is given up before waiting for the new one, so jobs cannot block each other); calls beside it take the same occupancy as auxiliary calls but wait for headroom instead of dropping. Every attempt at a call, the first and each retry, enters its pool through `EnterPool` and leaves when it ends, so a call that backs off gives up its place and returns only when the cooldown has passed and the limit has room. A call releases its slot when its stream ends, before settlement. A job that must call another connection (the image prompt writer) does so through `JobHandle.CallOn`, which moves its occupancy there and back.
- Auxiliary lane (non-job provider calls): `Manager.RunAuxiliaryChat(ctx, AuxChatRequest{ChatID, Messages, PromptCacheKey, MaxTokens})` performs one non-stream provider call for the chat's scene connection (resolved through `ConnectionResolver` CallScene) and returns the normalized usage and response id. It shares the same enforcement point as jobs - API slots, connection buckets, and pool capacity count auxiliary calls while they are in flight - but it never queues: it drops with a typed `busy` error when there is no headroom. It creates no action, job, row, event, or chat live action, never registers a live action, never learns throttle state (no `NoteThrottle`/`NoteSuccess`, occupancy only), and never records the response id into scroll. It holds the space pin (`Options.JobHold`) for the call, refuses while the space is closing, and is cancelled by manager close.

## Streams and resumption (contract in [streaming.md](streaming.md))

- Each action that runs a job has one append-only ordered event log with monotonic `seq`, replayable from `Last-Event-ID`, ending in one terminal event. A slow subscriber receives a snapshot event and resumes from it.
- Event vocabulary: start, commit, delta/retraction, reasoning, stage terminal, artifact, snapshot, throttled, `job_done`/`cancelled`/`error`; exact names are defined by the streaming contract.
- Reasoning is provisional live-only: `reasoning` events (`{stage, sequence, text}`, per-stage sequence independent of `delta`) and the snapshot `reasoning` map never enter commit rows, storage, prompts/prefix keys, transforms, search, exports, or logs; cleared on commit/stage terminal/cancel settlement, and terminal replay/snapshot carries none.
- Snapshot omission: terminal stages and terminal jobs omit provisional text and reasoning from snapshots, mirroring the rollup clear and client reducer semantics.
- Cancel is a `cancel` action on the owner queue (idempotent; no separate route); transport loss never cancels; resume reattaches by `Last-Event-ID` while the job lives (re-submit the same action with the same key, or any client via the read-only job events stream).
- Idempotency: every action submission carries an idempotency key; replaying the same key attaches/replays the same action/job instead of creating another. Keys cover chat, entity, guided, and future TTS actions uniformly.
- Tail writes (deltas and reasoning) are coalesced (~40 ms) on the server stream and in the UI mirror; flush before commit, stage end, terminals, and cancel.

## Invariants

- Jobs own execution lifetime; actions and streams attach to jobs, never own them.
- One active generation action per owner; one event log per action/job; no second parallel log for the same work.
- Provider calls never run under the per-chat lock; commit is a short locked transaction.
- Cancel is an action, intentional and idempotent: queued cancel writes nothing; running cancel settles through the owning pipeline; queued actions behind cancel wait for settlement.
- Stream replay is deterministic: same sequence id -> same event; snapshot and terminal events are idempotent.
- Jobs are admitted only after all limits are checked in one critical section.

## Failure modes

- Queue/limit saturation -> 429; duplicate target -> 409; cancelled before start -> no side effects.
- Retry exhaustion -> error event; the attempt error clears on the next run; no row is marked failed.
- Subscriber ring overflow -> snapshot event; clients replace state, never merge.
- Restart -> in-flight jobs lost; interrupted images marked; non-terminal `owner_action`/registered-chat `chat_action` rows reconciled to `job_lost` on open (missing/locked chat files skipped); clients refetch snapshots and reconcile the outbox.
- Durable terminal action CAS write retried three times (`persistTerminalAction`); persistent failure logs and terminalizes the in-memory job as `error` code `internal` (durable row later reconciles `job_lost`); CAS miss with a removed row (profile reset/entity delete/chat delete) is benign.
- Event log overflow -> snapshot event before gap; resume that cannot be satisfied returns a snapshot plus current state.

## Future hooks

- New guided kinds (D-158) reuse the same queue, event log, idempotency, cancel.
- TTS jobs (D-005): priority between text and image; media store; audio events on the same stream.
- Image stage (D-153): image jobs emit events and commit rows on the shared position scale.
- D-083 stored-request replay: resend captured provider bodies outside job persistence.
