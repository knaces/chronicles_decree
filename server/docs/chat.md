# Chat and turn flow

**Purpose.** A chat records settled messages as an ordered log and models LLM exchanges as *turns*: a boundary row plus everything generated after it. One turn model and one write path serve send, regenerate, continue, party rounds, branching, edits, deletes, and moves.

## LLM chat loop

- **Read:** opening a chat loads the newest rows and images plus active/queued actions, active jobs, and turn-overlay stages/candidates (in-memory `stage` slots with bound row id/revision, candidate texts, selected index, dirty flag) in one state snapshot (`ChatStateResponse`); rows derive turns by boundary; the live tail is a transient overlay from active jobs; older history and images page in (`GET /chats/{id}/rows` defaults to `history.older_turns`, profile default 100, clamped 1..200; explicit `?limit` wins then clamps); pending is derived from active live actions/jobs, never persisted as generation state on rows.
- **Send:** a send action enters the chat action queue ([streaming.md](streaming.md)); when it runs it pulls the prompt payload for its shape (history + lore + instructions + the new user text as `main`), dispatches via `provider.OpenChat`, then `chat.Manager.BeginSend` atomically writes the `user` boundary (role `user`, origin empty, no meta phase) and reserves `main` at `MainPositionAfter(boundary.Position)` (failure writes nothing) after dispatch and before the first delta; `start` then boundary `commit` precede deltas. Deltas pass the stream gate into the reserved stage; the visible assistant row commits at its reserved position with `meta.job_id`. Party members and the universe reaction run as later stages of the same action ([party.md](party.md)); generated commands run after commit.
- **Live:** streaming text is provisional; on `commit` the canonical row replaces it. Stop or failure commits the text written so far with no marker; uncommitted candidates stay memory-only.
- **Mutate:** choose an existing candidate (R1, non-destructive; `POST /chats/{id}/stages/{stage}/select`), regenerate (destructive from target, new variants), continue (append after tail), edit in place, delete row/range, move, branch (new chat from a prefix), remove one candidate (R6 candidate removal `POST /chats/{id}/stages/{stage}/remove`) or a response row, or regenerate a party block/universe reaction. Candidate select/remove mark the bound stage dirty and persist through the shared selection writer (the HTTP route flushes the bound row before returning the updated stage + row; `POST /chats/{id}/stages/flush` forces pending flushes); candidate changes never delete or cascade rows. Each mutation is one owner-guarded transaction; conflicts return 409 naming the live job.
- **Recover:** reconnect/resync replaces state from the state snapshot and resumes active job streams; rows are the only source of truth, never stream text or client cache.

## Core concepts

- **Row:** a settled message in the chat log. Identity is the row id; order is `(position, id)`. A rendered message always has a row; no row is rendered twice. Edits update the row in place (refresh search index, clear compression/summary, mark dependent artifacts stale); they never regenerate.
- **Turn:** one narrative movement = a boundary plus all rows ordered after it until the next boundary. Turn numbers are derived from boundary count; there is no turn column.
- **Boundary:** a `user` row or a greeting row. A greeting is a prefilled boundary; its variants live in chat settings (`greetings` + `greeting_index`) as authored text, not in the log; the row holds the selected greeting with its macros expanded from the current roster and universe name (unavailable names stay literal). A roster change re-expands an unedited opener while it is the only row (`RefreshGreetingTx`, in the roster transaction). Only the current scenario's newest greeting is variant-selectable; older greeting rows are sealed; greetings are never regenerate targets. Settings patches edit the newest greeting row when resulting greetings are non-empty (creating it if absent) and leave it untouched when cleared. Scenario switch: an empty log gets the selected opener as its opening row; a started story appends the selected opener as a new boundary/turn; an existing tail greeting is replaced, never stacked.
- **Current turn (tail overlay):** a transient overlay over rows after the last boundary plus in-progress candidates. It never contains a `user` row. Membership is derived from `(position, id)` each time, so deletes and moves need no bookkeeping. Server-authoritative; clients mirror it.
- **Stage:** a generation phase inside a turn: primary assistant (`main`), one per party member (`party:<memberId>`), grouped party (`party:group`), and universe reaction (`universe:<n>`). User and primary messages open/advance a turn; party and reaction stages never open one; roster, triggers, response modes, and positions live in [party.md](party.md).
- **Candidate:** one generated alternative for a stage. Only the selected candidate is written to the log. Candidates are memory-only for the live tail; a new row commits with one candidate (1/1). No candidate table, no second overlay, no turn counter.
- **Row metadata:** `meta.phase` (`reply|party|universe|continue|greeting`) and `origin` (content-source marker: greeting/party/universe; empty for user/reply/continue) drive badges and provenance; `meta.job_id` correlates rows to jobs. Phase is never `origin`.
- **Non-message rows:** system/meta rows (except greetings) are chat data: stored/searchable, never prompt history, messages, or progress.
- **Starred lorebook notes:** pinning system over chat G1 lorebook entries for easy access (no fixed cap; no second content store); pins are references, not chat rows/turns. Quick-create makes a transient, ignore-budget, every-turn G1 entry placed in the tail (editable scratchpad; edits never affect the prefix cache), promotable to normal lore by clearing transient/always-on overrides; dangling pins resolve `missing` (remove-only).
- **Card extension data (extension store):** tracked state owned by the extension manager, keyed `(ext_uid, namespace, entry)` in the chat DB and injected as current-state volatile tail prompt data ([extensions.md](extensions.md)); never chat rows/history.
- **Search:** full-text search over committed rows (chat scope and profile-wide across chats); the chat owner maintains the index in the same transaction as row writes; reads never mutate state or enter prompts.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Log rows, positions, edits, deletes, moves, branch, search | chat manager | sole writer of chat log and history positions; one position allocator for chat rows and image rows; tx helpers `ValidateBoundaryRowTx`/`LatestBoundaryRowIDTx` are the only boundary-row checks |
| Turn scope, overlay, candidates, selection | turn overlay (inside chat manager) | derived scope; one overlay; one debounced selection writer; dirty flushes return pending changes, callers publish after session release |
| Generation coordination, reply pipeline, settlement, stop | generation manager (reply pipeline implements `chat.StageRunner`) | calls chat stage/allocator primitives; generated commands execute post-commit through the command registry; never holds the chat lock across provider I/O; chat rows/actions publish after session release |
| Stream projections | generation manager + HTTP streaming | projections of turn state, never canonical |

## Turn rules

- **Write order:** a send payload carries the new user text as `main`. Provider dispatch happens first; the user row is written before the first delta (sealing the prior turn); `start` follows the row. Regenerate sends turn refs, not text.
- **Main slot:** exactly one `main` payload slot: `MainText` (new text), `MainTurnRefs` (referenced rows become main; referenced rows and everything after are stripped from prompt history to avoid duplication), or `MainContinue` (non-stripping continuation of the current tail). Prefix reuse keys on the main ref.
- **Settle:** on completion the final provider text is authoritative and written to the reserved position; on stop/failure whatever text exists is written and the attempt ends. No partial flag, no stop marker, no persisted generation state. Pending is derived from an active generation; an error is an attempt event cleared by the next attempt.
- **Swipe vs regenerate:** selecting an existing candidate is non-destructive and never cascades; removing a candidate is also non-cascading (the bound row is edited to the new selection on flush, never deleted or beyond). Regenerating creates new text and is destructive from the target (rows after it are deleted, then the requested stages run); prior candidate texts of bound stages on deleted rows are seeded onto the replacement stages as memory-only alternatives, so a new row commits with one candidate (1/1) on its first generation and accumulates choices across regenerations. Regenerating an older turn deletes later turns too. A regenerate that settles with no committed row (provider failure, cancel before the first token, fully suppressed output) restores the deleted rows and bound stages unchanged; their positions stay held against allocation while it runs. A partial or complete commit keeps the replacement.
- **Continue:** appends a new assistant row after the tail, keeps the tail in history (`MainContinue`), and records `meta.phase=continue`. Empty, greeting-only, or user-ended tails are refused with `generate_required`.
- **Mutation guards:** the chat action queue runs one active text action at a time; conflicting text actions or edits/deletes/moves/selects covered by a live generation are refused with 409 naming the live action/job; greeting-affecting chat-settings patches (greetings, greeting_index, universe_id, scenario) are likewise refused while a live action covers the chat; range delete may cancel explicitly; cancel is a queued action type. No server auto-cancel.
- **Branch:** copies settings, party roster, favorites/starred refs, chat lorebook, card extension data, rows `(position, id) <= target`, and image rows anchored/positioned within the copied prefix plus their media files with compensating copy through chat branch hooks in one transaction; source untouched; a mid-turn cut is a shorter tail, never a broken turn. Chat delete removes DB files, runs pre-CAS `DeleteChat` hooks (owner media), then CAS-deletes the profile registry row; `DeleteChatTx` hooks run inside that profile transaction after the CAS delete matches (`chat:<id>` scope rows cleared via `DeleteScopeTx`, always emitting `scope_removed`), so a hook error rolls back the registry delete retryably; `AfterDeleteChat` hooks run after commit and `ChangeDeleted` publish (ui-state `PublishChanged`).
- **Move:** repositions a row or image; one neighbor computes `+/-PositionGap`, both neighbors require ordered neighbors and use the midpoint; computed positions stay non-negative and within the allocator maximum (moving before a row at position 0 rejects rather than renumbering); turn membership is re-derived from position; anchors survive by id.
- **Delete:** one row or a range bounded to `[position, nextBoundary.position)`; deleting a boundary deletes its turn without orphaning or over-deleting.
- **Images and TTS:** separate rows on the shared history position scale, never chat log rows; lore/action output never creates rows.

## Operation catalogue (one primitive, thin entry points)

`regenerate(keepThrough, stages)` deletes rows after `keepThrough` and runs the requested stages (continue, branch, edit, delete, and move share the same overlay/writer; party generation is R3 on the current primary, no per-member target):

- **Explicit stages:** `stages` omitted/empty runs the automatic selection (primary for a boundary target, party/universe for R3/R5); a non-empty list runs only the requested stages. Names: `main`, `party:<memberId>`, `party:group`, `universe:<n>`, plus the alias `party` expanding to every selected party/universe call in selection order. `main` alone commits the primary and excludes all automatic party/universe stages; a concrete requested stage absent from the selection records a validation attempt error; unknown or duplicate stage names reject at payload validation. R3 response targets must be primary reply rows (`reply`/`continue`/empty phase, assistant, no origin/member; party/universe/greeting rows reject); R3 keeps the primary and anchors party slots to its actual position (moves survive). R5 empty-tail generation requires the primary stage; `/party` on an empty tail is refused with `generate_required` and never writes party rows without a primary.
- **R1** select/swipe an existing candidate (non-destructive; debounced write)
- **R2** regenerate primary from boundary
- **R3** regenerate party block (primary kept; members and followup rerun; `/party/generate` alias)
- **R4** regenerate whole turn from boundary
- **R5** generate responses for an empty tail (no delete)
- **R6** delete one response or candidate ("self-regenerate" = R6 then R1)

## Invariants

- No rendered message without a row; the same row never appears twice (dedupe by id on merge/snapshot).
- Overlay scope is always re-derived; membership is never stored as id lists.
- One overlay writer: commit, debounced selection flush, edit, delete, and move serialize through the chat owner; selection flushes on seal/stop/new generation/close and before any conflicting mutation; dirty-selection flush publishes only after session release (no-op flush publishes nothing; callers publish pending changes once).
- Streams, jobs, and clients never own canonical chat state.
- A candidate never becomes a row unless selected; unchosen candidates are never persisted.
- History positions have one allocator; image rows allocate through `NextHistoryPositionTx`/`PositionOccupiedTx` inside a held chat transaction, and every registered position source participates in allocation maxima and occupancy conflicts: row insert/move/stage conflicts return 409 `{position, existing_row}` for chat rows or `{position, existing_source}` for other sources.
- Preview party/universe scopes reuse the connection precedence resolver and propagate its typed `not_configured`/`validation` errors; a missing profile default blocks with explicit error (no silent substitute).

## Failure modes

- Process exit during a regenerate -> the restore does not run and the deleted rows stay deleted.
- Two text jobs admitted -> 409 naming the live job; client disables or marks the affordance.
- Delete ordering -> chat DB files remove before profile registry CAS delete; pre-CAS `DeleteChat` hooks run between them; `DeleteChatTx` hooks run inside the profile delete transaction after CAS matches (a hook error rolls back the registry row, emits no `scope_removed`, and stays retryable); registry Update/Delete serialize; profile CAS failure returns typed 409, leaves a retryable registry row (missing-files retry completes), and publishes no delete change; `ChangeDeleted` publishes only after the profile delete completes; `AfterDeleteChat` hooks are notification-only after publish.
- Selection flush racing edit/delete -> prevented by serialization; a selection is stale, and dropped, when the row is gone or its text is no longer one of the stage's candidates (a summary, compression, or move only changes the revision).
- Debounce flush failure is silent and non-destructive: dirty selections stay dirty and retry on the next flush path (BeginLiveAction/ReserveStage/FlushSelections/Close).
- Provider error -> attempt event; no row marked failed; retry policy is owned by generation.
- Process restart -> live overlay/candidates lost; history stays valid; trailing reservations disappear.
- Stale client snapshot -> resync replaces in-flight candidates/placeholders; never merge them.

## Future hooks

- **D-116 same-group continuation:** extend the current tail group instead of appending a new row; same overlay/commit seam.
- **D-134** image textgen prefix reuse; **D-113** image delivery; **D-083** stored-request replay.
- **D-112** view transform never touches chat rows; it transforms prompt/display views.
