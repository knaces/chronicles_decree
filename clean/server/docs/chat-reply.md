# Reply pipeline

**Purpose.** Turn a user action (send, regenerate, continue, party round, guided output, image) into provider calls and one canonical commit while exposing progress as a stream. One primary stage and one settlement path serve every text entry; parties add stages, not pipelines.

## Stages and inputs

- Stages: primary (`main`), `party:<memberId>`, `party:group`, `universe:<n>`. Each has at most one main message and produces candidates; party and reaction stages never open a turn. Party roster, triggers, response modes, positions, and parse policy live in [party.md](party.md).
- A text request resolves to one operation: `reply` (new boundary), `continue`, or `regenerate(keepThrough, stages)`. Party generation maps to R3 (no per-member regenerate target).
- The prompt manager builds the payload with exactly one `main` slot: `MainText`, `MainTurnRefs` (strips referenced rows from history), or `MainContinue` (keeps tail). The pipeline never assembles prompts.
- The pipeline owns the request token, turn scope, settlement, party phases, and generated commands.

## Pipeline (one primary stage)

1. **Ready gate:** the chat action queue runs one active generation action at a time; validate target/payload shape and guards (one in-flight key per `(chat, kind, connection, origin)`), reserve positions; conflicts are refused with 409 naming the live action/job.
2. **Payload and dispatch:** build payload and dispatch the provider request. On `reply`, write the user boundary after dispatch and before the first delta (sealing the prior turn), then emit `start`.
3. **Stream:** provider deltas pass a stream gate that withholds incomplete markup (action tags, rule spans, grouped wrappers), emits exact retraction counts, and treats the final provider response as authoritative. Gate output feeds the turn overlay and the job stream; the stream gate is the only place provisional text is formed.
4. **Commit:** write final text to the reserved row, update supporting state (search index, clear compression, attach summary when applicable) in one transaction, then publish invalidation and terminal stream events.
5. **Inbound commands:** split pre-payload commands (`/db`-style data lookups) from post-row commands (`/lastreply`, `/image`). Suppressed command text creates no row; summaries attach to the committed row.
6. **Party and reaction phases ([party.md](party.md)):** part of the same operation; each member/group commits at its reserved position, then the universe reaction; every start ends in one terminal event; failures never remove the committed main.

## Stop, failure, retry

- Guard conflict/duplicate target -> 409 naming the live action/job; queue/limit saturation -> 429.
- **Stop/failure settlement:** cancel is a queued action type applied immediately to the active action; settlement commits whatever text exists to the reserved position, drops empty placeholders, keeps candidates, emits terminal stage events, then `cancelled`/`job_done`, before any queued successor starts (Stop & Send = cancel then send). A queued cancel writes nothing. Settlement publishes after storage commit and before the job terminal event.
- Provider retry happens only before the first delta (bounded attempts, owned by generation); `throttled` events carry attempt and retry-after.
- The pipeline never holds the per-chat lock across provider or stream waits; it takes the lock per state transition and commit.

## Streaming view (contract in [streaming.md](streaming.md))

- One ordered event sequence per job/turn: queued -> boundary/start -> deltas/retractions -> stage terminal -> committed/replace -> done | cancelled | error.
- Tail deltas are coalesced (~40 ms) before stream and client-mirror writes; flush before commit, terminal events, and cancel.
- On commit the canonical row replaces provisional text; clients dedupe by row id.
- `id:` frames and `Last-Event-ID` resume belong to the HTTP streaming layer; the pipeline exposes an append-only per-job event log with monotonic sequence.

## Invariants

- One primary stage, one admission path, one settlement path for all text operations.
- Commit is the only source of truth; the stream layer never holds canonical state.
- Stop/failure never marks rows; pending is derived from active generation; no generation state is persisted.
- Every started stage ends in exactly one complete or remove terminal event.
- Suppressed commands and lore/action output never create rows.
- Jobs own execution lifetime; subscriber disconnect never cancels, cancellation is explicit.

## Failure modes

- Gate drift -> the final provider response overwrites tentative text on commit; retractions use exact rune counts.
- Commit failure -> job error event; no partial row; reserved placeholders are dropped on next derive.
- Live target conflict -> 409 with live job id; client hides or disables the affordance.
- Party member failure -> member stage error is an attempt event; other stages follow turn rules; no synthetic boundary.

## Future hooks

- **D-116** same-group continuation: extend the current tail group inside the commit stage.
- **D-084** party block regeneration: stages mask on regenerate (R3).
- **D-153** image stage and **D-134** textgen piggyback: extra stages invoked from the same pipeline hooks.
- **D-083** stored-request replay: resend through the provider layer's raw-body seam without persisting.
- **D-056** character expressions and **D-111** `/db ext`: action hooks that never touch commit.

## Dropped legacy

- Dual event writers (turn-manager sync stream + job event log) with separate ordering and duplicate identities.
- Per-delta unbuffered flush; `?stream=1`; `202` plus a separate GET job stream as display authority; blocking waits in HTTP handlers.
- Implicit cancel on subscriber drop; stream-gate/commit duplicate text writers.
