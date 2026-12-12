# Message/turn flow and positioning (D-169) - issue capture and required process

Status: MODEL LOCKED 2026-12-11 (D-169; [ui-integration-lock.md](ui-integration-lock.md) I-24). AMD-1 (M-8 inline mode withdrawn) and AMD-2 (no stop marker) are applied in place below. The flow plan is section 6; the appendix (Turn Lifecycle) is its normative source. Implementation is authorized per vertical phase via [ui-chat-stream.md](ui-chat-stream.md) section 9 together with TR-1..TR-16; no UI-only patch may land against this model, and no consumer plan may redefine scope, swipe grouping, or the boundary rule.

## Reported issue (2026-12-08)

- The user message is not part of the current turn. It never is.
- Current behaviour appends the user message into the current turn being generated instead of opening the next turn.
- Reported for the third time. Earlier attempts applied local edits without addressing the flow, and those were wrong.
- Binding instruction from the reporter: do NOT fix this randomly or piecemeal. This needs a single plan that adjusts the flow and the position of messages together.
- The reporter states they will manually mark up every step of each flow if that is what it takes, because the previous plans were not specific enough. Planning therefore must NOT proceed by guessing the intended ordering.

## What "current turn" currently means (docs claim, code unverified)

These statements are the suspected source of the wrong model and must be re-verified line by line before any design is drafted:

- The reply path "appends the user turn" then builds the payload, and the current turn is "derived from the newest prompt" (`docs/subsystems/chat-reply.md:18-19`).
- The current turn is defined as the newest prompt plus later rows (`docs/subsystems/chat.md:50`).
- Continuation extends the current reply/tail group instead of committing and re-anchoring (`D-116`, `docs/plans/chat-generation.md:11-15`).
- A generated test name asserts the opposite pattern at the store layer: "appends a local user turn after the current tail" (`docs/generated/tests.md:2015`).

The defect, stated in neutral terms: two competing definitions of turn membership coexist - "newest prompt plus later rows" versus "an assistant-produced unit" - so the user's new message can render and stream as a member of the turn that is answering it. The exact code path that produces the observed behaviour is unverified.

## Terminology that must be settled FIRST

Do not write the flow plan until these are answered with one consistent vocabulary; inconsistent terms are why this keeps regressing:

- Message, row, and turn: what is each, and is every row a message?
- Is a turn an (user message, assistant reply) pair, or a single assistant message with its inputs?
- Where does turn index live: a persisted column, a derived grouping, or both? Who writes it?
- Can one turn contain multiple assistant messages (party) and multiple user messages (queued sends)?
- Which rows are payload-only versus UI-visible (lore injection, system, action/tool output, image, TTS, aborted markers)?

## Required deliverable: per-flow step table

One table, no prose summary, one row per step, for every flow. Minimum columns:

`flow | precondition | rows before | step | row written/streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect`

Flow list that must each be marked up (extend if missing):

- first open with a greeting, before any user message exists;
- single user send, then one assistant reply;
- multi-send / send again before the reply arrives;
- party / multi-NPC reply group;
- regeneration of the last reply;
- edit a user message;
- edit an assistant message;
- delete / truncate at a message boundary;
- cut-off continuation of a reply (`D-116`);
- aborted, failed, or retried generation;
- stream disconnect and resume;
- branch create, switch, and compare;
- swipe / variant selection on one message;
- guided mode pre-execution (draft versus created chat);
- action or tool output rows emitted mid-turn;
- image and TTS rows attached to a turn;
- autopilot or scheduled continuation;
- lore/trigger evaluation ordering relative to the user message;
- optimistic local echo of a queued user message (store-level `appends a local user turn after the current tail`).

For each flow the table must state, explicitly: which turn the user message is in, which turn the assistant reply is in, and what the UI anchors the "current turn" highlight to.

## Blocking input requested from the reporter

- The canonical step markup per flow, or approval of a draft table generated from the above.
- The intended answer for each of: regeneration, edit, continuation, and party groups, since those are where "next turn" is ambiguous.
- Whether the "current turn" highlight in the UI should exist at all, or be replaced by explicit message grouping.

## Constraints (captured 2026-12-08; now model rules)

- No spot fix, no single-file patch, no behaviour change without the table.
- Do not change the payload builder and the UI grouping in separate phases; they share the turn definition and will drift again.
- Do not bundle any other item (`D-164`..`D-168`) into this plan.
- Every flow in the table gets a test named after the flow; the table is the traceability artifact.

## Next step (exploration brief)

- Trace the write path for a user send through to persistence: handler, store, turn index assignment, streaming target, and payload assembly.
- Locate every consumer of "current turn" and every place turn membership is recomputed, including the branch and regeneration paths.
- Report the actual current sequencing with file and symbol references so the draft table can be marked up against reality rather than intent.






## Turn Lifecycle, Tail Overlay & Finalization Architecture
General Designs for the proper flow structure

### 1. Core Definitions & Invariants
* **Turn Boundary (`user` message):** Hard delimiter separating turns.
* **`history` (Persisted Store):** Ordered list of all database-persisted messages (`user`, `universe`, `party`). Selected generations sync here, either immediately or via debounced write.
* **`current_turn` (Transient Tail Overlay):** An in-memory volatile pointer bound exclusively to the non-`user` tail messages at the end of `history`.
  * **Invariant 1 (Boundary):** `current_turn` NEVER holds a `user` message.
  * **Invariant 2 (Tail Binding):** `current_turn` always points to the contiguous block of LLM messages after the final `user` message in `history`. If the final message in `history` is a `user` message, `current_turn` state is `pending` (incomplete turn requiring generation/regeneration).
  * **Invariant 3 (Volatile Swipe Buffer & Debounced Sync):** `current_turn` holds transient `swipes[]` alternatives and `swipe_index` in memory so unchosen regenerations never pollute the database. Changing `swipe_index` updates `current_turn` immediately and schedules a **debounced sync** (`x` delay) to overwrite the tail entries in `history`/DB only after swiping settles on the final item. Any pending debounce timer flushes immediately on turn finalization, forced stop, or a new generation trigger.
  * **Slot Structure:** Each swipe entry encapsulates `{ universe_primary, party_responses[], universe_followup }`.

---

### 2. Normal Execution, Forced Stop & Turn Finalization Flow
1. **Implied Acceptance & Turn Finalization (Triggered immediately upon sending a new `user` payload):**
   * Sending a new user message signals **acceptance** of the active `current_turn`.
   * Any pending swipe-sync debounce timer is flushed or cancelled as appropriate, the existing tail in `history`/DB is **finalized (sealed)** as-is, and the transient `current_turn` swipe buffer (`swipes[]`) is discarded/cleared.
   * The new `user` message is immediately written to `history`/DB as the new turn boundary (`current_turn` shifts to `pending` at the new tail).
2. **Primary Generation (`2a`):** Generate `universe_primary` into `current_turn` (swipe 0) and sync to the tail of `history`/DB.
3. **Party Generation (`2b` - Optional):** Generate `party_responses[]` into the active swipe and sync to `history`/DB.
4. **Universe Follow-up (`2c` - Optional):** Generate `universe_followup` into the active swipe and sync to `history`/DB.
5. **Safety Force Stop (Abort / Halt Mid-Generation):**
   * Immediately stops active LLM generation (`2a`, `2b`, or `2c`) and flushes any pending swipe debounce timer.
   * Writes whatever text exists so far to its row at the reserved position and syncs the tail of `history`/DB. Nothing is marked: the row is complete, short or not (M-9/M-18, AMD-2).
   * `pending` is derived from the active generation, so the stopped turn is complete and the user can inspect it, continue/regenerate, or proceed.


---

### 3. Regeneration & Cascade Rules

| Regeneration Target | Scope of Reset | Cascade Behavior |
| :--- | :--- | :--- |
| **Last `user` Message** (Turn Boundary) | Clears pending debounce timers, discards all `swipes[]`, deletes the unsealed tail in `history`/DB, and resets `current_turn` to `pending`. | Generates a brand-new `universe_primary` (new swipe 0) and syncs to `history`/DB. If `chain_party` is enabled, triggers `2b` (and `2c` if enabled). |
| **`universe_primary`** (`2a`) | Clears pending debounce timers; pushes a new swipe entry (or overwrites active swipe) and clears `party_responses[]` and `universe_followup` for that swipe. | Regenerates `universe_primary` and syncs tail to `history`/DB. If `chain_party` is enabled, triggers `2b` (and `2c` if enabled). |
| **Child `party` Member** (`2b`) | Clears pending debounce timers; preserves `universe_primary` and preceding party messages in the active swipe. | Regenerates target party member (and subsequent party members) and syncs tail to `history`/DB. If `universe_followup` (`2c`) is enabled, regenerates `2c`. |

---

### 4. Concrete State Trace (Initialization & Turn Loop)

* **Step 0 - Session Start (Card Greeting Initialization):**
  * `history`: `[]`
  * `current_turn`: Holds the initial scenario/card greeting in `swipes[]` (editable/swipeable via card greetings only, synced to `history` as `[Turn 0: Greeting]`).
* **Step 1 - User Sends First Message (`<user_1>`):**
  * **Seal & Advance:** Active greeting swipe is sealed at `[Turn 0: Greeting]`; transient `swipes[]` buffer is cleared.
  * **Boundary Write:** `<user_1>` is appended to `history` as `[Turn 1: <user_1>]`.
  * **Reset Overlay:** `current_turn` re-initializes as `pending` with empty slots `{ universe_primary, party_responses[], universe_followup }` pointing to the new tail.
* **Step 2 - Generation Chain Executes (`Turn 2`):**
  * **`2a` (`universe_primary`):** Streams into `current_turn` swipe 0 $\rightarrow$ syncs to `history` as `[Turn 2a: Universe Primary]`.
  * **`2b` (`party_responses[]`, optional):** Streams each enabled party member into `current_turn` swipe 0 $\rightarrow$ syncs to `history` as `[Turn 2b: Party Responses]`.
  * **`2c` (`universe_followup`, optional):** Streams into `current_turn` swipe 0 $\rightarrow$ syncs to `history` as `[Turn 2c: Universe Follow-up]`.
* **Step 3 - User Sends Second Message (`<user_2>`):**
  * **Seal & Advance:** Any pending swipe debounce timer flushes; active `Turn 2` swipe (`2a` + `2b` + `2c`) is sealed in `history`, and `current_turn` `swipes[]` buffer is cleared.
  * **Boundary Write:** `<user_2>` is appended to `history` as `[Turn 3: <user_2>]`.
  * **Reset Overlay:** `current_turn` re-initializes as `pending` for `Turn 4`.
* **Step 4 - Loop:** Repeat Steps 2-3 for all subsequent turns (`Turn 4`, `Turn 5`, ...).

---

### 5. Notes
* If chat history ONLY has user message as last postion (due to deletion or reorder), the current turn is EMPTY because this is a BROKEN pipeline (requires regeneration by user to start the new turn)

---

## 6. Flow plan (MODEL LOCKED)

### 6.0 What this section is

The appendix above is the intended behaviour. This section turns it into rules, resolves every place where the code contradicts it, and produces the per-flow table. Section 6.4 was the gate; it is signed (2026-12-11), so implementation starts per phase and the table stays the traceability artifact.

The three previous attempts failed for one reason: the turn definition lived in three code paths and in prose, so a local fix always satisfied one reader and contradicted another. The fix is a single owner for scope and a table that is also the test suite (6.6).

### 6.1 Normative rules

Restatement of the appendix. `history` = the DB. `buffer` = the current-turn overlay. "Row" = one `chatlog` record.

| ID | Rule | Traces to |
|---|---|---|
| M-1 | Every settled message is one `chatlog` row. `position` orders it, `id` identifies it, `parent_id` names its primary reply target. No rendered message exists without a row, and no row is rendered twice. | appendix 1 "history" |
| M-2 | The buffer never contains a `user` row. A boundary is always a DB row. | appendix 1 Invariant 1 |
| M-3 | Buffer scope = the contiguous rows with `position > position(last user row)`. Scope is derived from `position`, so a delete or move re-derives it with no id bookkeeping. If the last row is a `user` row the scope is empty: the turn is `pending` when a generation is active, otherwise `broken` (M-18). | appendix 1 Invariant 2 |
| M-4 | Buffer contents = per-stage candidates (`universe_primary`, each party member, `universe_followup`) with a selected index per stage, plus pending text. Only the selected candidate is written to a row; unchosen candidates never enter the DB. | appendix 1 Invariant 3 |
| M-5 | Candidates are per **message**, not per turn. Coherence across a turn comes from the *operation* that produced them, not from storage grouping: "regenerate the whole turn" deletes the tail and re-runs the chain, so every message of the turn originates in one pass. Swiping one message afterwards is an explicit later action and may mix passes. | reporter 2026-12-11; appendix 3 |
| M-6 | The payload carries the user message **explicitly**; the user row is written **after the payload is dispatched** and before any streamed text can commit. That write seals the previous scope. Regeneration instead points the payload at existing turns rather than passing text (M-20). | reporter 2026-12-11 |
| M-7 | Stages 2a/2b/2c write into the per-stage buffer, then write the selected text to its row at the reserved position. Reservations are positional, so a placeholder can be rendered before the row exists. | appendix 2.2-2.4 |
| M-8 | **Withdrawn (AMD-1, 2026-12-11).** Inline user-message mode is not a mode: no `role=user` path builds a prompt from party replies. Party reaches a prompt only as committed assistant history, a system reaction block, or the deferred notice; party stays `individual|grouped|individual-turn` and the universe reaction stays `user|grouped|individual`. Nothing is built for it. | AMD-1; [chat-turn-server.md](chat-turn-server.md) 2.11 |
| M-9 | A force stop writes whatever text exists to its row at the reserved position and ends the generation. Nothing is marked: the row is complete, short or not. Repair is a swipe, a regeneration, or deletion. | appendix 2.5; reporter 2026-12-11 |
| M-10 | Regeneration and deletion are the six entry points in 6.2 (R1-R6), all built on one primitive. There is no separate "boundary regenerate" and no per-row regenerate path. | appendix 3; reporter 2026-12-11 |
| M-11 | A turn is one **narrative movement**, opened by a **boundary**: a `user` row or a greeting row. A turn is that boundary plus everything after it up to the next boundary. The ordinal counts boundaries, so a greeting is a real ordinal (`Turn 0` when it leads). Universe, party, and follow-up messages share the turn's ordinal and never advance it. No turn column, no counter. | reporter 2026-12-11 |
| M-12 | Rows that are not messages (`meta.system` other than the greeting) are data: they never render as stream content and never count toward progress. | appendix 1 "history" |
| M-13 | Class hierarchy: `user` and `universe_primary` are **first-class** - they open and advance the turn. Party members **and the universe's reaction to party (2c)** are **second-class**: they hang off the universe turn, never advance it, and never appear as a turn opener. | reporter 2026-12-11 |
| M-14 | **Swiping** (choosing an existing candidate) never cascades and is never auto-repaired. Swiping `universe_primary` knowingly breaks the causality of that turn's party and follow-up replies; the mixed set is accepted, stays prompt-visible for later turns, and sets no stale flag. Repair is explicit. **Regenerating** (creating new text) is the opposite: destructive from the target (M-17). The distinction is the crux - choosing is non-destructive, creating is destructive. | reporter 2026-12-11 |
| M-15 | Ordering is `position` REAL, never array or insertion order; `id` only breaks ties. A placeholder is a **positional reservation with no row**; a cancel or an early error deletes the placeholder. Nothing is inserted into the middle of the list to make room. | reporter 2026-12-11 |
| M-16 | The buffer is **server-authoritative** and the client keeps a synced copy for rendering. The debounce covers **selection changes only**: sweeping left and right across existing candidates must not push one row overwrite per step. Streaming text is not debounced here - the server already batches its stream writes. | reporter 2026-12-11 |
| M-17 | Regeneration is **response-anchored and destructive**. Target = one response set anchored at a boundary; it deletes every row after the target, then generates the requested stages. Regenerating a response in an older turn therefore deletes the later turns as well. Swiping is the non-destructive alternative and exists precisely so a careful user need not truncate. | reporter 2026-12-11 |
| M-18 | `pending` is **derived, never stored**: a response is pending iff an active generation covers it. Anything without an active generation is complete - full text, partial text, or nothing. There is no `partial` flag, no stop marker, and no persisted generation state. A generation error is an event attached to the attempt, surfaced to the user, and cleared when the next attempt starts; it is not a row state. | reporter 2026-12-11 |
| M-19 | A greeting is a **boundary with prefilled content**, not a special case. It takes an ordinal like any boundary and can be inserted, appended (a scenario change), edited, deleted, and swiped among `chat_info.greetings` - the prefilled candidate array - where selection replaces that turn's content. It is the only boundary the LLM chain cannot regenerate: R2-R5 exclude greeting turns, R1 and R6 apply. LLM-generated greetings are a future guided mode, not part of R1-R6. | reporter 2026-12-11 |
| M-20 | The payload has one **main** slot with two reference kinds: transient text (a new message) or one or more turn ids. Turn references become the main message and are **stripped from the history window together with everything after them**, so the prompt can never contain the regenerated content twice and a lagging delete cannot poison it. The engine is read-only and stateless: it never appends, and the caller decides whether a result is written. Prefix reuse keys on the main reference, which is what lets party generation reuse the same prefix for a different purpose. | reporter 2026-12-11 |
| M-21 | Editing, deleting, or moving a row covered by an **active generation** is refused. The UI hides or disables the affordance (a greyed entry, or a stop-generation action in its place); the server rejects the call as a conflict. Repositioning elsewhere is safe because a generation targets a row id, not a position. A range delete may cancel the generation explicitly, as it already does. | reporter 2026-12-11 |

Note on two deliberate departures from the appendix. (1) The `swipes[]` tuple describes one **pass**, not one stored object: per-message candidates plus the compound operations (F20/F21) reproduce what the tuple guaranteed, without a second grouping layer kept in sync with the rows. Its implicit invalidation ("choosing a different primary clears party/follow-up") is replaced by M-14, because per-message variants are a locked spec decision (design spec 3.1). (2) Appendix 2.1 writes the boundary "immediately" on send; M-6 writes it **after the payload is dispatched**, so the builder never has to decide whether the prompt is already in the window. With M-20's strip rule the write order is no longer load-bearing for correctness - M-6 keeps one order so there is one behaviour, not two. Both departures are ordering and ownership decisions, not model changes.

### 6.2 Regeneration and deletion entry points

`regenerate(keepThrough, stages)` is **one** server primitive: delete every row with `position > keepThrough`, then generate `stages`. R2-R5 differ only by `keepThrough` and the stage mask; R1 is the only non-destructive text change; R6 is a delete.

| ID | Entry | Appears on | Condition | Effect | Destructive? |
|---|---|---|---|---|---|
| R1 | swipe | the message footer | that message has more than one candidate | swap the selected text; debounced row write (M-16) | no (M-14) |
| R2 | regenerate universe response | the boundary card or the primary card | boundary is in scope | `keepThrough` = the boundary; delete 2a and everything after, then regenerate 2a | destructive |
| R3 | regenerate party block (= D-084) | the primary card | the turn has party replies | `keepThrough` = the primary; delete the party and follow-up rows, regenerate every member, then 2c automatically (O-6) | destructive, within the turn |
| R4 | regenerate whole turn | the group kebab | the **current** turn (older turns are F23) | `keepThrough` = the boundary; delete the tail, then 2a -> 2b -> 2c (F20) | destructive |
| R5 | generate responses | the empty tail of a boundary | boundary exists, no tail, no active generation | `keepThrough` = the boundary; nothing to delete; run 2a -> 2b -> 2c (F22) | n/a |
| R6 | delete one response | the message kebab | always | remove that response: the row, or the unselected candidate | destructive, from that message |

- "Self regeneration" is not a separate operation: it is **R6 then R1** (delete the element, then swipe in a new one). Kept out of the model so there is no fourth code path.
- R6 needs one small server addition when the target is an **unselected candidate** (the buffer is server-authoritative, so the client cannot just drop it): `DELETE /chats/{id}/sync/slots/{slot}/candidates/{candidateId}`. The call is **one transaction** that verifies the slot key and candidate id against the buffer, removes it, and reindexes (`index > removed` -> `index-1`; `index == removed` -> clamp to the new length), then publishes the slot state with a new `seq`. The client applies the returned index and, on any mismatch, forces a full resync instead of guessing. Deleting a **committed response** already exists as `DeleteChatTurn`. Deleting the last response of a turn leaves the turn empty, which is `R5`'s precondition rather than an error.
- R3's follow-up is **automatic** when it exists (O-6). Swiping stays the careful alternative for a user who does not want to truncate.
- Every R2-R6 confirm names what it deletes, because M-17 makes the operation destructive by definition.


### 6.2b Where the code contradicts the appendix

Resolved in favour of the appendix unless the appendix is silent. Each item is a code change, not a UI patch.

| ID | Appendix | Code today | Resolution |
|---|---|---|---|
| D-A | Per-message candidates; turn coherence produced by the **operation** that generated them (M-4/M-5) | Per-slot candidates already match. What is missing is the operation: the UI can regenerate one message but has no "whole turn", so regenerating twice leaves a mixed turn with no way to see it | **No storage change.** Add the compound flow F20 as one authorized operation (delete unsealed tail, re-run 2a -> 2b -> 2c). The stream needs only `{index,total}` per row |
| D-B | The payload carries the user message explicitly; the row is written **after** dispatch (M-6) | The row is appended in `plan.setup` **before** `buildMessagesForGeneration`, so the payload is built from the DB and the newest user row is the prompt | Reorder to payload-then-append. One prompt source, no strip path, no "is it already in the DB?" question in the builder. Regeneration keeps building from the DB because its anchor exists. The client-side provisional boundary stays, because a queued job still delays the row |
| D-C | Selecting a candidate updates the buffer immediately and syncs **debounced**, flushing on finalize, stop, or a new generation | Written to the row immediately on every select (`SelectCurrentCandidate` -> `UpdateChatTurnContent`) | Follow the appendix: debounce the write, flush on the three triggers. A rapid prev/next/prev/next must not produce N row writes |
| D-D | A force stop writes the text that exists and ends the generation; nothing is marked (M-9/M-18) | `cancelJob`/`finish` never touch `TurnManager`; the prefix is committed only when the next prompt runs `consumeActiveTurnLocked`; lost on restart | Commit the prefix at its reserved position on cancel, delete the placeholder, end the generation. No meta flag. `pending` is then derived and cannot wedge |
| D-E | Regeneration is destructive from the target (M-17) | `RegenerateTurn` rewrites one row in place and rejects anything outside the current turn; no delete-then-generate path exists | Replace with one primitive: delete rows after `startPosition`, then run the stage mask. It implements R2/R3/R4/R5 and older-position regeneration (F23) |
| D-F | 2c may run in **inline** mode with party injected into the payload (M-8) | Party is read from history in payload assembly; grep finds no `role=user` party path | **Resolved by AMD-1:** M-8 is withdrawn, appendix 2.4 is deleted, and the F4 inline clause is removed. Party stays the three existing modes. |
| D-G | Party replies belong to the same turn as the universe spine (M-11/M-13) | `grouped` mode streams one text with `<turn>` sections and commits one row per member | Compatible: rows per member, live split for display. Not a contradiction, only a rendering obligation |
| D-H | Greeting is swipeable "via card greetings only" | Greeting is a committed row plus `settings.greeting_index`; alternates are settings, not candidates | Compatible. The greeting card uses the settings path and never the slot-select path |
| D-I | Party is second-class: it reacts inside the turn and does not advance it (M-13) | `party` rows commit at `main+seq*1000` with `meta.owner_kind=party`, but the group header and payload read all tail rows as peers | Rendering and label only: nest party under the universe spine, never open a turn on a party row, keep positional order. No schema change |
| D-J | Changing `universe_primary` invalidates that swipe's party and follow-up | Nothing is invalidated today; party rows stay | **Superseded by M-14.** The breakage is accepted and repaired by F20 or per-member swipes. Do not add auto-invalidation, do not add a stale flag on swipe - either would silently discard user-chosen text |

### 6.3 Resolved and still open

Resolved by the reporter 2026-12-11 (no longer questions):

| Was | Now |
|---|---|
| Ordinal numbering | M-11: a turn is one narrative movement; the appendix section 4 "Turn 2/3/4" labels are step indices, not turn labels |
| Does party advance a turn | M-13: no; party is second-class |
| Whole-turn regeneration | D-A: a compound operation over existing primitives, not a stored tuple |
| Buffer ownership (Q-S) | M-16: server-authoritative, client keeps a synced rendering copy |
| Placeholders as rows (Q-P) | M-15: positional reservations, no rows; cancel deletes the placeholder |
| Sealed-row regeneration (Q-2) | M-17: regeneration is response-anchored and destructive; swiping is the non-destructive path |
| Stop marker (O-1) | **Rejected.** M-18: `pending` is derived from an active generation; everything else is complete; no persisted generation state |
| `chat_sync` requirement (O-2) | Required. The debounce is a selection-write concern, not a stream concern, so the job-stream fallback buys nothing |
| Grouped party (O-3) | Supported server-side; parse failure is surfaced as a generation error to the user |
| Inline mode (O-4) | **Withdrawn** (AMD-1): absent in the code; M-8 is a tombstone, no mode is built |
| Older-turn regenerate (O-5) | Destructive regeneration is the expected pattern (SillyTavern-like); branch is not required |
| R3 follow-up (O-6) | Automatic when it exists |
| Debounce (O-7) | Selection changes only; streaming is already batched server-side |

Closed 2026-12-11:

| Was | Resolution |
|---|---|
| C-1 grouped parse policy | Agreed. Malformed sections commit the raw text as **one** generic party response plus a forward-facing generation error naming the parse failure. Never fabricate, never drop a speaker, never persist a flag |
| C-2 R6 candidate deletion | Agreed. One transaction: verify slot + candidate id, remove, reindex, publish a new `seq`; the client applies the returned index and forces a full resync on mismatch |
| C-3 first review | Applied. Two corrections: greetings are specialized and may be appended at the tail by a scenario change (M-19); the user row is written **after** the payload is dispatched because the payload carries the prompt (M-6, F2, F19) |

Approved 2026-12-11: 6.4 signed off from a glance review, with F1/F2 deep-dived. The SR-1..SR-11 log in 6.3.1 is the short path for any later review; it names every contradiction that was found and fixed, so nobody has to re-derive the table.

### 6.3.1 Review log - self-review of 6.4 (2026-12-11)

Check performed: does each flow obey M-1..M-21, and can any two flows produce a duplicate, a missing row, or a wrong position?

| # | Finding | Fix |
|---|---|---|
| SR-1 | F5 ("regenerate one message") was non-destructive and left the rest of the turn untouched, contradicting M-17 | F5 is now R2: delete everything after the boundary, then regenerate 2a. A single party member is explicitly not a regenerate target |
| SR-2 | F21 said member rows "keep their ids and positions"; delete-then-generate cannot keep ids | F21 now states delete-then-generate with new ids at the same reserved positions |
| SR-3 | F21's failure row assumed members were updated in place, so "the rest keep their text" was false after a delete-first flow | now "already-generated members stay; the rest are absent" |
| SR-4 | Deleting a boundary with `DeleteChatTurn` orphans its responses; `DeleteChatTurnsFromPosition` over-deletes by removing every later turn | TR-16 adds a bounded turn delete `[position, nextBoundary.position)`; F8 and F24 require it |
| SR-5 | Repositioning had no flow, although `MoveChatTurn` exists and the model must tolerate reordering | F25 added: guard, apply, boundary crossing |
| SR-6 | No rule stopped an edit/delete/move while a generation streamed into the same row | M-21 added: the UI hides or disables the affordance and the server refuses; a range delete may cancel explicitly |
| SR-7 | The `payload sees it?` column meant "this payload" in some rows and "any later payload" in others | vocabulary fixed to `main` / `yes` / `no`, and F2/F3/F4/F19 corrected to `main` |
| SR-8 | R2's effect deleted only the rows *after* 2a, leaving the primary it was meant to regenerate | the primitive is now `regenerate(keepThrough, stages)`, and every entry states its `keepThrough` |
| SR-9 | Continue had no payload row, and M-20's strip would have removed the very tail being continued | F9 records it as the one non-stripping case: `main` is the directive, the tail stays in the window |
| SR-10 | `Turn 0` was treated as a display label while M-19 denied greetings an ordinal | M-11 now makes a greeting a **boundary**, so a greeting takes a real ordinal; the earlier M-19 wording was wrong and is replaced |
| SR-11 | A branch cuts at a position, so it can end mid-turn; nothing said how that renders | note added under F12: a shorter tail, never "broken" |

Not changed, and why: F2's ordering is deliberate (M-6 plus M-20's strip); F13's non-cascading swipe is deliberate (M-14); F10's post-stop state is "complete" because M-18 forbids a marker.

### 6.4 Gate: per-flow step table

**What "markup" means, since the word was unclear.** This table is the deliverable your issue capture asked for ("one table, one row per step, for every flow"). Reading it and correcting anything wrong **is** the sign-off. Concretely: read each flow; where a row is wrong, either edit the cell in place or reply with the flow id and the correction; where nothing is wrong, reply `6.4 approved`. Sign-off is recorded (2026-12-11); a later correction is a plan amendment applied here first. A correction here costs one edit; a correction after implementation is the fourth attempt.

Columns are the required set; `buffer` is added because the buffer state is the thing that keeps being lost.

Two column vocabularies, so the table stays testable:

- `payload sees it?` - answers **`main`**, **`history`**, or **`no`**. `main` = this row *is* the primary prompt message and is stripped from the history window; `history` = it is in the history window of this or a later payload; `no` = it never reaches a prompt. A row is never both `main` and `history` (M-20).
- `turn index assigned` - always answers with the derived ordinal (M-11); there is no stored value.

**1. first open with a greeting** (precondition: chat created, no boundary)

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F1 | `[]` | `InitChatSession` | greeting row, `origin=greeting`, `meta{slot:greeting, owner_kind:greeting, source:injected, system:true}`, `position 1000` | Turn 0 | history | greeting card | yes | copied | greeting alternates are the prefilled candidate array |
| F1 | `[greeting]` | open / sync | nothing | - | - | greeting card, no ring | - | - | empty scope (no boundary yet) |
| F1 | `[greeting]` | greeting change, empty log | same row, text replaced | Turn 0 | history | card swaps | yes | copied | R1 over the prefilled array |
| F1 | story started | greeting change | opener appended; a greeting row is a boundary, so it opens a turn | a new ordinal | history | appended after later turns, never stacked | yes | copied | R1 over the prefilled array |

**2. single user send, one reply** (precondition: greeting, idle)

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F2 | `[greeting]` | `POST /reply`, preconditions | nothing | - | - | send pending | - | - | unchanged |
| F2 | `[greeting]` | enqueue | nothing | - | - | provisional boundary (`pending`) | - | - | empty |
| F2 | `[greeting]` | payload build | **no row**; the user text is the primary message passed in | - | `main` | - | - | - | - |
| F2 | `[greeting]` | boundary write (M-6, after dispatch) | user row, `member=0`, `meta{owner_kind:user, target_kind:universe, source:manual}` | new boundary, ordinal last | `main` (passed as text; the row itself is not re-read) | boundary card becomes real | yes | copied | previous scope sealed, candidates cleared; new scope empty |
| F2 | `[greeting,user]` | reserve | nothing | - | - | placeholder at `anchor+1000` | - | - | one candidate slot per stage, all empty |
| F2 | `[greeting,user]` | 2a stream | candidate text on `universe_primary` | - | - | live text | no | - | `universe_primary` streaming |
| F2 | `[greeting,user]` | 2a commit | assistant row at reserved position, `meta{slot:main, phase:reply, owner_kind:universe, reply_to_turn_id:anchor}` | same turn | history | row rendered once | yes | copied | slot settled |

**3. multi-send before the reply arrives**

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F3 | in flight | cancel, payload, boundary write | prior jobs are cancelled; the old turn's streamed prefix is committed at its reserved position; the new user row is written after dispatch | new boundary | `main` | old tail seals, new boundary | yes | copied | old candidates dropped; new scope empty |
| F3 | - | token invalidation | nothing | - | - | late deltas dropped | - | - | - |
| F3 | - | enqueue | nothing | - | - | new placeholders | - | - | stage candidates empty |

Sending during a generation is a first-class intent, not an error: the composer shows `Stop & Send` (a distinct colour, never plain Send), and a profile setting chooses between confirming and acting on Enter. Either way the sealing point is the boundary write, so the interrupted turn ends exactly where its text stopped and is complete, not broken (M-18).

**4. party / multi-NPC reply group**

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F4 | 2a committed | payload | no row; the prefix is reused and the main is party-oriented (M-20) | same turn | `main` | - | - | - | - |
| F4 | 2a committed | reserve | no row; `party_responses[]` placeholders at `main+seq*1000` | same turn | - | one skeleton per member | - | - | members reserved |
| F4 | - | individual stream | per-member candidate text | same turn | - | one live card per member | no | - | per-member text |
| F4 | - | grouped stream | one text carrying `<turn character>` sections (placeholder `party:group`) | same turn | - | split live into member blocks | no | - | grouped text |
| F4 | - | commit | one row **per member**, `origin=party` | same turn | history | one card per member | yes | copied | slot settled |
| F4 | - | phase error | `DropSlot` then error event; slot is gone when the event lands, so nothing is written | same turn | no | member disappears, no ghost skeleton | main yes | copied | member reserved then dropped |

**5. regenerate one response (R2, destructive)**

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F5 | current turn | guard | rejects a user, greeting, system, or injected target, and anything outside scope; refused while an active generation covers the target (M-21) | - | - | action on the boundary card and on the primary card | - | - | - |
| F5 | - | delete | every row with `position > keepThrough` is deleted in one transaction; the boundary is kept | same turn, ordinal unchanged | those rows leave the window | the tail collapses to the boundary | yes | - | candidates discarded |
| F5 | - | payload | no row; `main` = the boundary turn, stripped with everything after it (M-20) | same turn | `main` | - | - | - | - |
| F5 | - | generate | 2a row at `anchor+1000`; party and follow-up run only if the chain config enables them | same turn | history | live text, then the card | yes | copied | one candidate per stage |
| F5 | - | variants | new rows start at `1/1`; the deleted candidates are unrecoverable | same turn | - | variants reset | yes | copied | fresh |
| F5 | - | follow-up only | same primitive with `keepThrough` = the last party position, stages = {followup} | same turn | `main` = the boundary | only the follow-up card changes | yes | copied | its candidates |

A single party member is never regenerated alone: use R3 (block) or R1 (swipe).

**6/7. edit a user or assistant message**

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F6 | row exists | `PATCH /turns/{id}` | text replaced in place; id/position kept; FTS trigger; compression cleared on text change | unchanged | history | card text updates | yes | edited text copied | annotation text replaced |
| F6 | - | stale-mark | `meta.prompt.stale` downstream | unchanged | - | `Stale` badge | yes | copied with flag | - |
| F7 | assistant row | `PATCH /turns/{id}` | same as F6 | unchanged | history | card text updates | yes | copied | candidates kept |

Editing a row covered by an active generation is refused: the UI keeps the editor disabled (no error dialog) and the server rejects the call (M-21).

**8. delete / truncate a turn**

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F8 | turn exists | delete the boundary | the **whole turn** is removed in one transaction, bounded by the next boundary `[position, nextBoundary.position)`; refused while an active generation covers it, while a range delete cancels explicitly (M-21); images re-anchored; stale-mark; `DropTurn` | ordinals recomputed | no | reflow | yes | n/a | scope reloaded |
| F8 | range | range delete to the end | `DeleteChatTurnsFromPosition` + `CancelChat` | ordinals recomputed | no | reflow | yes | n/a | scope reloaded |
| F8 | single response | delete one response | see F24 | - | no | card disappears | yes | n/a | annotation dropped |
| F8 | older tail | scope moves back | nothing written | previous tail unseals | history | plain rows regain no candidates | - | - | empty candidates |
| F8 | boundary last | all responses deleted | nothing written | boundary last | history | broken state | - | - | empty scope |

Deleting a boundary row **alone** would orphan its responses: a bounded turn delete is required (TR-16), not `DeleteChatTurn`.

**9. cut-off continuation (D-116)**

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F9 | tail exists | payload | no row; `main` is a transient continuation instruction and may be empty. The tail stays in the history window as ordinary context: M-20 strips only turn references, so nothing is stripped here | same turn | history (the tail) | - | - | - | - |
| F9 | tail exists | `POST /continue` | validates a non-empty tail; reuses the main pipeline with `setup = tailTurn` | same turn | history | - | - | - | new placeholder after the tail |
| F9 | - | commit | **new** assistant row after the tail | same turn, later position | history | sibling card | yes | copied | slot settled |
| F9 | - | badge | `origin` is `""` for continue; only `meta.phase/slot` distinguishes it | - | - | badge from `meta`, never `origin` | yes | copied | - |

**10. aborted, failed, retried**

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F10 | in flight | stop today | nothing; the slot stays `pending`; the prefix is written only on the next prompt; lost on restart | - | - | **bug:** pending with no active generation | - | - | slot never settles |
| F10 | in flight | stop per M-9/M-18 | whatever text exists is written at its reserved position; the generation ends; the placeholder is deleted; nothing is marked | same turn | history | complete, short | yes | copied | no pending state |
| F10 | - | main error | no row; the error is an event on the attempt, not a row state | - | - | error notice above the turn; the turn is complete with no response | - | - | placeholder deleted |
| F10 | - | party error | `DropSlot` before the event; the error is surfaced and names the member; no row is written | - | no | member absent, error names who | main yes | copied | member removed |
| F10 | - | reload after either | nothing persisted; the notice is gone, the short text remains | - | - | complete, short or absent | - | - | - |
| F10 | - | repair | R1 swipe, R2/R3/R4 regenerate, or R6 delete | - | - | - | - | - | new candidates |

**11. disconnect and resume**

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F11 | streaming | seq gap | nothing; client rejects | unknown | - | degraded banner | - | - | dropped on resync |
| F11 | - | recovery | abort + `GET /sync` + reconnect; deltas are never replayed | rebuilt | - | anchor kept by row id, else `History refreshed` | - | - | candidates and placeholders dropped, not merged |
| F11 | - | retract mismatch | candidate replaced wholesale | - | - | no merge | - | - | replaced |

**12. branch create, switch, compare**

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F12 | chat | `POST /branch` | destination copies rows `position <= target.Position`, fresh ids, parents/meta remapped, settings/roster/favorites/lorebook/images copied | ordinals rebuilt | history | new chat | yes | is the branch | new chat loads its own scope |
| F12 | - | switch | nothing | - | - | full reload, pin true | - | - | cleared |
| F12 | - | compare | nothing | - | - | separate window | - | - | - |

A branch cuts at a **position**, so it can end mid-turn (primary without party, for example). The projection renders that as a shorter tail and must not treat it as broken or as a missing response. The same shape occurs without branching when the user sends during a generation (F3): short is complete (M-18).

**13. swipe / variant selection**

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F13 | message with >1 candidate | select | index moves; debounced row write (M-4/D-C) | same turn | history | text swaps, no scroll jump | yes (on flush) | copied | that message's index settled |
| F13 | after a `universe_primary` select | consequence | nothing written; party and follow-up rows stay from the previous pass | same turn | history | no badge, no auto-repair; the kebab offers R2, R3, R4, or R6 | unchanged | copied | untouched (M-14) |
| F13 | sealed turn | select | no candidates exist | - | - | no variant control | - | - | - |
| F13 | greeting | next/prev | `PATCH /chats/{id}` `greeting_index`; greeting row rewritten or appended | Turn 0 | history | card swaps | yes | copied | settings, not candidates |

**14. guided pre-execution**

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F14 | no chat | draft | nothing | - | - | guided surface, no stream | no | - | - |
| F14 | - | accept | `POST /chats` | - | - | stream opens at Turn 0 | yes | n/a | empty scope |

**15. action / tool output mid-turn**

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F15 | in turn | `action.Run` strip | no row; suppressed text is deliberate | - | removed before storage | - | - | - | - |
| F15 | - | rule command | `SetChatTurnSummary` on the target row | target turn | via summary block | details only | yes | copied | - |
| F15 | - | `meta.system` row | row exists | in the tail segment | excluded only if its text empties | not a message; details list | yes | copied | no annotation |
| F15 | - | `source=injected` row | row exists | tail | history | message with `Injected` badge | yes | copied | annotation |

**16. image and TTS**

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F16 | turn exists | image job | `image` row (`anchor_turn_id`, `position`, `status`, `variant_of`), never a chatlog row | attached to the anchor turn | no | media block under the anchored message | yes | copied, files compensating | - |
| F16 | - | variant pick | local selection only | - | - | block swaps | no | - | - |
| F16 | - | cancelled image | row exists, filtered | - | - | absent | yes | - | - |
| F16 | - | TTS | no rows | - | - | deferred (D-005) | - | - | - |

**17. autopilot / scheduled continuation**

No such feature. Guard: the model must not assume the last row is a user row, and must not assume a tail has a boundary. A synthetic boundary must be written before such a feature ships.

**18. lore / trigger ordering**

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F18 | turn exists | `RenderProfile` + `prompt.Messages` | **no row**; lore and instructions are profile blocks | - | history (as blocks) | injected count in details | no | - | - |

**19. optimistic local echo**

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F19 | queued | today | **local row `id=-Date.now()`, `position=last+1000`** | lands inside the current tail | no | this is the reported defect | no | - | pseudo-slot |
| F19 | queued | per M-6 | **no row while the job waits**; the payload carries the text explicitly | - | no | provisional boundary (`pending`) | no | - | empty |
| F19 | job starts | payload dispatched, then the boundary write | user row at the tail position | new boundary | `main` | provisional -> real, same slot geometry, no flash | yes | copied | previous scope sealed, candidates cleared |
| F19 | - | precondition failure | nothing | - | - | draft preserved, no phantom row | no | - | - |

**20. regenerate the whole turn (compound; M-5/M-10)**

Precondition: the target turn is the current one and its boundary exists. This flow exists because the spec's cascade copy ("Regenerate this reply only" vs "Regenerate the whole turn (2 party + follow-up)") has no implementation.

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F20 | boundary + tail | confirm | the action names the affected messages: `1 universe + N party + follow-up` | - | - | one confirm, cascade stated in one line | - | - | - |
| F20 | - | delete tail | the unsealed tail rows are deleted in one transaction from the first tail position; the boundary row is never touched | same turn, ordinal unchanged | the deleted rows leave the window | tail collapses to the boundary | yes | - | candidates for the deleted messages discarded |
| F20 | boundary only | payload | no row; `main` = the boundary turn (M-20) | same turn | `main` | - | - | - | - |
| F20 | boundary only | re-run 2a | primary row at `anchor+1000` | same turn | history | live text | yes | copied | one candidate per stage |
| F20 | - | re-run 2b | party rows at `main+seq*1000`, one per member that responds | same turn | history | nested under the spine | yes | copied | per-member candidates |
| F20 | - | re-run 2c | follow-up row at its reserved position, if enabled | same turn | history | last in the turn | yes | copied | follow-up candidate |
| F20 | - | failure mid-cascade | already-committed rows stay; the turn is complete-but-short (party phase failure is not a turn failure) | same turn | history | failed member badge only | committed rows yes | copied | remaining stages settled/empty |
| F20 | - | after | each new message starts at `1/1`; the deleted candidates are unrecoverable | same turn | - | variants reset | yes | copied | fresh candidates |

Not a turn: the cascade never writes a `user` row and never changes the ordinal (M-11). A party-only re-run is F21, and it also does not advance the turn (M-13).

**21. regenerate the party block (R3, equals D-084)**

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F21 | turn with party rows | confirm | names the members that re-run: `Party: A, B (2)` | - | - | primary card kebab | - | - | - |
| F21 | - | re-run members | delete every row after the primary (`keepThrough` = primary), then regenerate every member; new rows at the same reserved positions with new ids | same turn | history | cards re-render at the same slots | yes | copied | per-member candidates |
| F21 | - | follow-up | 2c re-runs when it exists (O-6 default) | same turn | history | follow-up card updates | yes | copied | candidate |
| F21 | - | failure mid-block | members already generated stay; the rest are absent, not stale | same turn | history | generated members show, the rest are missing | yes | copied | - |

**22. generate responses for a boundary with no tail (R5, broken)**

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F22 | boundary last, empty scope | action | `Generate reply` is enabled for the first time (it has no endpoint today) | - | - | empty tail + `EmptyState` | - | - | empty |
| F22 | - | run | 2a -> 2b -> 2c with no delete step; the boundary is the anchor | same turn | history | cards appear in position order | yes | copied | candidates |
| F22 | - | no chain configured | `universe_primary` only | same turn | history | one card | yes | copied | one candidate |

**23. regenerate at an older position (destructive; R4 generalized)**

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F23 | older turn | confirm | names what is deleted: `this reply and everything after it (12 messages, 2 turns)` | - | - | message kebab on a sealed response, or the group kebab on a sealed turn | - | - | - |
| F23 | - | delete | every row with `position > keepThrough` (`keepThrough` = the target turn's boundary position), in one transaction; later turns' boundaries are included | ordinals rebuilt after | no | stream truncates to the target | yes | - | all candidates dropped |
| F23 | - | payload | no row; `main` = the boundary turn (M-20) | the regenerated turn keeps its ordinal until later turns return | `main` | - | - | - | - |
| F23 | - | generate | the requested stage mask runs; the target response is replaced, not rewritten in place | same | history | new rows at the reserved positions | yes | copied | new candidates |
| F23 | - | failure after truncation | truncation stands; the turn is complete with fewer responses | - | history | error notice, repair available | committed rows yes | - | - |

Destructive by design and expected (O-5): the non-destructive path is R1 swipe or a branch.

**24. delete one response (R6)**

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F24 | any turn | delete a committed response | `DeleteChatTurn` on that row; images re-anchored | unchanged (a response is not a boundary) | removed | card disappears, stream reflows | yes | n/a | annotation dropped |
| F24 | - | delete an unselected candidate | `DELETE /chats/{id}/sync/slots/{slot}/candidates/{candidateId}` (C-2); buffer only | unchanged | - | `n/m` decrements | no | - | candidate removed |
| F24 | - | delete the last response of a turn | allowed; the turn becomes empty | unchanged | removes the response | empty tail, R5 becomes available | yes | copied | empty |
| F24 | - | delete a boundary | **must delete the whole turn**, bounded by the next boundary (TR-16); not just the row, and not to the end of the chat | ordinals recomputed | no | turn disappears | yes | - | scope reloaded |

**25. move / reposition a row**

The model must survive reordering, not just appending: scope is a `position` comparison, so a move changes turn membership without any bookkeeping.

| flow | rows before | step | row written / streamed | turn index assigned | payload sees it? | UI position | persisted? | branch effect | buffer |
|---|---|---|---|---|---|---|---|---|---|
| F25 | row exists | guard | rejected while an active generation covers the row (M-21) | - | - | move affordance | - | - | - |
| F25 | - | apply | `MoveChatTurn` rewrites `position` and rebalances; `MarkAllPromptsStale`; placeholders whose anchor moved are dropped | recomputed | next payload sees the new order | list reorders; the reader's anchor survives by row id | yes | - | candidates kept |
| F25 | - | crossing a boundary | moving a row across a boundary changes its turn membership | recomputed | - | it renders under its new turn | - | - | annotation re-keyed |

### 6.5 Refactor inventory

`TR-` avoids collision with the roadmap's `R-` items.

| ID | Piece | Where | Disposition |
|---|---|---|---|
| TR-1 | overlay scope + `swipes[]` derivation | new `chat/turnoverlay.go` | **new single owner**, consumed by sync, payload, regenerate, commit, delete |
| TR-2 | frontier re-derived in three places | `sync.go:124-147`, `regenerate.go:194-204`, `turn_commit.go:68` | delete, call TR-1 |
| TR-3 | the boundary row is written **before** the payload is built | `reply.go` -> `plan.setup` -> `AppendTurn`, then `buildMessagesForGeneration` | reorder to payload-then-append (D-B). The row is not moved to the handler |
| TR-4 | swipe selection writes immediately | `SelectCurrentCandidate` -> `UpdateChatTurnContent` | debounce + flush (D-C) |
| TR-5 | cancel never settles the buffer | `jobs_views.go:154-192`, `jobs_schedule.go:217-240` | commit the prefix at its reserved position, emit `slot_complete`/`slot_remove`, drop empty placeholders (D-D; AMD-2 - no marker) |
| TR-6 | no boundary-regenerate path and no whole-turn path | `regenerate.go:26-39` | add boundary regenerate (it also serves `Generate reply`, D-E) and the whole-turn compound operation (F20) |
| TR-7 | `slot_error` is unreachable | party paths drop the slot before emitting; `turnmanager.go:570-573` | emit before dropping, or delete the signal |
| TR-8 | `origin` cannot distinguish continue | `reply.go:199` | `meta.phase` authoritative; fix or drop the doc claim |
| TR-9 | client slot mirror is a render source | `chat-sync.ts:152-168`, panel | becomes an annotation store; no row rendering |
| TR-10 | `committedIds` / `historyForDisplay` | `chat-sync.ts:335-352` | delete; scope replaces it |
| TR-11 | `addOptimisticTurn` appends a row inside the current tail | `store.ts:249-265` | replace with a boundary-only provisional item; it never enters a tail |
| TR-12 | `repairAfterClose` | `chat-sync.ts:911-923` | replaced by load triggers |
| TR-13 | legacy job-stream turn model | `reply-runtime.ts`, `store.ts` | delete; requires `chat_sync:1` |
| TR-14 | paging wipe on history merge | `store.ts:288-296` | merge into the newest page by id |
| TR-15 | payload assembly has no main reference; it reads the window and lets the newest row be the prompt | `generation.go:177` -> `universe_prompt.go` -> `scroll/allocate.go` | add `main = text | turnIDs`, strip the main turns and everything after them from the history window, and key the prefix cache on the main reference. The engine stays read-only (M-20) |
| TR-16 | no bounded turn delete: `DeleteChatTurn` removes one row, `DeleteChatTurnsFromPosition` removes to the end | `storage/chatlog_delete.go:19`, `:163` | add a bounded delete `[position, nextBoundary.position)` in one transaction; deleting a boundary must never orphan its responses or reach later turns |

### 6.6 Conformance harness

Prose regressed three times. The table becomes executable.

- `server/src/chat/turnflow_test.go` - one case per section 6.4 step, asserting the rows written (role, member, position, `meta` keys), the buffer state (scope, `swipes[]`, `swipe_index`), and scope membership after each step.
- `server/src/chat/turnflow_golden_test.go` - one golden trace per flow family (F1 -> F2 -> F3 -> F8 seed) printing rows + buffer at every step, reviewed once and diffed thereafter.
- `webui/app-react/src/chat/stream/project-stream.test.ts` - the same flow ids against a fixture stream, asserting the rendered item list (one row per message, boundary from the DB, no user row in any tail).
- A flow id exists in exactly three places: the table, the Go case, and the TS case. A missing one fails a check in `scripts/` (name list compared across the three files).

### 6.7 What this plan does not cover

Composer and drafts (P3B), the job store behind the `failed` state (P3B), the stream renderer, scroll, virtualization, and progress (P3A consumes this model), settings IA (P4A), window kinds (P5). Those consume the model; none may redefine scope, swipe grouping, or the boundary rule.

---

## 7. Next session

### 7.1 When a new session is needed

Start a new session when: this one is used for review/markup, the model changes again, or implementation is authorized. The documents are the state; nothing here depends on remembering the conversation.

### 7.2 Handoff prompt - implementation session (use only after `6.4 approved` and O-1..O-7 answered)

```text
Read docs/plans/chat-turn-flow-position.md sections 6.1-6.6 and 7.
Then read docs/plans/ui-chat-stream.md sections 1, 2, and 9.

This is the D-169 turn-model refactor plus the P3A stream consumer. The flow table in
6.4 is signed; do not redesign it. Implement in the phase order of ui-chat-stream.md
section 9, treating each phase as vertical: server slice TR-1..TR-16 together with its
client slice in the same change. D-169 forbids landing the payload builder and the UI
grouping in separate phases.

Rules:
- Turn scope is derived from position (M-3). Never compute a "current turn" set of ids.
- The user row is written after the payload is dispatched, never before it (M-6, TR-3).
- A row renders exactly once, from the DB; the buffer only annotates it (M-1, M-16).
- Swiping never cascades; regenerating is destructive from its target (M-14/M-17). Swiping is the non-destructive path.
- `pending` is derived from an active generation. Never store a generation state, stop marker, or partial flag (M-18).
- Every flow id in 6.4 needs one Go case and one TS case with the same name (6.6).

Stop after Phase B1 and report: rows written per flow, buffer state per flow, test
pass/fail, and any divergence from 6.4. Do not continue into B2 without review.
```

### 7.3 Handoff prompt - markup/review session

```text
Read docs/plans/chat-turn-flow-position.md sections 6.1-6.4 and 6.3.
Review only. Correct the per-flow table in place where it is wrong, or reply
"6.4 approved". Also answer O-1..O-7 in 6.3. Do not write code.
```

### 7.4 What must not happen

- A session that edits `projectStream` to compensate for a server behaviour instead of fixing the server contract.
- A session that adds a second place where "current turn" is computed.
- A session that implements the optimisation/marker/nag that M-14 and M-18 explicitly reject (auto-invalidating children, stale-party badges, persisted pending/partial flags).
- A session that implements before the gate, "because the table is obviously right".
