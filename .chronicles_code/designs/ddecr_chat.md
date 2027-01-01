---
id: ddecr_chat
kind: design
---
# Chat, replies, generation and commands

## Chat and turn flow <!-- id: ddecr_chat.1 -->

**Purpose.** A chat records settled messages as an ordered log and models LLM exchanges as *turns*: a boundary row plus everything generated after it. One turn model and one write path serve send, regenerate, continue, party rounds, branching, edits, deletes, and moves.

refs: server/internal/chat/

### LLM chat loop <!-- id: ddecr_chat.2 -->

- **Read:** opening a chat loads the newest rows and images plus active/queued actions, and active jobs in one state snapshot (`ChatStateResponse`); each row carries its reply variants (`variants`, `variant_index`); rows derive turns by boundary; the live tail is a transient overlay from active jobs; older history and images page in (`GET /chats/{id}/rows` defaults to `history.older_turns`, profile default 100, clamped 1..200; explicit `?limit` wins then clamps); pending is derived from active live actions/jobs, never persisted as generation state on rows.
- **Send:** a send action enters the chat action queue (streaming.md (ddecr_chat.18)); when it runs it pulls the prompt payload for its shape (history + lore + instructions + the new user text as `main`), dispatches via `provider.OpenChat`, then `chat.Manager.BeginSend` atomically writes the `user` boundary (role `user`, origin empty, no meta phase) and reserves `main` at `MainPositionAfter(boundary.Position)` (failure writes nothing) after dispatch and before the first delta; `start` then boundary `commit` precede deltas. Deltas pass the stream gate into the reserved stage; the visible assistant row commits at its reserved position with `meta.job_id`. Party members and the universe reaction run as later stages of the same action (party.md (ddecr_party.1)); generated commands run after commit.
- **Live:** streaming text is provisional; on `commit` the canonical row replaces it. Stop or failure commits the text written so far with no marker.
- **Create:** `POST /chats` takes the universe, scenario, connection, promptbook and lorebook refs, who the user plays (`user_character_id`: absent = the persona of the profile, empty = none), and what joins from the start: `party_character_ids` (library characters), `universe_characters` (keys of characters bundled with the universe; absent = the default of the card, `[]` = none), and `universe_lorebook` (absent = the default of the card). The party is made before the greeting is written, so `{{user}}` in it is the picked persona. The refs are checked before a bundled character is copied into the library.
- **Mutate:** select another variant of a reply (R1, non-destructive, last turn only; `POST /chats/{id}/rows/{rowID}/variants/select`), regenerate (destructive from target, asked party replies of that turn excepted; the new reply keeps the replaced texts as variants), write a new version of one party member's reply in place, continue (extend the tail reply as a new variant; after a party or universe tail, append a row), edit in place, delete a row, a range or everything after a message, move, branch (new chat from a prefix), remove one variant (R6; `POST /chats/{id}/rows/{rowID}/variants/remove`) or a response row, or regenerate a party block/universe reaction. Variant select/remove are row edits: they carry the row's expected revision, write at once, return the updated row, and never delete or cascade rows. Each mutation is one owner-guarded transaction; conflicts return 409 naming the live job.
- **Recover:** reconnect/resync replaces state from the state snapshot and resumes active job streams; rows are the only source of truth, never stream text or client cache. The snapshot is read again when a job ended while it was being read, so a finished reply is in its rows or its job is still listed, never neither.

### Core concepts <!-- id: ddecr_chat.3 -->

- **Row:** a settled message in the chat log. Identity is the row id; order is `(position, id)`. A rendered message always has a row; no row is rendered twice. Edits update the row in place (refresh search index, clear compression/summary, mark dependent artifacts stale); they never regenerate.
- **Turn:** one narrative movement = a boundary plus all rows ordered after it until the next boundary. Turn numbers are derived from boundary count; there is no turn column.
- **Boundary:** a `user` row or a greeting row. A greeting is a prefilled boundary; its variants live in chat settings (`greetings` + `greeting_index`) as authored text, not in the log; the row holds the selected greeting with its macros expanded from the current roster and universe name (unavailable names stay literal). A roster change re-expands an unedited opener while it is the only row (`RefreshGreetingTx`, in the roster transaction). Only the current scenario's newest greeting is variant-selectable, and only while its turn is the last one: a later `greeting_index` change is refused and an edited `greetings` list leaves the row alone; older greeting rows are sealed; greetings are never regenerate targets. Settings patches edit the newest greeting row when resulting greetings are non-empty (creating it if absent) and leave it untouched when cleared. Scenario switch: an empty log gets the selected opener as its opening row; a started story appends the selected opener as a new boundary/turn; an existing tail greeting is replaced, never stacked.
- **Current turn (tail):** the rows after the last boundary plus the reserved positions of running stages (in memory). It never contains a `user` row. Membership is derived from `(position, id)` each time, so deletes and moves need no bookkeeping. Server-authoritative; clients mirror it.
- **Stage:** a generation phase inside a turn: primary assistant (`main`), one per party member (`party:<memberId>`), grouped party (`party:group`), and universe reaction (`universe:<n>`). User and primary messages open/advance a turn; party and reaction stages never open one; roster, triggers, response modes, and positions live in party.md (ddecr_party.1).
- **Variant:** one alternative text of a reply. Variants live on the reply's row (`variants_json`, `variant_index`), so they survive a restart and follow delete, move, and branch without bookkeeping. The list is empty while a reply has a single text; otherwise `variants[variant_index]` equals the row text. Beside the text only its marks are kept per variant (`TextMarks`: expression, choices, `cut_off` for a text that a length limit ended); they belong to the exact text, so an edit or a continue sheds them. Prompts, search, compression, and the prefix read the row text and never see the other variants. No variant table, no turn counter.
- **Row metadata:** `meta.phase` (`reply|party|universe|continue|greeting`) and `origin` (content-source marker: greeting/party/universe; empty for user/reply/continue) drive badges and provenance; `meta.asked` marks a party reply the user asked for by name, which a regenerate of its turn keeps; `meta.renames` holds the lines about new names of members that follow the message (party.md (ddecr_party.1)); `meta.job_id` correlates rows to jobs. Phase is never `origin`.
- **Rows no prompt reads:** system/meta rows (except greetings) are chat data: stored/searchable, never prompt history, messages, or progress. A message with `meta.hidden` (`PUT /chats/{id}/rows/{rowID}/hidden`, reversible) stays a message, searchable and readable aloud, but `PromptSource` and the compression scan leave it out, so no call sees it: replies, party, reactions, choices, recall, summaries, drafts, image prompts. Edit, variant changes, move, branch, and export keep the flag. A hidden tail cannot be continued. The prefix cache treats the change like an edit.
- **List preview:** the registry row of a chat carries what a chat list shows without opening the chat: `active_at` (last change of a message) and `preview` (universe, scenario, cast, last author and text, number of turns without an opening greeting, which is turn 0). It is a projection of the chat database: a change marks it old, and the next list reads it again; a chat that cannot be read keeps its old one.
- **Lorebooks:** a chat has one lorebook of its own (`GET /chats/{id}/lorebook`, entries under `/lorebook/entries`), kept in the chat's database from the start. `toggles.lorebook` turns the whole of it (`chat`) or the lorebook of the universe (`universe`) off; a missing key is on. A lorebook that is off sends nothing, its starred entries included, and a change rebuilds the prompt once with the next message. The description and instructions of the universe have no such switch. The `universe` choice is stored at creation, belongs to the chat, and stays when its universe is changed. For single entries of the universe (`card:<entry id>`) of attached library books (`book:<entry id>`) and of party members (`character:<character id>:<entry id>`), `toggles.lore_entries` turns one on or off for this chat (a missing key is as the lorebook says, so a chat can also turn on an entry that is off there), and `lorebook.changes` holds what the chat says differently: `{name, book, base, spec?, removed?}`, where `spec` is a JSON merge patch (null takes a field out) and `base` the entry as it was. The lorebook itself never changes. The rules (ddecr_prompting.49) say what follows when the source changes. Entries of the chat's own lorebook have their own switch.
- **Starred entries** (no fixed cap; no second content store): a star names an entry of the chat, of its universe or of an attached library book, and is a link only. Starring, unstarring and ordering never write to the entry; the priority of an entry decides its place in the prompt, and the order of the stars settles equal ones. Creating a note without an entry makes one in the chat's lorebook, transient, ignore-budget and every-turn, with the next priority from 2000 up; `character_id` says which party member it is about. The client may choose the id of a new note, so one sent again is a conflict with the first instead of a copy; without a title it is named `Note`, `Note 2`, and so on. `DELETE` takes the star away and leaves the entry; `with_entry` deletes an entry of the chat with it. A star whose entry is gone resolves `missing` (remove-only).
- **Card extension data (extension store):** tracked state owned by the extension manager, keyed `(ext_uid, namespace, entry)` in the chat DB and injected as current-state volatile tail prompt data ([extensions.md](../../server/docs/extensions.md)); never chat rows/history.
- **Search:** full-text search over committed rows (chat scope and profile-wide across chats); the chat owner maintains the index in the same transaction as row writes; reads never mutate state or enter prompts.
  - Query: hits rank by FTS5 `bm25()` within a chat (ties by position, id) and carry `snippet` runs `{text, match}`.
  - Empty query: browses rows newest first; `next_cursor` (opaque, passed back as `cursor`) is present while older rows remain.
  - Profile-wide: results group by chat (`updated_at` descending, then id); scores from separate per-chat indexes are not compared. A chat updated between browse pages is not revisited, except that the cursor's own chat finishes first.
  - `limit` defaults to 50, max 100.

### Ownership <!-- id: ddecr_chat.4 -->

| Concern | Owner | Rule |
|---|---|---|
| Log rows, positions, edits, deletes, moves, branch, search | chat manager | sole writer of chat log and history positions; one position allocator for chat rows and image rows; tx helpers `ValidateBoundaryRowTx`/`LatestBoundaryRowIDTx` are the only boundary-row checks |
| Turn scope, variants, stage reservations | chat manager | turn scope is derived; variants are row columns behind the one row text writer; reservations are in memory |
| Generation coordination, reply pipeline, settlement, stop | generation manager (reply pipeline implements `chat.StageRunner`) | calls chat stage/allocator primitives; generated commands execute post-commit through the command registry; never holds the chat lock across provider I/O; chat rows/actions publish after session release |
| Stream projections | generation manager + HTTP streaming | projections of turn state, never canonical |

### Turn rules <!-- id: ddecr_chat.5 -->

- **Write order:** a send payload carries the new user text as `main`. Provider dispatch happens first; the user row is written before the first delta (sealing the prior turn); `start` follows the row. Regenerate sends turn refs, not text.
- **Main slot:** exactly one `main` payload slot: `MainText` (new text), `MainTurnRefs` (referenced rows become main; referenced rows and everything after are stripped from prompt history to avoid duplication), or `MainContinue` (non-stripping continuation of the current tail). Prefix reuse keys on the main ref.
- **Settle:** on completion the final provider text is authoritative and written to the reserved position; on stop/failure whatever text exists is written and the attempt ends. No partial flag, no stop marker, no persisted generation state. Pending is derived from an active generation; an error is an attempt event cleared by the next attempt.
- **Swipe vs regenerate:** selecting or removing a variant is non-destructive, never cascades, and is accepted only on the last turn (validation error otherwise), because later turns were written after the selected text; the other variants of an earlier turn stay stored, a branch that ends at the reply can select one, and deleting the later turns opens the turn again. Extension records follow the selected variant ([extensions.md](../../server/docs/extensions.md)); removing the selected variant selects its neighbor, and the only text of a reply cannot be removed. An edit replaces the selected variant's text only. Regenerating creates new text and is destructive from the target (rows after it are deleted, except the asked party replies of the target's turn, then the requested stages run and take places before those); each new reply takes over the variants of the target turn's deleted reply by the same speaker (primary, party member, or universe stage) and selects the new text. A `meta.phase=continue` row carries nothing over. Regenerating an older turn deletes later turns too, asked replies included. A regenerate that settles with no committed row (provider failure, cancel before the first token, fully suppressed output) restores the deleted rows with their variants unchanged; their positions stay held against allocation until they settle. The delete copies the rows to `replaced_row` in the same transaction; settling restores or discards them by that one rule and clears the copy; a settlement that failed is finished before anything else adds rows, and a restored row whose position was taken goes right after it. A partial or complete commit keeps the replacement.
- **Continue:** keeps the tail in history (`MainContinue`). A primary reply tail is extended in place: the stage reserves the row's own position and settles the longer text as a new selected variant, so the text it continues stays selectable; the row keeps its id and phase and takes the new `job_id`. Whitespace the model wrote joins the parts; without any, a finished sentence is followed by a new paragraph and an unfinished one by a space. Nothing generated or a failure before text leaves the row untouched; stop keeps the written part. Any other tail (party, universe, system) gets a new assistant row with `meta.phase=continue`. Empty, greeting-only, or user-ended tails are refused with `generate_required`.
- **Draft:** `draft {text?}` writes the user's next message from the scene connection and what the composer holds. The text is the action's `draft` artifact: no row, no commands, no response chain, usage purpose `draft` (streaming.md (ddecr_chat.18), profile (ddecr_prompting.16)). Refused while a text action is live; a text action never waits for it.
- **Mutation guards:** the chat action queue runs one active text action at a time; conflicting text actions or edits/deletes/moves/selects covered by a live generation are refused with 409 naming the live action/job; greeting-affecting chat-settings patches (greetings, greeting_index, universe_id, scenario) are likewise refused while a live action covers the chat; a settings patch checks only the references it changes, so a chat whose scenario, universe, connection, promptbook entry, or lorebook is gone can still save its other settings; a scenario renamed in the editor takes its chats along (libraries (ddecr_library.1)), and one deleted, or renamed in a file, leaves them with a name the card no longer has, which the app shows; range delete may cancel explicitly; cancel is a queued action type. No server auto-cancel.
- **Branch:** copies settings, party roster, favorites/starred refs, chat lorebook, card extension data, rows `(position, id) <= target`, and image rows anchored/positioned within the copied prefix (not those that left the story) plus their media files with compensating copy through chat branch hooks in one transaction; source untouched; a mid-turn cut is a shorter tail, never a broken turn. Chat delete removes DB files, runs pre-CAS `DeleteChat` hooks (owner media), then CAS-deletes the profile registry row; `DeleteChatTx` hooks run inside that profile transaction after the CAS delete matches (`chat:<id>` scope rows cleared via `DeleteScopeTx`, always emitting `scope_removed`), so a hook error rolls back the registry delete retryably; `AfterDeleteChat` hooks run after commit and `ChangeDeleted` publish (ui-state `PublishChanged`).
- **Move:** repositions a row or image; one neighbor computes `+/-PositionGap`, both neighbors require ordered neighbors and use the midpoint; computed positions stay non-negative and within the allocator maximum (moving before a row at position 0 rejects rather than renumbering); turn membership is re-derived from position; anchors survive by id.
- **Delete:** one row, or an inclusive range (`POST /chats/{id}/rows/delete-range`). Deleting a boundary deletes its turn without orphaning or over-deleting. A range stays within one turn unless it ends at the last row of the chat.
- **Going back:** a range that ends at the last row may start anywhere, also inside a turn. It takes the same chat back to the message before it, for a story that went the wrong way; branching is for keeping both. It has to name the chat's last row, so a chat that has grown since the client read it refuses the delete. Stored values that changed with the deleted messages go back, the user's own changes too, newest first ([extensions.md](../../server/docs/extensions.md)), the prompt drops lore and quotes that the deleted messages brought in (prompting-scroll.md (ddecr_prompting.30)), and the new last turn offers its versions again. Settings, party, and lorebooks stay as they are now.
- **Pictures of deleted turns:** a picture goes with the turn it is anchored to, in the same transaction. One still being made refuses the delete (409). A picture whose turn stays, or that belongs to none, is kept.
- **Images and TTS:** separate rows on the shared history position scale, never chat log rows; lore/action output never creates rows.

### Operation catalogue (one primitive, thin entry points) <!-- id: ddecr_chat.6 -->

`regenerate(keepThrough, stages)` deletes rows after `keepThrough` and runs the requested stages (continue, branch, edit, delete, and move share the same writer; party generation is R3 on the current primary; replies asked from named members are added at the tail and delete nothing, and `regenerate {row_id}` alone adds a version to one member's reply and deletes nothing, see party.md (ddecr_party.2)):

- **Explicit stages:** `stages` omitted/empty runs the automatic selection (primary for a boundary target, party/universe for R3/R5); a non-empty list runs only the requested stages. Names: `main`, `party:<memberId>`, `party:group`, `universe:<n>`, plus the alias `party` expanding to every selected party/universe call in selection order. `main` alone commits the primary and excludes all automatic party/universe stages; a concrete requested stage absent from the selection records a validation attempt error; unknown or duplicate stage names reject at payload validation. R3 response targets must be primary reply rows (`reply`/`continue`/empty phase, assistant, no origin/member; party/universe/greeting rows reject); R3 keeps the primary and anchors party slots to its actual position (moves survive). R5 empty-tail generation requires the primary stage; `/party` on an empty tail is refused with `generate_required` and never writes party rows without a primary.
- **Direction:** an optional `direction` string guides the main reply of this one regenerate. It joins the scene final instruction of that call, is never written as a row, and is refused when the requested stages leave out `main`.
- **R1** select/swipe an existing variant (non-destructive, last turn)
- **R2** regenerate primary from boundary
- **R3** regenerate party block (primary kept; members and followup rerun; `/party/generate` alias)
- **R4** regenerate whole turn from boundary
- **R5** generate responses for an empty tail (no delete)
- **R6** delete one response or variant ("self-regenerate" = R6 then R1)

### Invariants <!-- id: ddecr_chat.7 -->

- No rendered message without a row; the same row never appears twice (dedupe by id on merge/snapshot).
- Overlay scope is always re-derived; membership is never stored as id lists.
- One writer: commit, variant select/remove, edit, delete, and move serialize through the chat owner and publish only after session release; a variant change that leaves the text as it was publishes nothing.
- Streams, jobs, and clients never own canonical chat state.
- Unselected variants never reach a prompt, the prefix, search, or a summary.
- Stages take their planned positions; when an image or an asked reply stands before the last of them, all of them share the room before it, in the same order (409 when there is none).
- History positions have one allocator; image rows allocate through `NextHistoryPositionTx`/`PositionOccupiedTx` inside a held chat transaction, and every registered position source participates in allocation maxima and occupancy conflicts: row insert/move/stage conflicts return 409 `{position, existing_row}` for chat rows or `{position, existing_source}` for other sources.
- Preview party/universe scopes reuse the connection precedence resolver and propagate its typed `not_configured`/`validation` errors; a missing profile default blocks with explicit error (no silent substitute).

### Failure modes <!-- id: ddecr_chat.8 -->

- Process exit during a regenerate -> the next open of the chat settles `replaced_row` before anything reads it: the deleted rows return with their variants when no row but asked replies stands after the kept row, and are discarded when a replacement committed.
- Two text jobs admitted -> 409 naming the live job; client disables or marks the affordance.
- Delete ordering -> chat DB files remove before profile registry CAS delete; pre-CAS `DeleteChat` hooks run between them; `DeleteChatTx` hooks run inside the profile delete transaction after CAS matches (a hook error rolls back the registry row, emits no `scope_removed`, and stays retryable); registry Update/Delete serialize; profile CAS failure returns typed 409, leaves a retryable registry row (missing-files retry completes), and publishes no delete change; `ChangeDeleted` publishes only after the profile delete completes; `AfterDeleteChat` hooks are notification-only after publish.
- Variant change racing an edit, delete, or live action -> the row revision or the live-action guard rejects it with 409.
- Provider error -> attempt event; no row marked failed; retry policy is owned by generation. Process restart -> stage reservations disappear; history and variants stay.
- Stale client snapshot -> resync replaces in-flight placeholders; never merge them.

### Future hooks <!-- id: ddecr_chat.9 -->

- **Stored-request replay:** the answer to a resent provider request is shown and never becomes a row.
- **Display rules** change how the shown history looks and never touch chat rows.

## Reply pipeline <!-- id: ddecr_chat.10 -->

**Purpose.** Turn a user text action (send, regenerate, continue, party round) into provider calls and one canonical commit while exposing progress as a stream. One primary stage and one settlement path serve every text entry; parties add stages, not pipelines.

### Stages and inputs <!-- id: ddecr_chat.11 -->

- Stages: primary (`main`), `party:<memberId>`, `party:group`, `universe:<n>`. Each settles at most one row; party and reaction stages never open a turn. Party roster, triggers, response modes, positions, and parse policy live in party.md (ddecr_party.1).
- A text request resolves to one operation: `reply` (new boundary), `continue`, or `regenerate(keepThrough, stages)`. Party generation maps to R3; `regenerate {row_id}` writes one party member's reply again in its row.
- The prompt manager builds the payload with exactly one `main` slot: `MainText`, `MainTurnRefs` (strips referenced rows from history), or `MainContinue` (keeps tail). The pipeline never assembles prompts.
- The pipeline owns the request token, turn scope, settlement, party phases, and generated commands.

### Pipeline (one primary stage) <!-- id: ddecr_chat.12 -->

1. **Ready gate:** the chat action queue runs one active generation action per owner; validate target/payload shape and admission guards (target lock `(chat, member, turn, type)`; conflicting text action refused 409 naming live action/job; Stop & Send queues one successor text action only after accepted cancel settlement); reserve positions. `start` payload includes job id, operation, ordered stages, reserved targets/positions.
2. **Payload and dispatch:** send pulls the payload with `scroll.Pull` (`Window{ChatID, Surface:user, Grouping: chat scroll.turn_grouping, Profile: scene, ScopeID: main, Main: MainText}`), renders messages, and calls `provider.OpenChat` with pre-delta retry (`throttled{attempt, retry_after, network}` events may precede `start`). After `OpenChat` succeeds, call `chat.Manager.BeginSend`: one owner operation writes the `user` boundary row (role user, origin empty, no meta phase) and atomically reserves `main` at `MainPositionAfter(boundary.Position)`; failure writes nothing. Emit `start`, then boundary `commit`, before any delta. Regenerate/continue let the chat operation delete/reserve and pass `StageRunRequest` (regen uses `MainTurnRefs`, continue uses `MainContinue`). A regenerate that settles with no committed row restores the replaced rows with their variants, also after a process exit (chat.md (ddecr_chat.1)) and emits one `commit` with the restored rows before the terminal event.
3. **Stream:** provider deltas pass one stream gate that withholds incomplete markup (registered action tags, response-rule spans, grouped wrappers), emits exact retraction counts, and treats the final provider response as authoritative. A provider call that finishes without any text is an `upstream` stage error naming the finish reason. Gate output feeds the turn overlay and job stream; coalesce tail deltas ~40 ms server-side and flush before commit/stage terminal/terminal/cancel events; the gate is the only provisional-text source. Provider reasoning chunks bypass the gate and emit raw provisional `reasoning` events for the stage (coalesced ~40 ms with tail writes); reasoning never enters gate transforms, commit rows, history, prompts, or prefix caches.
4. **Commit:** apply final transforms (response regex rules, action-tag extraction, command collection; `<db>` body only when chat settings `actions.toggles.db` is absent or true and not party generation; explicit false disables); visible text persisted by settling the reserved stage (`SettleStage`, phase `reply|continue|party|universe`); a regenerated stage passes the replaced reply's texts along as its prior variants; a continue that extends a reply (`ExtendRowID`, `extend_row_id` in `start`) transforms, streams, and runs commands for the new text only, and its `commit` carries the whole row; a new version of a party reply (`RewriteRowID`, `rewrite_row_id` in `start`) settles into its row the same way, with the new text alone. Empty visible text drops the placeholder with no row; when a length limit caused it (thinking used the whole limit), the stage ends as an error that says so. A committed text that a length limit ended (`provider.OutputCapped`) carries `meta.cut_off`, and the UI offers Continue on it. Commit visible text before executing collected commands/action-tag handlers: handlers run once after commit under the owner ctx via `commands.Registry` (`ContextGenerated`), including on cancel/failure settlement with suppressed visible output; failures never fail the reply. Commands carry the committed row id; a suppressed output carries none (actions.md (ddecr_chat.34)).
5. **Response id and hints:** only `Pull` returns cache hints (`PromptCacheKey`/`PreviousResponseID`); pass them through the provider request. After the provider call returns a non-empty response id, call `scroll.Engine.RecordResponse(key, responseID)` for the entry that produced it (`key` from `scroll.ResolveEntryKey`), never sharing across scope IDs; a continue that extends a reply records none, because the provider's chain holds two messages where the chat has one; entity/guided non-chat calls record nothing in chat entries.
6. **Party and reaction phases (party.md (ddecr_party.1)):** part of the same operation when `party.enabled` effective true (absent enabled; explicit false disables); individual members may stream concurrently and settle in slot order, each member/group commits at its reserved position, then the universe reaction; every stage emits exactly one terminal `done|remove|error` (`error` drops placeholder without separate `remove`); failures never remove the committed main; a stage failure alone leaves job terminal `job_done` with attempt errors.

### Stop, failure, retry <!-- id: ddecr_chat.13 -->

- Guard conflict/duplicate target -> 409 naming the live action/job; queue/limit saturation -> 429.
- **Stop/failure settlement (ordered):** cut the tail from any unclosed response-rule boundary (the stream hid it; nothing left means no row, so a regenerate restores) -> final transforms -> `SettleStage` commit rows (partial text at reserved position; empty placeholder drops; publish after session release) -> stage terminal events (commit/stage terminal clears provisional text and reasoning) -> response-id `RecordResponse` -> generated commands/action-tag handlers (once, owner ctx; errors recorded) -> append terminal job event (`job_done`/`cancelled`/`error`) -> release live action (`chat.ReleaseLiveAction`) -> scheduler may start queued successor. Cancel is a queue control action: running cancel signals ctx and settles; queued cancel writes nothing; cancel with no live action is idempotent success; late deltas/reasoning after terminal dropped. A cancel applied after a job produced a successful result never relabels it cancelled (terminal outcome follows the winning committed/result state); a canceled/failed main commit failure emits exactly one error stage terminal + attempt error; canceled/failed party phases still apply committed-row side effects (presence/last-spoke) and unmatched-section attempt errors. Stop & Send = cancel then send waiting for settlement.
- Provider retry happens only before the first delta (bounded by `generation.adaptive.max_attempts` / `max_retry_wait_secs`, owned by generation); `throttled` events carry attempt, retry-after, and network flag. `OpenChat` returns only after status/stream validation before any delta; errors after first delta are terminal failures and never retried.
- The pipeline never holds the per-chat lock across provider or stream waits; it takes the lock per state transition and commit.

### Streaming view (contract in ddecr_chat, under streaming) <!-- id: ddecr_chat.14 -->

- One ordered event sequence per job/turn starting at job start (no `queued` event): optional `throttled` -> `start` -> boundary/row `commit`/deltas/retractions -> stage terminal -> committed rows/artifacts -> `job_done | cancelled | error`. An action cancelled/errored before job start gets a minimal log containing only its terminal event.
- Tail deltas are coalesced (~40 ms) before stream and client-mirror writes; flush before commit, stage terminal events, terminal events, and cancel.
- Provider reasoning emits provisional `reasoning` events per stage (raw chunks, per-stage sequence independent of `delta`, snapshot `reasoning` map); coalesced/flushed like deltas, cleared on commit/stage terminal and cancel settlement, dropped after terminal, and never committed or replayed in terminal snapshots.
- On commit the canonical row replaces provisional text; clients dedupe by row id.
- `id:` frames and `Last-Event-ID` resume belong to the HTTP streaming layer through one shared SSE framing helper; the pipeline exposes an append-only per-job event log with monotonic sequence.

### Invariants <!-- id: ddecr_chat.15 -->

- One primary stage, one admission path, one settlement path for all text operations.
- Commit is the only source of truth; the stream layer never holds canonical state.
- Stop/failure never marks rows; pending is derived from active generation; no generation state is persisted.
- Every started stage ends in exactly one terminal event (`done`, `remove`, or `error`).
- Suppressed commands and lore/action output never create rows.
- Reasoning is provisional raw provider state: never gate-processed, committed, prompted, cached, or persisted.
- Jobs own execution lifetime; subscriber disconnect never cancels, cancellation is explicit.

### Failure modes <!-- id: ddecr_chat.16 -->

- Gate drift -> the final provider response overwrites tentative text on commit; retractions use exact rune counts.
- Commit failure -> job error event; no partial row; reserved placeholders are dropped on next derive.
- Live target conflict -> 409 with live job id; client hides or disables the affordance.
- Party member failure -> member stage error is an attempt event; other stages follow turn rules; no synthetic boundary.

### Future hooks <!-- id: ddecr_chat.17 -->

- **Stored-request replay:** resend a captured provider request through the provider layer's raw-body seam without persisting.

## Streaming contract (queued actions + modern HTTP streaming) <!-- id: ddecr_chat.18 -->

**Purpose.** One protocol for every LLM operation: operations are submitted as queued actions to their owner's action queue, each action that runs work exposes one resumable SSE stream (ids, snapshots, canonical commits), and cancellation is a control action on the same queue rather than a side route.

### Owner queues and action submission <!-- id: ddecr_chat.19 -->

- **Shared action envelope:** `{idempotencyKey, owner, type, payload, group/seq, state}`. The UI outbox and the server owner queue are the same generic queued-message idea on both sides: the client queues intents per owner in order and drains them; the server queue is authoritative for ordering, idempotency, and execution. Cancel is simply another action type.
- **Two identifiers:** the message key (`Idempotency-Key`, unique per action -> dedupe/replay) and the owner/group identity plus target guards -> ordering and mutual exclusion (one active generation action per owner). Queue existence/state is observable through action/job state (`queued|running|done|cancelled|error`) and the state snapshot.
- **Owners:** `chat:<id>`, `character:<id>`, `universe:<id>`, `guided` (profile scope). One ordered action queue per owner. Registered action routes: `/chats/{id}/actions`, `/characters/{id}/actions`, `/universes/{id}/actions`, `/guided/actions`; entity `image.generate`/`cancel` actions run on character and universe owner queues.
- **Submit:** `POST /<owner>/actions` with required `Idempotency-Key` (the HTTP edge passes the header through unchanged; admission in `generation/manager.go` trims it and enforces non-empty <=128 bytes as a typed validation -> 400) and strict JSON `{type, payload}`; duplicate key returns/attaches same action/job (different body/owner -> 409 `idempotency_conflict`). Body hash = sha256 of canonical JSON of `{owner_kind, owner_id, type, payload}`. Dedicated convenience routes are optional sugar over the same queue, never a second path.
  - Chat actions: `send {text}`, `regenerate {keepThrough?, stages?, direction?}` or `regenerate {row_id}` (a new version of one party member's reply; takes no other field), `continue {}`, `party {member_ids?}` (with members: they reply now, party.md (ddecr_party.1)), `speech {row_id}`, `draft {text?}` (artifact `{kind: "draft", row: {text}}`), `image {mode: scene|focus|raw, prompt?, negative?, focus?, width?, height?, seed?, steps?, cfg?, connection_id?, anchor_turn_id?, variant_of?, snapshot?}`, `image.regenerate {image_id, in_place?, overrides?, snapshot?}`, `cancel {action_id?}` (admission writes the server-resolved `snapshot`).
  - Entity actions: `image.generate` (character/universe owners, bundled characters by `<universe id>.<key>`; optional `tags` for the new gallery picture, refused on chat images; optional server-written admission `snapshot`), `cancel {action_id?}`. Guided actions: `card {kind, brief, template?, schema?, connection_id?, context?}`, `speech.preview {connection_id, voice?, text?}` (speech (ddecr_media.46)), `cancel {action_id?}`.
  - `Accept: text/event-stream` streams that action's job (or immediate result) once it starts; without it the response is `202 {action}` (`ActionResponse`: id, type, state, job id when started). Action submission only starts/steers work; no cancel route.
  - Read-only job endpoints remain: `GET /jobs/{jobID}` (`JobResponse`), `GET /jobs/{jobID}/events` (read-only attach/resume stream; `Last-Event-ID`), `GET /chats/{id}/state` (`ChatStateResponse` resync snapshot including newest image page, active/queued actions, running job views only; queued work appears in `actions`, never as empty-id job placeholders).
- **Queue semantics:** per owner, generation actions execute one at a time in submission order; `speech`, `music`, `draft` and a chat's pictures (`image`, `image.regenerate`) each run in a side lane of the same owner, so a reply never waits for them; a picture asked for while a text action is queued or running starts after it, because it shows that reply, and a newer message does not wait for the picture; `reword` has a side lane that waits while a text action is queued or running, and a new text action cancels it, queued ones too. A `cancel` action is a control action applied immediately to the owner's action named by `action_id` (queued or running; a finished or unknown id is a no-op success, an empty one is a 400), or without it to the oldest live action (side lanes last): idempotent; a queued job cancels writing nothing; a running job settles through its owning pipeline. Queued actions behind a cancel start after the active action reaches its terminal state. A generation action that would violate a guard (target covered by a live generation, conflicting live text action) is refused with 409 naming the live action/job; nothing is auto-cancelled. **Stop & Send** enqueues `cancel` then `send` in order; the server starts the send after cancel settlement (no client wait/timeout race).
- **Idempotency:** every action submission carries a client-stable `Idempotency-Key`; duplicate submission returns or attaches to the same action/job. Durable records persist keys and terminal outcomes across restarts (bounded TTL; removed with the chat; profile reset and entity delete remove matching `owner_action` rows); non-terminal durable actions from a prior process become terminal `error` `{code:"job_lost"}` on space open. Same key with a different body -> 409 `idempotency_conflict`. Completed replay within TTL emits `snapshot` plus terminal. Action payload validation (including `party.enabled` gating and `ValidateAction`) runs at admission after replay resolution (malformed idempotency key and non-object payload shape first; invalid payload 400 before any action row; replays skip validation and owner-existence/type-specific checks).

refs: server/internal/generation/manager.go

### SSE framing and sequence <!-- id: ddecr_chat.20 -->

- One shared SSE framing helper in `internal/httpapi` (`sseWriter`) owns headers, frame formatting, heartbeats, and flushes for action/job streams and the ui-state feed (ui-state uses the data-only frame shape, no event name); write timeout disabled for streams.
- Response headers: `text/event-stream`, `no-cache`, `X-Accel-Buffering: no`; heartbeat comment `: ping` every 15s (never advances `seq`); frames `id: <seq>\n` + `event: <name>\n` + `data: <single-line JSON>\n\n`. `seq` is per job/action, monotonic from 1; `id:`/`Last-Event-ID` use it.
- Pre-header failures (auth, validation, conflict, unknown/lost job) use the normal JSON error envelope with status codes (lost/unknown job -> 410 `job_lost` before headers). Failures after headers emit an `error` event followed by the terminal event; a transport/stream failure while pumping emits an error event and then a terminal `error` event with monotonic ids.

refs: server/internal/httpapi/

### Event families <!-- id: ddecr_chat.21 -->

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

### Resume and cancellation <!-- id: ddecr_chat.22 -->

- A dropped connection never cancels: the action/job continues. The initiator re-submits the same action (same `Idempotency-Key` and body) with `Last-Event-ID: <seq>`, or any client attaches with `GET /jobs/{jobID}/events` and `Last-Event-ID: <seq>`. Events after the cursor are replayed while retained; gap or terminal -> `snapshot` (plus terminal when applicable; snapshot replaces job-local state including the per-stage reasoning map). A job lost to server restart returns a typed `job_lost` error before headers; the client resyncs from `GET /chats/{id}/state`.
- Cancellation is an action: `{type:"cancel", payload:{action_id?}}` submitted to the same owner action route. A client Stop aborts the local read (AbortController) and enqueues `cancel` with the id of the action it shows, so other work ahead in the queue is not stopped instead; a plain transport abort only detaches. Cancel is idempotent; with no live action it is a no-op success; a queued action that never starts writes nothing; a running action settles (prefix commit, placeholders dropped, terminal events) before the next queued action runs.
- Streams are projections of job/action state; they never own canonical state.

### Resync (replacing the chat-wide sync stream) <!-- id: ddecr_chat.23 -->

- No chat-wide event stream exists. `GET /chats/{id}/state` returns one consistent snapshot: chat registry row, chat settings, newest page of chat rows ordered by `(position, id)` (with derived boundaries/turn ordinals), newest page of image rows, active/queued actions, and running job views (queued work appears only in `actions`; job views always carry fetchable job ids). Older history/images page through REST.
- Snapshots are always available as a baseline: any client can ignore deltas and rebuild from `GET /chats/{id}/state` (or record reads) at any time. SSE events/deltas are an optimization over the same REST/SSE operations, materialized once per client origin by its sync layer (never a per-window requirement).
- Events are mutation notifications and a resume transport, not a stored view log: clients materialize current documents (rows, live turn document, job/artifacts) from snapshots plus applied events; once a reply commits, canonical rows replace the provisional document and no delta history is kept.
- Multi-window consistency is a client concern (e.g. one shared client sync host per origin); other clients resync on focus/reconnect or observe their own action/job streams.
- A missed event or `snapshot` gap is resolved by the snapshot event or state read; state is never reconstructed from text deltas.

### Invariants <!-- id: ddecr_chat.24 -->

- One ordered action queue per owner; one active generation action at a time, plus one per side lane; every started action/job ends in exactly one terminal event.
- Action submission is the only way to start/steer/cancel LLM work; `cancel` is an action type on the same route (no separate cancel route).
- One ordered event log per action/job; `commit` is canonical; streams never own state; `seq` monotonic and stable across retries.
- Same idempotency key never creates a second action/job/turn across retries, reconnects, or restarts; queued actions behind a cancel start only after settlement.
- Transport loss never cancels; cancellation is explicit and idempotent; delta and reasoning coalescing flush before commit/stage end/terminal/cancel and preserve exact retraction counts.
- Snapshots omit provisional text and reasoning for terminal stages and terminal jobs (rollup clears on commit/stage terminal; the snapshot guard mirrors client reducer semantics).
- Reasoning is provisional live-only state: never in `commit` rows, storage, prompt assembly/prefix cache, regex/action transforms, search, exports, or logs; memory-only with the job event log and dropped after terminal.

### Failure modes <!-- id: ddecr_chat.25 -->

- Guard/conflict -> 409 naming the live action/job before headers (or an error event if streaming); nothing auto-cancelled.
- Cancel with no live action -> idempotent no-op success; cancel race -> the terminal event reflects the winning transactional state; late deltas/reasoning after terminal are dropped.
- Subscriber lag past retention -> `snapshot` (replace, never merge); job lost to restart -> `job_lost`, resync via state snapshot.
- Provider failure -> terminal `error` (or stage error then terminal); committed rows remain canonical.
- Stream write failure -> subscriber detached; action/job continues; client resumes with cursor.

### Future hooks <!-- id: ddecr_chat.26 -->

- **Stored-request replay:** non-persisting action/job using the same stream shape.
- New operations reuse the owner action + stream shape.

## Generation, jobs, and streaming <!-- id: ddecr_chat.27 -->

**Purpose.** Run provider work (text turns, party and followup stages, images, entity images, guided, speech (ddecr_media.46)) as server-owned jobs with owner action queues, concurrency limits, retries, cancellation, and resumable event streams. One action stream contract serves every async operation.

refs: server/internal/autolimit/, server/internal/generation/, server/internal/notify/

### Action queue and job model <!-- id: ddecr_chat.28 -->

- **Actions** are submitted to the owner's FIFO queue (streaming.md (ddecr_chat.18)): chat `send`, `regenerate`, `continue`, `party`, `image`, `image.regenerate`, `speech`, `draft`, `reword`, `cancel`; entity `image.generate`, `cancel`; profile-wide (`guided` owner) `card`, `speech.preview`, `cancel`. Actions are idempotent (key + body hash) and durable records keep terminal outcomes across restarts.
- Per owner, generation actions execute one at a time in order; `cancel` is applied immediately to the action it names (`action_id`), else to the oldest live one, side lanes last; `speech` (with `speech.preview`), `music`, `draft` and a chat's pictures each run in a side lane beside the others, and `reword` in one that waits for the turn and gives way to the next (rewording.md (ddecr_chat.40)); queued actions behind a cancel start after settlement. A guard conflict refuses the action with 409 naming the live action/job.
- A **job** is the async work created when an action starts: id, kind, priority, state, owner, target lock, event log. Kinds: `reply`, `continue`, `regenerate` (party/followup are stages, not kinds; a `party` action is `regenerate`, or `reply` when it names members), `image`, `entity_image`, `guided`, `tts`, `music`, `draft`, `reword`.
- States: `queued -> running -> done | cancelled | error`; terminal events `job_done`, `cancelled`, `error`. Queue existence/state is observable through job/action views and the state snapshot; a vanished action is no longer queued. State snapshot `jobs` carries running in-memory job views only (queued work appears in `actions`; no empty-id synthetic queued jobs).
- Job state is in memory per profile; a restart loses queued/running jobs (interrupted image rows marked error `job_lost`); on space open (`generation.New`) non-terminal `owner_action` rows and non-terminal `chat_action` rows for registered chats become terminal `state=error` outcome `{code:"job_lost"}` (missing/locked chat files skipped without materializing; no auto-resume); clients reconcile from state snapshot/action replay. Unknown/lost job id returns 410 `job_lost` before stream headers.
- Action payload validation: generation transport checks owner action type (`card`/`cancel`) and object payload; full type-specific validation is `Options.ValidateAction` composed in space (images/entity-image -> `images.Manager.ValidateAction`; guided card -> `guided.Manager.ValidateAction` strict payload, registry kind membership, template/schema resolution, connection, fit). It runs under `opMu` after replay resolution and before guards/insert; idempotent replays skip validation; profile reset/entity delete remove matching `owner_action` rows via generation profile-tx methods.
- Correlation: rows created by a job carry `meta.job_id`; the job view exposes `turn_id`/`image_id`/`request_id`/state/phase/error/code/retry fields. Text `send` writes its boundary+main reservation atomically via `chat.Manager.BeginSend` only after successful provider `OpenChat` dispatch, before first delta and `start`; boundary/ops `start` events and protocol frames share one HTTP SSE framing helper.
- Event log starts at job start (no `queued` event); pre-start terminal actions log a minimal terminal event. `throttled` may precede `start`; commits precede dependent events; `job_done` follows all stage/commit/artifact events; snapshot/replay/terminal idempotent.

### Scheduling and limits <!-- id: ddecr_chat.29 -->

- One scheduler per profile with a priority queue across jobs: text > tts > image > music, FIFO by creation time then id.
- Job admission (after the action starts) requires: free target lock `(chat, member, turn, type)`, API slot capacity, connection slot capacity, pool memory. Concurrency is bounded by the user's API max concurrency (counted over every connection of that API), the connection's own max concurrency, and the adaptive pool, each compared with the calls it covers; `api_slots` and `connection_slots` are optional extra ceilings, off (0) by default. Queue defaults: caps 32 global / 32 per chat. Connection/pool identity comes from the per-job-kind `Options.AdmissionHint` hook resolved in space composition (text falls back to `ConnectionResolver` CallScene; image/entity image use effective image settings plus action override; guided uses request/profile connection resolution); the scheduler enforces connection and pool caps and increments/releases pool active for every provider-calling job kind.
- Pool saturation -> job queued or 429 `queue_full` `{limit, retry_after}` before creating action/job; duplicate text target -> 409 naming live action/job; duplicate non-text target lock matching a queued or running action -> 409 naming the live action/job (admission rejects duplicates among owner queued/running actions; the scheduler never starts a later queued action ahead of an earlier queued action holding the same target lock); Stop & Send is the only queued-successor path for text and starts only after active settlement. Chat live actions register synchronously before the job runs and release after the terminal event/durable write, so REST mutations cannot interleave with startup or settlement; text/operation reads resolve targets over full chat rows, not a bounded newest page.
- Pools key by upstream base URL/account/provider/model (`ProviderIdentityKey` family), track concurrency/cooldown, and own adaptive limits. A new pool starts at `pool_max` (0 = no ceiling of its own). A refusal (429, 503 or 529; no other failure) lowers the limit to the other calls still at the provider, never under `min_concurrency`, so a refused burst settles on the number the provider took; a call refused on its own leaves the limit alone. Every retryable failure pauses the pool for the longer of its cooldown and the provider's Retry-After (capped by `max_retry_wait_secs`); failures during that pause are the same burst and can only extend it. The limit rises by one for every `increment_timer_secs` that passes (the scheduler and waiting calls wake for it) (`generation.adaptive.*`: `min_concurrency`, `pool_max`, `increment_timer_secs`, `initial_cooldown_secs`, `max_cooldown_secs`, `max_retry_wait_secs`, `max_attempts`). One shared `generation.StreamWithPreDeltaRetry` helper (`stream_retry.go`) serves the reply pipeline, the guided executor, and, through `JobHandle.ProviderCall`, calls whose result arrives whole (image generation and the image prompt writer): open-before-delta, retry classification via `provider.ErrorRetry`, bounded `max_attempts`/`max_retry_wait_secs`, `throttled{attempt, retry_after, network}` events, and single pool throttle accounting (pool state mutated once per refusal, the last attempt included, via `NoteThrottle`; cooldown doubles once per burst and decays on success; throttled event sink only records job retry fields, which the next output clears). Post-delta errors are terminal and never retried; provider never retries.
- Calls inside a running reply job (`capacity.go`): one call uses the occupancy the job already holds, moved to the call's connection when that differs (the API slot stays, the old connection is given up before waiting for the new one, so jobs cannot block each other); calls beside it take the same occupancy as auxiliary calls but wait for headroom instead of dropping. Side-by-side calls start in order per connection, so a full connection holds back only its own calls. Every attempt at a call, the first and each retry, enters its pool through `EnterPool` and leaves when it ends, so a call that backs off gives up its place and returns only when the cooldown has passed and the limit has room. A call releases its slot when its stream ends, before settlement. A job that must call another connection (the image prompt writer) does so through `JobHandle.CallOn`, which moves its occupancy there and back.
- Auxiliary lane (non-job provider calls): `Manager.RunAuxiliaryChat(ctx, AuxChatRequest{ChatID, Messages, PromptCacheKey, MaxTokens})` performs one non-stream provider call for the chat's scene connection (resolved through `ConnectionResolver` CallScene) and returns the normalized usage and response id. It shares the same enforcement point as jobs - API slots, API and connection caps, and pool capacity count auxiliary calls while they are in flight, and a job from the moment it passed the limits, before it is registered - but it never queues: it drops with a typed `busy` error when there is no headroom. It creates no action, job, row, event, or chat live action, never registers a live action, never learns throttle state (no `NoteThrottle`/`NoteSuccess`, occupancy only), and never records the response id into scroll. It holds the space pin (`Options.JobHold`) for the call, refuses while the space is closing, and is cancelled by manager close.

refs: server/internal/generation/capacity.go, server/internal/generation/stream_retry.go

### Streams and resumption (contract in ddecr_chat, under streaming) <!-- id: ddecr_chat.30 -->

- Each action that runs a job has one append-only ordered event log with monotonic `seq`, replayable from `Last-Event-ID`, ending in one terminal event. A few minutes after the job ends only the terminal event stays; later readers get a snapshot and that event. A slow subscriber receives a snapshot event and resumes from it.
- Event vocabulary: start, commit, delta/retraction, reasoning, stage terminal, artifact, snapshot, throttled, `job_done`/`cancelled`/`error`; exact names are defined by the streaming contract.
- Reasoning is provisional live-only: `reasoning` events (`{stage, sequence, text}`, per-stage sequence independent of `delta`) and the snapshot `reasoning` map never enter commit rows, storage, prompts/prefix keys, transforms, search, exports, or logs; cleared on commit/stage terminal/cancel settlement, and terminal replay/snapshot carries none.
- Snapshot omission: terminal stages and terminal jobs omit provisional text and reasoning from snapshots, mirroring the rollup clear and client reducer semantics.
- Cancel is a `cancel` action on the owner queue (idempotent; no separate route); transport loss never cancels; resume reattaches by `Last-Event-ID` while the job lives (re-submit the same action with the same key, or any client via the read-only job events stream).
- Idempotency: every action submission carries an idempotency key; replaying the same key attaches/replays the same action/job instead of creating another. Keys cover chat, entity, and guided actions uniformly.
- Tail writes (deltas and reasoning) are coalesced (~40 ms) on the server stream and in the UI mirror; flush before commit, stage end, terminals, and cancel.

### Invariants <!-- id: ddecr_chat.31 -->

- Jobs own execution lifetime; actions and streams attach to jobs, never own them.
- One active generation action per owner, plus one per side lane; one event log per action/job; no second parallel log for the same work.
- Provider calls never run under the per-chat lock; commit is a short locked transaction.
- Cancel is an action, intentional and idempotent: queued cancel writes nothing; running cancel settles through the owning pipeline; queued actions behind cancel wait for settlement.
- Stream replay is deterministic: same sequence id -> same event; snapshot and terminal events are idempotent.
- Jobs are admitted only after all limits are checked in one critical section.

### Failure modes <!-- id: ddecr_chat.32 -->

- A chat or action row deleted while its action waits drops that action from the queue at its next turn to start.
- Queue/limit saturation -> 429; duplicate target -> 409; cancelled before start -> no side effects.
- Retry exhaustion -> error event; the attempt error clears on the next run; no row is marked failed.
- Subscriber ring overflow -> snapshot event; clients replace state, never merge.
- Restart -> in-flight jobs lost; interrupted images marked; non-terminal `owner_action`/registered-chat `chat_action` rows reconciled to `job_lost` on open (missing/locked chat files skipped); clients refetch snapshots and reconcile the outbox.
- Durable terminal action CAS write retried three times (`persistTerminalAction`); persistent failure logs and terminalizes the in-memory job as `error` code `internal` (the durable row reconciles to `job_lost` the next time its owner is used); CAS miss with a removed row (profile reset/entity delete/chat delete) is benign.
- Event log overflow -> snapshot event before gap; resume that cannot be satisfied returns a snapshot plus current state.

### Future hooks <!-- id: ddecr_chat.33 -->

- New guided kinds reuse the same queue, event log, idempotency, cancel.
- Stored-request replay: resend captured provider bodies outside job persistence.

## Commands and actions (fire-and-forget) <!-- id: ddecr_chat.34 -->

**Purpose.** Give a chat deterministic, immediate in-band controls that fit LLM roleplay: user slash commands, quick replies, and commands/actions captured from model output. The regex/command system is the flexible deterministic non-blocking automation mechanism replacing tool calling: a command is parsed and executed once, returns a small visible result, and never becomes a second conversation loop. Provider tool calling is at most an optional future adapter into the same registry, never the primary mechanism.

Commands/action tags are synchronous in-band controls; queued LLM operations (send, regenerate, continue, party, cancel, image, guided) are owner **actions** submitted to the action queue in streaming.md (ddecr_chat.18); `cancel` can name the action to stop (`action_id`). Composer `/image` and `/party` commands submit those actions.

refs: server/internal/commands/, server/internal/quickreply/, server/internal/script/

### Command system <!-- id: ddecr_chat.35 -->

- **One parser/registry** for `/name args`: each command declares name, argument grammar, contexts (composer, generated, rule/action only), gate/permission, handler, and result shape (row change, summary write, job start, message/toast). Unknown commands return a typed user error and never create a row. Aliases resolve in the registry; the registry is the single reservation owner and every registered name and alias (built-ins and custom, including `/store`) cannot be taken by quick replies.
- **Composer commands** (fire-and-forget, immediate feedback):
  - `/db <scope> <target> <entry> [field] <value...>`: generic data command addressing committed records; current executor scope `chat`, target `turn` (committed chat rows; entry selectors `universe|user|party|<member>` owner and `turn|back|role|origin|lastreply`; fields `summary` and `compressed`); other scopes/targets return a typed error until a later owning executor registers them; text bodies keep the 2048-rune command text cap and whitespace normalization; result is a toast/row update; never targets the uncommitted tail. Composer and generated commands share one parser and target/field validation. `compressed <text>` sets what older history sends in place of the message, so a rule can keep a summary the model wrote itself; it must be shorter than the message (companion.md (ddecr_companion.7)). From a card or the model it needs the chat setting `actions.toggles.texts`. `/db ext <ext_uid> <namespace> <entry> get|set|delete ...` is the `/store` command under the generic name: same parser, executor, and caps.
  - `/store <ext_uid> <namespace> <entry> get|delete | set|update|add [--rev <n>] <json>`: card extension record command; an entry name with spaces is a JSON string (`"healing potion"`), and a word that is not a whole one is taken as written; metadata tokens are individually capped at the command text cap while the raw `set` value is bounded by the extension store caps (row/extension/chat caps) and the HTTP request body cap, not the 2048-rune command text cap. Registry parses once and passes the parsed command to the store executor; results are record data plus toast. A command the active card declares with a `target` runs as `/<name> <entry> get|set|delete ...`: the registry binds its `ext_uid` and namespace and continues as `/store` ([extensions.md](../../server/docs/extensions.md)). Registered names always win over declared ones.
  - Registered aliases over the generic data command keep common edits short (`/summary <turnID> <text>` for a row summary); context-aware aliases such as `/lastreply <identity> <text>` are generated/rule-only (never composer). An explicit identity resolves its newest committed reply; `self`/`@` resolves the row committed from the output that carried the command (`ReplyContext.RowID`), and an output with no committed row (suppressed, for example only a `<preplan>`) returns a validation error instead of touching an earlier reply. The same rule rejects relative `/db` turn selectors in a suppressed output; exact turn ids and user rows stay addressable.
  - `/if <condition> :: /<command> [:: /<other command>]`, `/<command> ;; /<command>` for several in order, `/calc <expression>`, and `{{= expression }}` in the arguments of any command (command-expressions.md (ddecr_chat.46)).
  - `/expression [turn=<id>] <name>|none`: the feeling a reply shows (expressions.md (ddecr_media.21)).
  - `/reword [turn=<id>] [<what to change>]`: a second model writes the reply again as another swipe (rewording.md (ddecr_chat.40)).
  - `/background` and `/scene`: the picture behind the messages (backgrounds.md (ddecr_media.29)).
  - `/music`: the music behind the chat (music.md (ddecr_media.38)).
  - `/choices [turn=<id>] <a> | <b>|none`: the answers offered under a reply (choices.md (ddecr_chat.57)).
  - `/image` / `/img` with mode (scene/focus/raw/edit): submits chat owner action type `image` through the production `commands.ActionQueue` (`generation.Manager` adapter wired at space composition; arguments parsed per the action payload grammar); result is `job_start` (`ResultKindJobStart` with `{action_id, job_id, type, state}`), never `not_configured`; variants anchor to the last image/turn. `/party`: submits chat action type `party` (R3 block, no new user row), same result shape and async execution. Both commands accept composer, generated, and rule contexts (response seeds emit `/image`; generated failures are recorded and never fail the reply).
  - `/search [text]`: UI-local chat search; `/roll`: UI-local resolve to text before send.
- **Quick replies** are profile snippets with a unique `/shortcut`, optional category and order; inserting sends text or inserts text at the caret; reserved command names rejected by the command registry (the single reservation owner, including custom commands and aliases). They are not commands unless their text parses as one.
- **Generated commands** come after the committed row in fixed order: commit visible text -> collect/execute commands + action-tag handlers once under owner ctx -> append terminal job event -> release live action. `<db>` action bodies run only when chat settings `actions.toggles.db` is absent (default true) or true, and the operation is not party generation; explicit false disables; response regex rules emit commands (shipped profile seeds `image_tag` -> `/image $1`, `music_tag` -> `/music $1`, `preplan_summary` -> `/lastreply self $1`, and, off, `reword_replies` -> `/reword`; preview never auto-executes commands). Any response regex rule can emit commands, so card/profile rule sets act as a safe declarative extension layer for transforms and simple data commands without model tools. Card extension records mutate through `/store`, `/db ext`, or a command the card declares ([extensions.md](../../server/docs/extensions.md)). Commands execute once, after commit (also when cancel/failure leaves no committed visible text), and failures never fail the reply (recorded in outcome/job view); replay never re-executes. Composer `/db` and generated `/db` share the same parser and target/field validation.
- **Action tags** are the in-band transform layer: a registry of single-tag actions (tag, scope/gate, handler, stream-gate behavior). Registered tags are hidden during streaming by the stream gate, stripped from stored visible text, and their bodies dispatched after streaming; unknown tags stay visible. A tag can pass its body to one command (`<expression>`), and an inline tag left open loses the rest of its line instead of showing, the body of a tail tag left open (`<choices>`) is the rest of the reply, and any other tag left open (`<db>` in a reply that was cut off) takes the rest of the reply with it and runs nothing. Handlers run in deterministic order; errors are collected in reply/attempt metadata. Handlers may contribute prompt blocks only through the contributor contract in prompting-blocks.md (ddecr_prompting.6).
- **Response transforms** run before storage: response regex rewrites raw generated text, collects commands, and supports capture-once and begin/end markers (with both, the first match in each marked part counts, so a reply can ask for two pictures); the final provider response is authoritative and any hidden span already streamed is retracted correctly.

### Ownership <!-- id: ddecr_chat.36 -->

| Concern | Owner | Rule |
|---|---|---|
| Command registry, parser, dispatch, gates, results, reserved names | action/command manager | one registry; sole reservation owner (`Registry.ValidateShortcut`/`ReservedNames`); deterministic order |
| Action tag registry, extraction, stream-gate hiding | action manager + reply stream gate | hidden spans never reach stored text |
| Response regex/command collection | prompting/regex | one compile/eval implementation |
| Command execution against committed data | action manager via owning chat/library manager | committed rows only; never during stream |
| Quick replies data | quick-reply manager | snippets; shortcut validation delegates to command registry (default registry when no hook) |
| UI-local commands (`/search`, `/roll`) | UI command registry | client-side, no server mutation |

### Invariants <!-- id: ddecr_chat.37 -->

- Commands are fire-and-forget: one parse, one execution, one result; no model round-trip, no continuation state, no tool-call protocol.
- Side work never holds up the story: what a command starts (a picture, a voice) is a job of its own beside the chat. The model never waits for its result, and its failure or delay changes no reply.
- Commands never create chat rows unless they are a send; suppressed command/action output creates no row; failures never fail a committed reply.
- Unknown tags stay visible; registered tags never appear in stored visible text; command execution happens after commit and at most once.
- Actions never write chat rows or storage directly; they call the owning manager under the same guards as HTTP callers.
- One parser for generated and composer commands; UI-local commands never mutate server state.

### Failure modes <!-- id: ddecr_chat.38 -->

- Malformed tag body -> handler error recorded; visible text preserved where applicable.
- Unknown/denied/missing command target -> typed command error; the reply or user draft stays valid.
- Stream-gate miss -> the final response pass corrects text before commit and emits retraction counts.
- Duplicate generation -> command executed once after commit; replay never re-executes commands.

### Future hooks <!-- id: ddecr_chat.39 -->

- **New handlers** (trackers, guided generation), handler ordering against built-ins, and streaming tag registration go through the same registry; command expressions (ddecr_chat.46) stay an expression language, not a script engine.
- **Web search and retrieval:** optional tool adapter that dispatches into the command/action handlers; no change to fire-and-forget commands.
- LLM provider tool calling (if added later) is an opt-in optional future adapter mapping tool calls to registered handlers; permissions/gates apply; commands remain usable without it and are never replaced as the mechanism.

## Rewording a reply <!-- id: ddecr_chat.40 -->

**Purpose.** Let a second model write a finished reply again in better words: a fast, smart model tells the story, another one embellishes the prose. Optional; nothing is reworded until a connection is picked. It is built from the ordinary parts: a command, a response regex rule, an action of its own, swipes.

### Model <!-- id: ddecr_chat.41 -->

- **Command:** `/reword [turn=<id>] [<what to change>]`, the newest reply by default, in a rule the reply that carried it. The message menu ("Reword this reply") submits the same action.
- **One call** holds the instruction (`reword.instruction`), what to change this once, and the reply. The rewording model sees no story, so the call is cheap and the chat's cached prompt and response chain are left alone.
- **The original is shown while it streams, then replaced** (the user's choice). It stays as another swipe of the same message. Expression, choices, pictures, background, stored values, COT, and a compressed text that is still shorter go to the new text, since it tells the same events.
- **Every reply:** the shipped response rule `reword_replies`, off, runs `/reword` on each reply of the story, members and world reactions included. An older profile gets it from Settings > Account > Shipped defaults (ddecr_storage.21). A rule that finds a stock phrase instead rewords only the replies that have one.
- **The new text runs nothing:** no commands, tags, or rules, so there is no loop and nothing is applied twice.
- **The story goes first.** A rewording has a side lane (ddecr_chat.18): it waits for the running turn, and a new message, swipe, or continue cancels it. If the story went on or the reply changed meanwhile, the new text is dropped without an error. A free-form party waits for it before the next member speaks.
- **Party:** members and reactions of the same turn answer the original wording.

### Permission <!-- id: ddecr_chat.42 -->

What the user types or clicks, and the rules of the user's own profile, need none. A rule of a card and the model itself need the chat setting `actions.toggles.texts` (off): otherwise an imported card could spend money or change what the model remembers. The same setting covers `/db chat turn <selector> compressed` (companion.md (ddecr_companion.7)).

### Settings <!-- id: ddecr_chat.43 -->

`reword.connection_id` (chat connection, empty = off) and `reword.instruction` (shipped text; editable), both in the profile and never copied into a chat: a change counts at once. The shipped text keeps speech word for word; a direction is told to outrank it, which small models may ignore. Models tried for it are in the online file (ddecr_access.39) and show below the connection.

### Ownership <!-- id: ddecr_chat.44 -->

| Concern | Owner |
|---|---|
| Command grammar, whose rule gave it | `internal/commands`, `Rule.Own` in `internal/regex` |
| Action, call, lane, cancel on a new turn | `internal/generation` (`reword.go`, `scheduler.go`) |
| New variant, what goes with it, permission | `internal/chat` (`reword.go`) |
| "Rewording" sign, menu entry, direction | UI `TurnMessage.vue`, `ChatRowUiHost.vue` |

refs: server/internal/chat/, server/internal/commands/, server/internal/generation/, server/internal/generation/scheduler.go, server/internal/regex/, ui/nuxtui/src/components/chat/ChatRowUiHost.vue, ui/nuxtui/src/components/chat/TurnMessage.vue

### Failure modes <!-- id: ddecr_chat.45 -->

- No connection -> typed `not_configured`; empty or cut off answer, or a provider failure -> the job fails, a toast says so, the reply stays as it is.
- A model that returns the text unchanged, as small ones sometimes do -> no swipe, no message.
- A stopped or failed reply is not reworded by a rule; by hand it can be.
- An earlier turn is refused, as for every swipe.
- A local program that keeps one prompt in memory loses the story's when it also does the rewording, and reads it again with the next message.

## Expressions in commands and instructions <!-- id: ddecr_chat.46 -->

**Purpose.** Give commands arithmetic, comparison, and conditions, so a rule or quick reply can say "take the damage off the hit points" or "only if the door is open". It is an expression language, not a script: imported cards can carry commands, so there are no loops, no assignments, and no way to reach files, the network, or settings. Changes are made only by the commands themselves. The same expressions put stored state into the instructions that follow the history.

refs: server/internal/values/

### Where <!-- id: ddecr_chat.47 -->

- **`{{= expression }}`** in the arguments of any command stands for its result: `/store demo.stats stats hero set {{= with(stats.hero, "hp", stats.hero.hp - 5) }}`.
- **`/if <condition> :: /<command> [:: /<other command>]`** runs the first or the second command. The second may be another `/if`; at most 32 in one command. With neither, the result says "condition not met".
- **`/<command> ;; /<command>`** runs up to 32 commands in order. Each sees what the ones before it changed, all belong to the same message, and the first error ends the chain. After an `/if`, the chain belongs to the branch it stands in, so a command that must always run comes before the `/if`.
- `::` and `;;` between commands stand between spaces and before a `/`; anywhere else they are plain text.
- **`/calc <expression>`** shows a result, in the composer only.
- Expressions work wherever commands run: composer, quick replies, response regex rules, and command tags. They are evaluated when the command runs, after the reply is stored, so a later command of the same reply sees what an earlier one changed.

### In instructions <!-- id: ddecr_chat.48 -->

- `{{= expression }}` works in the text placed after the history: post instructions of cards and scenarios, promptbook entries with `post` placement, and transient lore. Example: `{{= stats.hero.hp < 5 ? "The hero can barely stand." : "" }}`.
- It is computed for every call and never cached, so a changed record costs no prefix. In cached text (instructions, constant lore, examples) it is sent as written and the context preview warns.
- `reply.choices` is the list of choices (ddecr_chat.57) offered since the user last wrote, unless the card has a namespace called `reply`.
- `music.moods` is the list of moods the story may choose music (ddecr_media.38) from, empty while it may not, and `music.now` what plays, unless the card has a namespace called `music`.
- `random` and `roll` are not available: the same state gives the same prompt.
- A failing expression is left out and named in the preview's warnings; the reply is not stopped.

### Values <!-- id: ddecr_chat.49 -->

- Numbers, `"text"` or `'text'`, `true`, `false`, `null`.
- **Extension records** of the chat ([extensions.md](../../server/docs/extensions.md)): `namespace.entry.field` for the active card, or `store["ext_uid"].namespace.entry.field`. Names with spaces or signs go in brackets: `stats["old man"].hp`; lists count from 0. Anything missing is `null`. Records are also where a rule keeps its own variables.
- **Captures** of a response regex rule: `$1`, `$name`. Inside an expression a capture is a value (a number when it reads as one, else a text, `null` when the group matched nothing), with or without quotes around it.
- Macros such as `{{user}}` are filled in as plain text before the command runs; put them in quotes.

### Operators and functions <!-- id: ddecr_chat.50 -->

| Kind | Available |
|---|---|
| Arithmetic | `+ - * / %`; `+` joins when a side is a text |
| Comparison | `== != < <= > >=`; a text that reads as a number equals that number |
| Logic | `&& \|\| !`, `condition ? a : b`; null, false, 0, and empty count as false |
| Numbers | `abs floor ceil round(n, digits) min max clamp(n, low, high) number` |
| Texts and lists | `len lower upper trim contains(where, what)` (ignores case in texts), `join(list)` with `, ` or `join(list, "; ")` between the items |
| Values | `default(value, fallback)`, `with(object, name, value, ...)` (a changed copy), `json(value)` |
| Pictures | `picture(tags)`, `picture(tags, "random")`, `picture(tags, 2)`, `pictures(tags)`, `tags(search, kind)`: see below |
| Chance | `random(from, to)`, `roll("2d6+1")` |

A text result goes into the command as it is; use `json()` where the command expects JSON.

### Finding a picture <!-- id: ddecr_chat.51 -->

`picture("mara, angry, winter")` is the picture that has every word, or `null`. Words stand between commas, or come as a list. A word is a tag, the picture's id, or a character's name (or one word of it) for a picture from that character's gallery. Case, `_` and the mark `expression:` make no difference, and an id comes before a tag that reads the same.

- Where: the galleries of the universe card, the characters in the party, the card's other characters, and the pictures made in this chat, in that order. The word `chat` looks only at the last.
- Which: the first in gallery order, `"random"`, or a position counted from 0. `pictures(...)` is the list of all.
- The result is the text to store: the picture's id, with the name before it for a character's picture (`Mara, angry-2`) and `chat` before one made in the chat (`chat, tavern-1`). A random pick is made once, when the command runs, so it goes back with the reply like any value.
- `tags("mara")` is the list of tags those pictures have, each once, without the words searched for; `tags()` lists all. A kind keeps only the tags with that mark: `tags("mara", "expression")` are Mara's feelings. The marker `generated` is left out.
- `/if picture("tavern") :: ...` asks whether there is one, and `default(picture("tavern, night"), picture("tavern"))` tries a second search.

**Telling the model.** Models get no tags by themselves. A card that wants a choice from what is really there puts a list in a post instruction, which is filled in for every reply and stands after the cached part of the prompt:

    Mara is one of: {{= default(join(tags("Mara")), "calm, angry, afraid") }}.
    Her pictures: {{= join(pictures("Mara"), "; ") }}.

An instruction of a character itself can write `tags("{{self}}")`. An instruction before the story cannot hold expressions, since it is cached.

### Example <!-- id: ddecr_chat.52 -->

A rule that finds `(\d+) damage` in a reply, with this command, lowers the hit points and stops at 0:

    /if stats.hero.hp > 0 :: /store demo.stats stats hero set {{= with(stats.hero, "hp", max(0, stats.hero.hp - $1)) }}

With `"min": 0` on the field, `/store demo.stats stats hero add {"hp": -$1}` does the same ([extensions.md](../../server/docs/extensions.md)). Experience and a level:

    /stat hero add {"xp": $1} ;; /if stats.hero.xp >= 100 :: /stat hero add {"xp": -100, "level": 1, "hp": "++5"}

### Ownership <!-- id: ddecr_chat.53 -->

| Concern | Owner |
|---|---|
| Language, limits, command template syntax | `internal/script` |
| `/if`, `/calc`, when arguments are evaluated | `internal/commands` (`script.go`) |
| Record values | `internal/extensions` (`StoreValues`, `ReadSnapshot`) |
| Pictures and their tags | `internal/pictures` (`script.go`) |
| Expressions in instructions | `internal/scroll` (`state.go`) |
| Captures as values | `internal/regex` (`commandText`) |

refs: server/internal/commands/, server/internal/extensions/, server/internal/pictures/, server/internal/regex/, server/internal/script/, server/internal/scroll/

### Invariants <!-- id: ddecr_chat.54 -->

- One pass: a result is never evaluated again and never becomes a command name or another command.
- Text written by the model cannot change an expression, start one, or add a command or a branch.
- A computed value meets the same schema, size, and permission checks as a typed one.
- Cost is bounded: 4096 bytes per expression, 64 levels, 64 KiB per text, 1 MiB per command.

### Failure modes <!-- id: ddecr_chat.55 -->

- A wrong expression, a division by zero, or arithmetic on `null` is a validation error that names the problem; the command does not run and the reply stays. Use `default(value, 0)` for records that may be missing.
- Reading a record and writing it back are two steps. Commands of one reply run in order; a write from another window in between is lost unless the command passes `--rev`.

### Future hooks <!-- id: ddecr_chat.56 -->

- More names to read, such as the turn number or the present party members.

## Choices <!-- id: ddecr_chat.57 -->

**Purpose.** Offer the user a few answers under the newest reply, as buttons, for choose-your-own-adventure play. Typing any other answer stays possible at all times. Choices use the ordinary loop of tag or regex rule -> command -> stored data -> prompt and display; there is no separate mode.

### Model <!-- id: ddecr_chat.58 -->

- **Choices belong to one reply text**, in `meta.choices` of the chat row. Every variant keeps its own, an edit or a continuation keeps them, and branches and exports carry them. They are not extension records: a "current choices" record would be wrong after a swipe or a regenerate.
- **Writing:** `<choices>` with one choice per line at the end of a reply is a registered action tag (actions.md (ddecr_chat.34)) that runs `/choices` on that reply after its commit. Any response regex rule or card can emit the command instead.
- **Command:** `/choices [turn=<id>] <a> | <b>` (or one per line), `/choices none` to clear; the newest reply by default. List numbers, bullets, and `**` are removed. At most 12 choices of 500 characters, repeats dropped.
- **Reading back:** `reply.choices` in a prompt expression (command-expressions.md (ddecr_chat.46)) is the list offered since the user last wrote, so "the second one" can be understood.
- **Turning on:** the shipped promptbook preset `choices` (post placement) asks the model for the block. Attach it to a chat (Chat settings) or to new chats (Settings > New chats). The shipped Adventure card asks by itself.

### Display <!-- id: ddecr_chat.59 -->

The newest turn shows the choices of its newest reply while nothing is being written and the user has not answered. A button sends the choice as the user's message and leaves the draft alone; the pencil adds it to the message box. Choices are plain text: no markup, commands, or macros run from them.

### Ownership <!-- id: ddecr_chat.60 -->

| Concern | Owner |
|---|---|
| Parsing, the tag, the command | `internal/commands` (`choices.go`) |
| `meta.choices` and its variants, limits | `internal/chat` (`marks.go`) |
| `reply.choices` in prompts | `internal/scroll` (`state.go`) |
| Preset text | `server/defaults/defines/promptbook.jsonc` |
| Buttons | UI `TurnChoices.vue` |

refs: server/defaults/defines/promptbook.jsonc, server/internal/chat/, server/internal/chat/marks.go, server/internal/commands/, server/internal/commands/choices.go, server/internal/scroll/, ui/nuxtui/src/components/chat/TurnChoices.vue

### Invariants <!-- id: ddecr_chat.61 -->

- The block never reaches the client or the stored text, also when the model leaves it open: the rest of the reply is then its body.
- Choices never change text, summaries, or the cached prefix; without the preset, a rule, or a card that asks, a chat has none and pays nothing.
- A choice sends exactly what its button shows.

### Failure modes <!-- id: ddecr_chat.62 -->

- A reply without the block shows no buttons; the user types.
- An empty block does nothing. A suppressed reply (no row) has nothing to set: the command fails, earlier replies stay as they are.

### Future hooks <!-- id: ddecr_chat.63 -->

- Choices for scenario greetings; a hotkey per choice.
