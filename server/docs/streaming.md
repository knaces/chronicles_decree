# Streaming contract (queued actions + modern HTTP streaming)

**Purpose.** One protocol for every LLM operation: operations are submitted as queued actions to their owner's action queue, each action that runs work exposes one resumable SSE stream (ids, snapshots, canonical commits), and cancellation is a control action on the same queue rather than a side route.

## Owner queues and action submission

- **Shared action envelope:** `{idempotencyKey, owner, type, payload, group/seq, state}`. The UI outbox and the server owner queue are the same generic queued-message idea on both sides: the client queues intents per owner in order and drains them; the server queue is authoritative for ordering, idempotency, and execution. Cancel is simply another action type.
- **Two identifiers:** the message key (`Idempotency-Key`, unique per action -> dedupe/replay) and the owner/group identity plus target guards -> ordering and mutual exclusion (one active generation action per owner). Queue existence/state is observable through action/job state (`queued|running|done|cancelled|error`) and the state snapshot.
- **Owners:** `chat:<id>`, `character:<id>`, `universe:<id>`, `guided` (profile scope). One ordered action queue per owner. Registered action routes: `/chats/{id}/actions`, `/characters/{id}/actions`, `/universes/{id}/actions`, `/guided/actions`; entity `image.generate`/`cancel` actions run on character and universe owner queues.
- **Submit:** `POST /<owner>/actions` with required `Idempotency-Key` (the HTTP edge passes the header through unchanged; admission in `generation/manager.go` trims it and enforces non-empty <=128 bytes as a typed validation -> 400) and strict JSON `{type, payload}`; duplicate key returns/attaches same action/job (different body/owner -> 409 `idempotency_conflict`). Body hash = sha256 of canonical JSON of `{owner_kind, owner_id, type, payload}`. Dedicated convenience routes are optional sugar over the same queue, never a second path.
  - Chat actions: `send {text}`, `regenerate {keepThrough?, stages?, direction?}` or `regenerate {row_id}` (a new version of one party member's reply; takes no other field), `continue {}`, `party {member_ids?}` (with members: they reply now, [party.md](party.md)), `speech {row_id}`, `draft {text?}` (artifact `{kind: "draft", row: {text}}`), `image {mode: scene|focus|raw, prompt?, negative?, focus?, width?, height?, seed?, steps?, cfg?, connection_id?, anchor_turn_id?, variant_of?, snapshot?}`, `image.regenerate {image_id, in_place?, overrides?, snapshot?}`, `cancel {action_id?}` (admission writes the server-resolved `snapshot`).
  - Entity actions: `image.generate` (character/universe owners, bundled characters by `<universe id>.<key>`; optional `tags` for the new gallery picture, refused on chat images; optional server-written admission `snapshot`), `cancel {action_id?}`. Guided actions: `card {kind, brief, template?, schema?, connection_id?, context?}`, `speech.preview {connection_id, voice?, text?}` ([speech](speech.md)), `cancel {action_id?}`.
  - `Accept: text/event-stream` streams that action's job (or immediate result) once it starts; without it the response is `202 {action}` (`ActionResponse`: id, type, state, job id when started). Action submission only starts/steers work; no cancel route.
  - Read-only job endpoints remain: `GET /jobs/{jobID}` (`JobResponse`), `GET /jobs/{jobID}/events` (read-only attach/resume stream; `Last-Event-ID`), `GET /chats/{id}/state` (`ChatStateResponse` resync snapshot including newest image page, active/queued actions, running job views only; queued work appears in `actions`, never as empty-id job placeholders).
- **Queue semantics:** per owner, generation actions execute one at a time in submission order; `speech` and `draft` each run in a side lane of the same owner, so a reply never waits for them; `reword` has a side lane that waits while a text action is queued or running, and a new text action cancels it. A `cancel` action is a control action applied immediately to the owner's action named by `action_id` (queued or running; a finished or unknown id is a no-op success, an empty one is a 400), or without it to the oldest live action (side lanes last): idempotent; a queued job cancels writing nothing; a running job settles through its owning pipeline. Queued actions behind a cancel start after the active action reaches its terminal state. A generation action that would violate a guard (target covered by a live generation, conflicting live text action) is refused with 409 naming the live action/job; nothing is auto-cancelled. **Stop & Send** enqueues `cancel` then `send` in order; the server starts the send after cancel settlement (no client wait/timeout race).
- **Idempotency:** every action submission carries a client-stable `Idempotency-Key`; duplicate submission returns or attaches to the same action/job. Durable records persist keys and terminal outcomes across restarts (bounded TTL; removed with the chat; profile reset and entity delete remove matching `owner_action` rows); non-terminal durable actions from a prior process become terminal `error` `{code:"job_lost"}` on space open. Same key with a different body -> 409 `idempotency_conflict`. Completed replay within TTL emits `snapshot` plus terminal. Action payload validation (including `party.enabled` gating and `ValidateAction`) runs at admission after replay resolution (malformed idempotency key and non-object payload shape first; invalid payload 400 before any action row; replays skip validation and owner-existence/type-specific checks).

## SSE framing and sequence

- One shared SSE framing helper in `internal/httpapi` (`sseWriter`) owns headers, frame formatting, heartbeats, and flushes for action/job streams and the ui-state feed (ui-state uses the data-only frame shape, no event name); write timeout disabled for streams.
- Response headers: `text/event-stream`, `no-cache`, `X-Accel-Buffering: no`; heartbeat comment `: ping` every 15s (never advances `seq`); frames `id: <seq>\n` + `event: <name>\n` + `data: <single-line JSON>\n\n`. `seq` is per job/action, monotonic from 1; `id:`/`Last-Event-ID` use it.
- Pre-header failures (auth, validation, conflict, unknown/lost job) use the normal JSON error envelope with status codes (lost/unknown job -> 410 `job_lost` before headers). Failures after headers emit an `error` event followed by the terminal event; a transport/stream failure while pumping emits an error event and then a terminal `error` event with monotonic ids.

## Event families

| Event | Payload | Meaning |
|---|---|---|
| `start` | job id, operation, `work` where the kind of the job alone would mislead (`party_reply`, `party`, `world`, `message`), ordered stages, reserved targets/positions, `extend_row_id` or `rewrite_row_id` when the text goes into a committed row | action's work started; stream log begins (no `queued` event) |
| `commit` | canonical chat rows (id, position, parent, role, author, text, meta, turn ordinal) | rows written; replaces provisional state for those rows/positions (user boundary mid-stream, assistant/party rows at settlement; rows restored by a regenerate that committed nothing) |
| `delta` | stage/slot id, sequence, text | visible text increment; coalesced (~40 ms), flushed before commit/stage end/terminal; events of concurrently running stages interleave |
| `reasoning` | stage/slot id, sequence, text | provisional raw reasoning increment (never committed/stored/prompted); per-stage sequence independent of `delta`; coalesced (~40 ms), flushed before commit/stage end/terminal |
| `retract` | stage/slot id, runes | remove N runes from the tail of the stage's provisional text; exact count accounts for flushed deltas |
| `stage` | stage id, state `start|done|remove|error`, error/code when applicable | stage lifecycle; every `start` ends in exactly one `done`, `remove`, or `error`; commit/stage terminal clears provisional text and reasoning |
| `progress` | `stages_total`, `stages_committed`, `image_percent`, `images_ahead` (absent = 0) | how far a picture is, in steps of five, and how many the program makes before it; reply stages known so far and those with a committed row, as in the job view; sent when a count changes in a job with two or more stages, before the first new stage starts |
| `artifact` | kind + row (image row, spoken part, voice preview, guided result; `image_deleted` has only `id`; `action` is a request the job queued: type, payload, idempotency key) | canonical artifact created/updated, or a replaced automatic picture deleted. An `action` was posted by nobody, so a client posts it again with the same key and gets the stream of the one that runs |
| `snapshot` | job-local current state (stages and their counts, provisional text, `extend_row_id`, `rewrite_row_id`, `message_id`, reasoning map, committed rows, artifacts, last seq) | resume gap or terminal replay; client replaces job-local state; snapshots omit provisional text and reasoning for terminal stages and terminal jobs |
| `throttled` | job id, attempt, retry-after, network flag | retry attempt before first delta; may precede `start` |
| `job_done` | job id, outcome | terminal: completed |
| `cancelled` | job id | terminal: cancelled |
| `error` | job id, error, code, details (e.g. `guided_invalid` raw tail; 422 mapping when pre-header/error envelope) | terminal: failed; without a preceding `start` nothing was written (a failed `send` left no message) |

- Exactly one terminal event per action/job; commits precede any event depending on them; `job_done` follows all stage/commit events. Unknown events are ignored by clients.
- **Whether a send wrote its message:** `start` follows the write, and every snapshot after it names the row in `message_id`, also when the reply then failed or was stopped. The action's outcome keeps the id, so a replay without the job still tells; without it nothing was written. A job id alone says nothing. Only `job_lost` leaves it open (the server stopped before it stored an outcome); the chat tells then.
- **Terminal replay shape:** an action/job that reached a terminal state without a live job (queued cancel, pre-start error, `job_lost` recovery, terminal action replay) synthesizes a minimal log of `snapshot` then the terminal event, both at seq 1; a finished live job replays its terminal snapshot and terminal event at the terminal seq (the synthetic snapshot is not a logged event and shares the terminal cursor seq; replay is idempotent and ignores the cursor at terminal state). Terminal snapshots and minimal synthetic logs carry no reasoning; terminal snapshots omit provisional text for terminal stages and terminal jobs.
- `commit` is authoritative: on `commit` the client replaces provisional text/rows with canonical row(s) and dedupes rows by id (snapshot/replay races are idempotent).

## Resume and cancellation

- A dropped connection never cancels: the action/job continues. The initiator re-submits the same action (same `Idempotency-Key` and body) with `Last-Event-ID: <seq>`, or any client attaches with `GET /jobs/{jobID}/events` and `Last-Event-ID: <seq>`. Events after the cursor are replayed while retained; gap or terminal -> `snapshot` (plus terminal when applicable; snapshot replaces job-local state including the per-stage reasoning map). A job lost to server restart returns a typed `job_lost` error before headers; the client resyncs from `GET /chats/{id}/state`.
- Cancellation is an action: `{type:"cancel", payload:{action_id?}}` submitted to the same owner action route. A client Stop aborts the local read (AbortController) and enqueues `cancel` with the id of the action it shows, so other work ahead in the queue is not stopped instead; a plain transport abort only detaches. Cancel is idempotent; with no live action it is a no-op success; a queued action that never starts writes nothing; a running action settles (prefix commit, placeholders dropped, terminal events) before the next queued action runs.
- Streams are projections of job/action state; they never own canonical state.

## Resync (replacing the chat-wide sync stream)

- No chat-wide event stream exists. `GET /chats/{id}/state` returns one consistent snapshot: chat registry row, chat settings, newest page of chat rows ordered by `(position, id)` (with derived boundaries/turn ordinals), newest page of image rows, active/queued actions, and running job views (queued work appears only in `actions`; job views always carry fetchable job ids). Older history/images page through REST.
- Snapshots are always available as a baseline: any client can ignore deltas and rebuild from `GET /chats/{id}/state` (or record reads) at any time. SSE events/deltas are an optimization over the same REST/SSE operations, materialized once per client origin by its sync layer (never a per-window requirement).
- Events are mutation notifications and a resume transport, not a stored view log: clients materialize current documents (rows, live turn document, job/artifacts) from snapshots plus applied events; once a reply commits, canonical rows replace the provisional document and no delta history is kept.
- Multi-window consistency is a client concern (e.g. one shared client sync host per origin); other clients resync on focus/reconnect or observe their own action/job streams.
- A missed event or `snapshot` gap is resolved by the snapshot event or state read; state is never reconstructed from text deltas.

## Invariants

- One ordered action queue per owner; one active generation action at a time, plus one per side lane; every started action/job ends in exactly one terminal event.
- Action submission is the only way to start/steer/cancel LLM work; `cancel` is an action type on the same route (no separate cancel route).
- One ordered event log per action/job; `commit` is canonical; streams never own state; `seq` monotonic and stable across retries.
- Same idempotency key never creates a second action/job/turn across retries, reconnects, or restarts; queued actions behind a cancel start only after settlement.
- Transport loss never cancels; cancellation is explicit and idempotent; delta and reasoning coalescing flush before commit/stage end/terminal/cancel and preserve exact retraction counts.
- Snapshots omit provisional text and reasoning for terminal stages and terminal jobs (rollup clears on commit/stage terminal; the snapshot guard mirrors client reducer semantics).
- Reasoning is provisional live-only state: never in `commit` rows, storage, prompt assembly/prefix cache, regex/action transforms, search, exports, or logs; memory-only with the job event log and dropped after terminal.

## Failure modes

- Guard/conflict -> 409 naming the live action/job before headers (or an error event if streaming); nothing auto-cancelled.
- Cancel with no live action -> idempotent no-op success; cancel race -> the terminal event reflects the winning transactional state; late deltas/reasoning after terminal are dropped.
- Subscriber lag past retention -> `snapshot` (replace, never merge); job lost to restart -> `job_lost`, resync via state snapshot.
- Provider failure -> terminal `error` (or stage error then terminal); committed rows remain canonical.
- Stream write failure -> subscriber detached; action/job continues; client resumes with cursor.

## Future hooks

- **Stored-request replay:** non-persisting action/job using the same stream shape.
- New operations reuse the owner action + stream shape.
