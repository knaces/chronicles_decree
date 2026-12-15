# Generation, jobs, and streaming

**Purpose.** Run provider work (text turns, party and followup stages, images, entity images, guided, future TTS) as server-owned jobs with owner action queues, concurrency limits, retries, cancellation, and resumable event streams. One action stream contract serves every async operation.

## Action queue and job model

- **Actions** are submitted to the owner's FIFO queue ([streaming.md](streaming.md)): chat `send`, `regenerate`, `continue`, `party`, `image`, `image.regenerate`, `cancel`; entity `image.generate`, `cancel`; guided `card`, `cancel`. Actions are idempotent (key + body hash) and durable records keep terminal outcomes across restarts.
- Per owner, generation actions execute one at a time in order; `cancel` is applied immediately to the active action/job; queued actions behind a cancel start after settlement. A guard conflict refuses the action with 409 naming the live action/job.
- A **job** is the async work created when an action starts: id, kind, priority, state, owner, target lock, event log. Kinds: `reply`, `continue`, `regenerate` (party/followup are stages, not kinds), `image`, `entity_image`, `guided`, future `tts`.
- States: `queued -> running -> done | cancelled | error`; terminal events `job_done`, `cancelled`, `error`. Queue existence/state is observable through job/action views and the state snapshot; a vanished action is no longer queued.
- Job state is in memory per profile; a restart loses queued/running jobs (interrupted image rows are marked); durable action records and client snapshots reconcile.
- Correlation: rows created by a job carry `meta.job_id`; the job view exposes `turn_id`/`image_id`/`request_id`/state/phase/error/code/retry fields.

## Scheduling and limits

- One scheduler per profile with a priority queue across jobs: text > tts > image, FIFO by creation time then id.
- Job admission (after the action starts) requires: free target lock `(chat, member, turn, type)`, API slot capacity, connection slot capacity, pool memory. Defaults: API 2 slots, connection 1, caps 32 global / 32 per chat.
- Pool saturation -> job queued or 429 per limit; duplicate text target -> 409 naming the live action/job.
- Pools key by upstream base URL/account/provider/model, track concurrency and cooldowns, and own an adaptive memory/evict policy. Retries happen only before the first delta, bounded, with `throttled` events carrying attempt and retry-after.

## Streams and resumption (contract in [streaming.md](streaming.md))

- Each action that runs a job has one append-only ordered event log with monotonic `seq`, replayable from `Last-Event-ID`, ending in one terminal event. A slow subscriber receives a snapshot event and resumes from it.
- Event vocabulary: start, commit, delta/retraction, stage terminal, artifact, snapshot, throttled, `job_done`/`cancelled`/`error`; exact names are defined by the streaming contract.
- Cancel is a `cancel` action on the owner queue (idempotent; no separate route); transport loss never cancels; resume reattaches by `Last-Event-ID` while the job lives (re-submit the same action with the same key, or any client via the read-only job events stream).
- Idempotency: every action submission carries an idempotency key; replaying the same key attaches/replays the same action/job instead of creating another. Keys cover chat, entity, guided, and future TTS actions uniformly.
- Tail writes are coalesced (~40 ms) on the server stream and in the UI mirror; flush before terminals and cancel.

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
- Restart -> in-flight jobs lost; interrupted images marked; clients refetch snapshots and reconcile the outbox.
- Event log overflow -> snapshot event before gap; resume that cannot be satisfied returns a snapshot plus current state.

## Future hooks

- Guided jobs (D-144/D-158): same queue, event log, idempotency, cancel.
- TTS jobs (D-005): priority between text and image; media store; audio events on the same stream.
- Image placement/stage (D-110/D-153): image jobs emit events and commit rows on the shared position scale.
- D-083 stored-request replay: resend captured provider bodies outside job persistence.

## Dropped legacy

- Per-chat in-memory event ring shared with deltas; separate job-debug SSE as a display path; `?stream=1`; `202` plus GET stream as UI authority; in-memory-only text request-id dedupe without image/guided coverage; ambiguous subscriber-drop cancel semantics; fire-and-forget provider calls inside HTTP handlers.
