# Chat turn server refactor (D-169) - implementation plan

**Status:** APPROVED FOR IMPLEMENTATION (2026-12-11; [ui-integration-lock.md](ui-integration-lock.md) I-22). **S1, S2, S3, and S4 COMPLETE (2026-12-12)**; S5 (final cross-plan review) remains. S1-S5 are integrated into the UI program, not deferred: S1 ships with P3A B1, S2/S3 with P3A B2 and P3B, and S4/S5 land before the P6 cutover. There is no "UI cutover without the server refactor" path. The model is [chat-turn-flow-position.md](chat-turn-flow-position.md) section 6 (M-1..M-21, R1-R6, F1-F25; MODEL LOCKED); this page does not redefine it. Section 13 records the review findings and conditions.

**Read with:** [ui-chat-stream.md](ui-chat-stream.md) 1-3, 8-10 (the consumer contract), [ui-composer-jobs.md](ui-composer-jobs.md) 5.9-5.13 (Stop & Send, R1-R6, M-21 coverage), [chat.md](../subsystems/chat.md), [chat-reply.md](../subsystems/chat-reply.md), [prompting.md](../subsystems/prompting.md), [prompting-scroll.md](../subsystems/prompting-scroll.md).

**Current-state evidence:** live server at `server/src` on 2026-12-11. Line anchors are for orientation; trust the symbol names after edits.

---

## 1. Scope, authority, and non-goals

The model owns the flow table and the rules. This page owns the server implementation: which owner computes scope, where the user row is written, how the payload carries the main message, how candidates settle, how regeneration and deletion work, which routes and sync events change, and the phase gates.

**In scope**

- One turn-overlay owner for scope, stages, candidates, placeholders, and selection (TR-1/TR-2).
- Payload main reference and history strip (TR-15/M-20).
- Payload-then-boundary write order (TR-3/M-6).
- Settlement on stop, cancel, and finalization (TR-5/M-9/M-18).
- Destructive regenerate primitive and bounded delete (TR-6/TR-16).
- Debounced selection and candidate delete (TR-4/C-2).
- Reachable slot terminals and `meta.phase` (TR-7/TR-8).
- M-21 active-generation guards.
- Greeting boundary, branch, move verification (M-19/F1/F12/F25).
- Flow-id conformance harness (6.6) and subsystem doc updates.

**Non-goals**

- The React UI itself, Mantine, routing, scroll, virtualization, and the composer. Those are [ui-chat-stream.md](ui-chat-stream.md) and [ui-composer-jobs.md](ui-composer-jobs.md).
- Anything in D-164..D-168, D-170, D-171 (settings IA, layout, admin, Connect-Go).
- Image/TTS pipeline behavior, lore trigger semantics, autopilot, and guided generation. F14/F16/F17/F18 are verification-only here.
- A schema migration. The verified chatlog shape already supports every change (section 2.12); candidates and placeholders stay in memory by M-4.

**Pre-1.0 rule:** replace the legacy shape in the same change. No compatibility shims, no feature flags, no dual write paths. The Lit client is a source reference only after the D-169 server changes land (I-42); the React UI is the target consumer.

---

## 2. Verified current state and the delta

Everything below was read from live code, not from the subsystem docs. The docs' contradictions are listed in section 2.13.

### 2.1 Scope is computed in three places, and the snapshot uses a bounded window

| Where | What it does | Problem |
|---|---|---|
| `turnmanager.go:141-157` | `TurnManager` owns per-chat `CurrentTurn` with `AnchorID`, `Slots`, token, seq ring | Live overlay only; no persisted scope |
| `sync.go:123-185` | `deriveCurrentTurn` scans a 200-row window for the newest `role=user`, else the newest greeting | Bounded window can lose the anchor; greeting is only a fallback, not a boundary |
| `regenerate.go:169-204` | `currentTurnStart`/`currentTurnContains`/`currentTurnRows` scan full history | Third definition; rejects older targets |
| `turn_commit.go:68`, `regenerate.go:69` | `EnsureDerived(deriveCurrentTurn(...))` installs a derived frontier when no live turn | Derived turn has an empty token, so it cannot stream or commit |

The only authoritative scope is the rows ordered after the last boundary by `(position, id)`, where a boundary is a `role=user` row **or** a greeting row (M-3, M-11, M-19, M-15). No function currently implements that definition.

### 2.2 The user row is written before the payload is built

- `Manager.Reply` `reply.go:101-111` calls `plan.setup`; for a normal reply `setup` calls `AppendTurn` (`reply.go:103`) **before** `generateMainReply` builds the payload.
- `generateMainReply` `reply.go:145-168`: setup -> `BeginTurn` -> `emit(Start)` -> `buildMessagesForGeneration` -> `streamGeneration`.
- The builder (`generation.go:177-179` -> `universe_prompt.go` -> `scroll/allocate_budget.go:31-39`) reads the just-appended user row from `ListChatTurns`; the newest user row is the prompt.
- `emit(Start)` is before the payload and before any streamed text. Today it follows the user row; under M-6 the row moves after dispatch, so `start` must move after the row or the UI would seal on a row that does not yet exist.
- Consequence: M-6 cannot be satisfied by moving `AppendTurn` within the existing order. The payload must be built from a main reference, not from the row.

### 2.3 The payload has no main reference

- `scroll.Window` is only `{ConnID, Surface, Grouping, Profile}` (`scroll/window.go:8-20`). The engine re-reads full history on every pull (`rebuild.go:35`, `:141`, `:201`) and `allocateBudget` selects the newest user group as CT (`allocate_budget.go:31-39`).
- The transient main block is assistant-only: `appendProfileMainReply` `scroll/profile.go:206-215` emits `SourceTransientTurn`, `Name:"main"`, `Role:"assistant"`. It is used by piggyback, party-short, universe-party, and universe-short (`profile.go:131,144,151,161`).
- The scene profile has no main block; it wraps the last user turn (`universe_prompt.go:108-123`, `wrapUserTurns:176-193`).
- There is no strip and no dedupe. Regeneration passes `mainTurnReply(current)` while `plan.Turns` still contains the referenced row (`regenerate.go:78-80`; `party_prompt.go:96,134`; `universe_prompt.go:155,160`). A committed current-turn row is in the volatile window (`allocate_budget.go:31-38,107`), so the referenced text can appear twice.
- Prefix identity is static+scroll only (`engine.go:463-498`); the main reference is not part of the cache identity.

### 2.4 Regeneration rewrites one row in place

- `RegenerateTurn` `regenerate.go:16-124` accepts an assistant row only, rejects system/injected/greeting targets (`:30-33`), and rejects any row outside the current turn (`:39-42`, `:145-147`).
- It builds the prompt with the target still in history (`:72-83`), streams with the existing token (`:87-93`), then `updateRegeneratedTurn` `:129-167` rewrites the same row through `UpdateChatTurnContent` (`:153`) and appends a swipe candidate (`:157`).
- `EnsureDerived` `:68-70` installs a derived tokenless turn if none exists; the path cannot mint a new token or reset candidates.
- No delete-then-generate path and no older-position path exist. D-169 D-E and TR-6 replace this whole function.

### 2.5 Deletion is one row or "to the end"

- `DeleteChatTurn` `storage/chatlog_delete.go:19-48` deletes one id, re-anchors images, cleans `parent_ids`; images are retained.
- `DeleteChatTurnsFromPosition` `:163-166` delegates to `:172-234`, selecting `position >= start` and deleting to the newest row; it can delete or re-anchor images.
- `chat.DeleteTurnsFrom` `delete.go:15-75` cancels all chat jobs, locks, resolves a start position, deletes, marks stale, touches, drops the live turn, and notifies scroll. It **does not publish `history_delete`**; clients only see `current_turn_closed` and repair with a snapshot (section 2.10).
- `chat.DeleteTurn` `turns.go:167-189` deletes one row, marks stale, publishes `history_delete`, drops the live turn. Deleting a boundary row therefore orphans its responses.
- There is no bounded `[position, nextBoundary)` delete (TR-16). The UI's F8/F24 cannot be implemented with the current primitives.

### 2.6 Selection writes the row immediately

- `SelectCurrentCandidate` `turn_commit.go:58-110` locks, ensures the derived turn, finds the committed slot, reads the row, and calls `UpdateChatTurnContent` **immediately** (`:96`), then `SelectCandidate` publishes `slot_select` (`:100`).
- The Lit client sends one request per arrow click and discards the response (`current-turn-slot.ts:268-290`; `api/client.ts:405-410`). There is no client debounce; the server has no debounce.
- Candidate delete does not exist: no Go method, no route, no TS call.

### 2.7 Cancel never settles the turn

- `cancelJob` `jobs_views.go:154-192` and `finish` `jobs_schedule.go:217-271` cancel the job context and emit `cancelled`/error, but never call `TurnManager`.
- The streamed prefix stays in the slot with `Pending=true`; the row is written only when a later user prompt runs `consumeActiveTurnLocked` (`turn_commit.go:115-144`). A continue, reload, or chat close drops it.
- The current-turn snapshot can therefore show `pending` with no active generation; M-18 forbids that state. This is the observed wedge.

### 2.8 Slot terminals are incomplete and `slot_error` is mostly unreachable

- `DropSlot` `turnmanager.go:275-301` publishes nothing; every `slot_start` without a row leaves the client with a ghost skeleton until reset/snapshot.
- `Observe` returns before publishing `slot_error` when the slot key is absent (`turnmanager.go:570-573`). Party error sites call `DropSlot` first (`party_turns.go:222-223,228-229,239-240,253-254`; `party_universe.go:129-130`), so the signal is swallowed.
- The grouped-stream failure path `party_turns.go:295-304` publishes `slot_error` but leaves the `party:group` slot pending (leak), and never drops it.
- Main failures never reach `Observe`; `ReplyEventError` is declared (`reply.go:42`) but never constructed. Failures surface only as job errors.
- Suppressed/blank main paths drop the slot then emit `Done{""}`; `slot_final` is suppressed because the slot is gone.

### 2.9 Continue has no distinguishing metadata

- `Continue` `continue.go:18-35` reuses the main pipeline with `setup=tailTurn`; it writes no row and does not call `consumeActiveTurnLocked`.
- The committed row is one assistant row at `tail.Position+1000` with `origin=""` (`reply.go:199`) and `meta.phase="reply"`. `storage/chatlog.go:49-53` documents an origin `'continue'` that is never written.
- `StartContinue` `jobs_submit.go:36-48` accepts an assistant **or user** tail. The user-tail case is a second way to start generation from a boundary, overlapping R5.
- The payload after continue re-selects the previous user row as CT (`allocate_budget.go:31-58`), not the continuation anchor.

### 2.10 Sync and delete ordering

- `ChatSyncSnapshot` `sync.go:16-40` carries `history` (200-row window), `current_turn`, and `jobs`. `current_turn` is derived from the bounded window when no live turn exists (`sync.go:63-88`).
- `current_turn_closed` is ignored by payload, but the Lit client treats it as "snapshot now" and reconnects (`chat-sync.ts:875-879`, `:911-923`). If deletes are not committed and published before the close, the snapshot can resurrect rows and the resumed cursor drops the delete events.
- `history_delete` does not touch slots in the Lit client; a slot whose `committed` row was deleted stays rendered until a reset/snapshot (`chat-sync.ts:433-435,687-699`).
- `slot_select` with an unknown candidate id is a silent no-op (`chat-sync.ts:407-409,528-536`); the server must publish the selection immediately and keep candidate ids stable.
- Unknown event names are ignored (`chat-sync.ts:436-438`), so a new event name cannot break the current client.

### 2.11 Party modes

- Modes are `individual|grouped|individual-turn` (`party_triggers.go:27-44`); grouped parses `<turn character="...">` in `party_prompt.go:298-337` and commits one row per member (`party_turns.go:313-334`).
- Positions: main at `anchor+1000` (`reply.go:152`); party member `seq` at `main+seq*1000` (`party_turns.go:129-139,201-205`); universe reaction at `main+(len+1)*1000` (`party_universe.go:41-56,78-96`).
- Inline user-message party injection is **absent**: no `role=user` path builds a prompt from party replies; party reaches a prompt only as committed assistant history, a system `SourcePartyReaction` block, or the deferred notice (`profile.go:217-223`; `universe_prompt.go:313-380`). D-169 D-F says to drop M-8 if absent. Section 3 records the withdrawal.
- `universe_followup` (2c) exists under the name "universe reaction": `runUniversePhase` `party_universe.go:22-99` runs after party and writes `universe:<n>` rows. No new phase is needed; only the model vocabulary maps onto it.

### 2.12 Storage and docsgen

- Chatlog columns: `id`, `ts`, `role`, `member`, `text`, `summary`, `compressed`, `compressed_text`, `position REAL`, `origin`, `meta JSON`, `parent_id` self-FK, `parent_ids JSON`; indexes `idx_chatlog_position`, `idx_chatlog_parent` (`storage/schema.go:254-270`). Chat schema version 11; migrations append-only (`storage/migrations.go:54-66`).
- Candidates are memory-only (`turnmanager.go:29-65`); committed swipes update the same row (`turn_commit.go:56-110`). No candidate table exists. Candidate delete is buffer-only; a process restart loses unselected candidates by design (M-4).
- Bounded delete, greeting boundary, and main reference need no schema change. A new candidate table would be a different decision and is not planned.
- Routes are registered directly in `server/src/httpapi/httpapi.go:112-296`; docsgen scans only direct `.go` files in `httpapi`, non-recursive, and requires a literal pattern for `.Handle`/`.HandleFunc` (`cmd/docsgen/main.go:399-503`). `api-requests.md` only sees handlers that call the bare `route(...)` helper (`cmd/docsgen/types.go:257-279`). New routes must be literal and use `route(...)` where request documentation is wanted.
- `docs/generated/tests.md` auto-walks `Test*`/`Benchmark*` in `server/src` and `server/cmd`. `tests.md:2015` is a Webui test, not a server test.
- `chat_sync:1` already exists at `GET /capabilities` (`sync_routes.go:13-15`); TR-13's server requirement is already satisfied. The UI deletes the legacy job-stream turn model; the server keeps job SSE as debug/status.

### 2.13 Document drift found during discovery

- `docs/subsystems/chat.md:50` says the current turn is the newest prompt plus later rows; the model replaces that with a boundary-derived scope.
- `docs/subsystems/chat-reply.md:18-19` says reply appends the user turn then builds payload; the model reverses that.
- `storage/chatlog.go:49-53` documents `origin='continue'`; no code writes it.
- `chat-reply.md:62` says regeneration rejects anything outside the current turn; the model makes regeneration destructive from the target, including older turns.
- `chat-reply.md:57` says every completed reply is committed immediately at its reserved position; keep, but the boundary write order and stop settlement must be added.
- `docs/plans/chat-turn-flow-position.md` TR-5 said "write the prefix + `meta.extra.stopped`"; M-9/M-18 and F10 say nothing is marked. AMD-2 is applied in the model: TR-5 now says prefix commit plus terminal slot events, no marker.

---

## 3. Model corrections that require sign-off

These are not implementation choices; they are places where live code proves the approved model text wrong. The model's own rules decide the outcome; the correction is recorded here so the table and the code cannot drift.

| ID | Model text | Verified reality | Resolution |
|---|---|---|---|
| AMD-1 | M-8: 2c may run inline with party injected into the payload; appendix 2.4 and the F4 inline row | No inline mode exists. Party reaches prompts only as committed history, a system reaction block, or a deferred notice; grep finds no `role=user` party path | **Withdraw M-8 (applied in the model).** Appendix 2.4 and the F4 inline clause are deleted. Party stays `individual|grouped|individual-turn`; universe reaction stays `user|grouped|individual`. No code is added for a mode nothing uses. |
| AMD-2 | TR-5: "write the prefix + `meta.extra.stopped`" | M-9 and M-18 forbid a stop marker; F10 says "nothing is marked"; section 6.3.1's own "not changed" note relies on M-18 | **No marker (applied in the model).** Implement the prefix commit and terminal slot events; TR-5 no longer names a stop marker. |
| AMD-3 | Model calls stage 2c `universe_followup` | `runUniversePhase` `party_universe.go:22-99` already implements the universe reaction and writes `universe:<n>` rows | Naming only. This plan calls the stage `followup`/`universe reaction`; no new phase, no schema, no route. |
| AMD-4 | M-19: a greeting can be swiped among `chat_info.greetings`; F1 says a greeting change after story start appends a new opener | The row does not store its source scenario; only the current scenario's greetings are available in settings. Older greeting rows are ordinary rows after a scenario switch | Implementation constraint: only the current scenario's newest greeting turn is variant-selectable. Older greeting turns are sealed; the UI hides variants. This does not change M-11 (a greeting is still a boundary). |
| AMD-5 | M-20: the main reference is `text | turnIDs` | `appendProfileMainReply` is assistant-only (`scroll/profile.go:206-215`); `FinalRole` never rewrites `SourceTransientTurn`; no user-role main exists | Implementation: add a main block that carries the referenced row's role. A boundary reference must be a user-role final message; a primary/party reference stays assistant. No new profile type; one main seam for all surfaces. |

AMD-1 and AMD-2 were the two the model text could not answer for itself; both are applied in the locked model. AMD-3..AMD-5 are implementation interpretations and AMD-6/AMD-7 are consumer-plan corrections, recorded here so S5 confirms them instead of re-deriving them. Section 11 lists the choices S5 signs.

### 3.1 Cross-plan corrections in the UI plans

| ID | UI plan text | Reality | Correction |
|---|---|---|---|
| AMD-6 | [ui-chat-stream.md](ui-chat-stream.md) B1 prerequisites were TR-1, TR-3, TR-9, TR-10, TR-11; its `regenerate-last-reply` test asserted the removed in-place behavior (row id and position kept, a counter incremented) | D-169 forbids landing TR-15 (payload main) separately from the UI grouping. M-17/R2 makes regeneration destructive: a new row at the same position (new id); the variant count resets. That assertion belongs to R1 swipe, not to a regenerate | TR-15 is added to B1's prerequisites. `regenerate-last-reply` moves to B2 as the R2 destructive case; `swipe-keeps-row-id` covers R1 in B1. **Applied.** |
| AMD-7 | [ui-chat-stream.md](ui-chat-stream.md) B2 `regenerate-party-block` asserts "members re-run in place, ids/positions kept" | Model 6.3.1 SR-2: delete-then-generate creates new ids at the same reserved positions | Assert positions kept, ids new; the member text must come from the new pass. |

These two are test/plan wording fixes, not model changes; S5 verifies them with the rest of the matrix.

---

## 4. Target server architecture

### 4.1 One overlay owner (TR-1 + TR-2)

New file `server/src/chat/turnoverlay.go` is the only code that answers "what is the current turn". `TurnManager` remains the concurrency/seq/event adapter around it; it does not compute scope.

**Responsibilities**

| Concern | Owner method | Contract |
|---|---|---|
| Boundary + scope | `Overlay.Derive(ctx, chatID)` | Query the newest boundary with `role='user' OR origin='greeting'` (`ORDER BY position DESC, id DESC LIMIT 1`), then all rows with `(position, id) > (boundary.position, boundary.id) ORDER BY position, id`. No bounded window. No second scan. Position alone is insufficient; `id` breaks ties (M-15), and a tie must not split the scope. |
| Stage set | `Overlay.Stages` | `main`, `party:<member>`, `universe:<n>`; each with candidates, selected index, committed row id, reserved position, pending, error, job id. Reuse the existing `Slot`/`Candidate` fields where possible. |
| Boundary slots | `Overlay.Stages` | Keep a committed `user` slot for a user anchor and a committed `greeting` slot for a greeting anchor. These are identity/annotation slots on the overlay and never stream or receive candidates. M-2 forbids a `user` candidate in the buffer, not the committed anchor slot; the React projection renders the boundary from the row and may ignore the slot. |
| Placeholders | `Overlay.Placeholders` | Positional reservations with no row (M-15); merged into the turn by `afterRowId`; dropped on cancel or early error. |
| Selection | `Overlay.Select(candidateID)` | Updates the selected index and publishes `slot_select` immediately; schedules the row write (4.6). |
| Commit | `Overlay.Commit(stage, rowID, text, position)` | Pins the selected candidate, clears pending, publishes `turn_committed` + `slot_complete`. |
| Settle | `Overlay.Settle(seal bool)` | Commits selected/pending text at reserved positions, deletes empty placeholders, clears the token; `seal=true` also drops the overlay (new boundary), `seal=false` keeps it current (stop). |
| Drop/error | `Overlay.DropStage(key, reason)` | Publishes `slot_error` before removal when an error exists, then `slot_remove`; no row is written. |
| Snapshot | `Overlay.Snapshot()` | The `current_turn` payload: anchor id/position, slots, placeholders, locked. Boundary rows come from the DB, never from a client id set. |

**Boundary rule.** A boundary is `role='user'` or `origin='greeting'`. The greeting check must use the stored `origin` (and tolerate `meta.owner_kind='greeting'` for old rows); it is the same test the UI projection uses (`meta.owner_kind === 'greeting'`, ui-chat-stream 2.1). A greeting appended after a user row therefore opens a new turn; it is never a tail row.

**Single-owner enforcement.** Delete `deriveCurrentTurn`, `currentTurnStart`, `currentTurnContains`, `currentTurnRows`, and every ad-hoc frontier read. `SyncSnapshot`, `SelectCurrentCandidate`, `regenerate`, `delete`, and `move` call the overlay. A test asserts the snapshot anchor and the regenerate guard agree for every flow.

**Snapshot window vs scope.** The snapshot may keep the 200-row `history` window (`DefaultTurnWindow`) for rendering, but `current_turn` is derived from the boundary query, not from that window. If the boundary is older than the window, `anchor_id` still points at it; the client loads pages. Do not add a turn counter or a turn column (M-11).

### 4.2 Payload main reference (TR-15 / M-20)

Extend the engine input, not the storage:

```go
// scroll/window.go
type MainKind int
const (
    MainText MainKind = iota   // a new user message, not yet a row
    MainTurnRefs               // one or more existing rows; refs are the main message
    MainContinue               // a directive after the existing tail; nothing is stripped
)
type Main struct {
    Kind    MainKind
    Text    string
    TurnIDs []int64
}
type Window struct {
    ConnID int64
    Surface promptscope.Surface
    Grouping string
    Profile string
    Main Main
}
```

**History selection**

- `MainText`: history = all DB rows; the main text is a synthetic user message after history. It is charged as CT (the same token accounting as the newest user row today, `allocate_budget.go:40-58`) even though no row exists.
- `MainTurnRefs`: resolve the earliest referenced row; history = rows with `position < ref.Position`; the referenced rows (in order) become the main message; everything at/after the earliest ref is excluded. The main carries the referenced row's role: a user boundary is the final user message; a primary/party row is an assistant message. If refs span more than one row (a grouped main), preserve order and roles; do not merge across roles.
- `MainContinue`: history = all DB rows; the optional directive is a transient message after the tail; nothing is stripped. An empty directive is allowed. CT remains the newest user row; the tail stays volatile.
- **Continue slot.** The continuation row keeps `meta.slot='main'` and `meta.phase='continue'`, but the overlay commits it under a unique internal stage key (`main:continue`/`main:<n>`) so it never overwrites the prior primary slot. The snapshot includes both the committed primary and the continuation row. The React B2 projection must not assume one primary stage per turn; it renders each DB row and uses `meta.phase` for the badge. This is a server/UI wire mapping, not a new stage kind.

**Profile seam**

- Add one main constructor that takes role and text, replacing the assistant-only `appendProfileMainReply` (`scroll/profile.go:206-215`). It stays `SectionVolatile`, `SourceTransientTurn`, `Name:"main"`, but `Role` is caller-supplied.
- Scene profile: replace the current `WrappedTurns`-only path (`universe_prompt.go:108-123,176-193`) with a main seam that can carry a synthetic user message. Keep `wrapUserTurns` for the history's newest user turn only when no main ref is present.
- Party/universe profiles: reuse the existing main seam; pass the primary row as an assistant main. Strip that row (and everything after it) from `Turns` so the prompt does not duplicate it. For 2c (the universe reaction), the stripped party rows are re-injected through the existing system `SourcePartyReaction` block (`profile.go:217-223`; `universe_prompt.go:313-334`), so the reaction keeps the party context without reading the same rows twice as history. This closes the current duplicate risk in `regenerate.go:78-80` / `party_prompt.go:96,134`.
- `FinalRole` keeps its rule: `SourceTransientTurn` is not an instruction source (`chat/prompt/prompt.go:181-190`), so it is never rewritten. A user-role main stays user; an assistant main stays assistant. Same-role merge (`prompt.go:129-132`) is allowed; a user main after a user history block merges into that block with `\n\n`, which is the existing provider contract.

**Cache identity**

- `PrefixHash` remains static+scroll (`engine.go:463-498`). Do not hash the volatile main into it; that would destroy KV reuse on every turn.
- Add the main reference to the **response-id gate**: `mainKey = hash(kind, text) | ordered turn ids`. `previousResponseID` is reused only when both `responsePrefixHash == prefixHash` and the main key matches. Keep `PrefixHash` and `PromptCacheKey` prefix-derived (static+scroll) so party generation and the scene share the same prefix; the main key is a separate gate, not part of the prefix hash. This is the model's "prefix reuse keys on the main reference" without destroying KV reuse.
- A `MainTurnRefs` pull forces a rebuild, not `rollAppend`: the history is truncated, and `lastSeenID`/`groupsAtRebuild` are append-only assumptions (`engine.go:421-457`; `rebuild.go:222-237`). After a delete, notify `ChangeDeleted`/`ChangeEdited` before the pull (section 4.5); the rebuild resets `lastSeenID` from the surviving rows.
- A `MainContinue` pull may roll append; the tail is in the volatile window, and the prefix hash is unchanged. The main key changes only if the directive changes.

**Budget**

- `allocateBudget` gets the main as an explicit input instead of scanning for the newest user row:
  - `MainText`: CT = main text tokens; MRT ends at the previous user group.
  - `MainTurnRefs` with a user ref: CT = the referenced user row; MRT ends at its group; the history is already truncated.
  - `MainTurnRefs` with an assistant ref: CT = the last user row before the ref; the main assistant is volatile; the party/universe profile owns its budget.
  - `MainContinue`: CT = the last user row; the tail is volatile.
- `groupTurns` (`scroll/allocate.go:20-53`) must treat a greeting row as a boundary in `full_round` (`:45-49`), matching M-11. In `party_rows` it is already a singleton; still exclude it from CT. Add a scroll test with a greeting appended after a user row (currently absent).

### 4.3 Write order (TR-3 / M-6)

The new order for a reply is fixed; there is no alternate path.

1. Admission resolves the connection/secret and enqueues the job. No row exists while the job is queued (F19).
2. The runner builds the payload with `Main{Kind: MainText, Text: userText}`. No row exists during the pull.
3. Dispatch the provider stream (`transport.Stream`). Do not consume deltas yet.
4. Under `lockChat`: `Overlay.Settle(seal=true)` (flush any pending debounce, commit a prior prefix, drop empty placeholders), then append the user row at `MAX(position)+1000` with the current meta (`OwnerKind:user`, `TargetKind:universe`, `Source:manual`, member 0). This write seals the previous scope.
5. `Overlay.BeginWithUser(row, row.Position+1000)` mints the new token and resets the stage set; the user slot is committed to the row; the main slot is pending at `row.Position+1000`.
6. Emit `start` (now the row exists; P3B's seal signal is truthful).
7. Consume the stream, `Observe` deltas, and commit the visible row at its reserved position (`turn_commit.go:39-54`).
8. Party/follow-up run with `Main{Kind: MainTurnRefs, TurnIDs:[primaryRow.ID]}`; their payloads strip the primary and after, so the main is not duplicated.
9. If the boundary write fails after dispatch, abort the provider stream and fail the job; no row, no orphan. If the provider fails before the write, no row; the draft restores. If it fails after the write, the row remains and the job reports the error (F10).

**Inbound commands.** `runInboundCommands` currently runs after the user row and before the payload. Split it for M-6: commands that change the current prompt/state (for example `/db`) run before the payload build on the text; commands that need the committed row (`/lastreply`, row summaries) run after the boundary write and cannot change the already-dispatched prompt. Verify both call sites; add a prompt-affecting command test.

`POST /turns` (manual append) still writes a row immediately and settles the prior turn; it has no payload. It is the only other boundary writer and must call the same `Settle(seal=true)` before appending.

**Event order:** `queued` at submit; `start` only after the boundary row; `delta` after `start`; terminal job event after the commit/settle. This is the contract P3B seals on (`ui-composer-jobs.md` 5.9 step 6).

### 4.4 Settlement and cancel (TR-5 / M-9 / M-18)

One primitive, `Overlay.Settle(seal bool)`, is used by:

| Trigger | `seal` | Effect |
|---|---|---|
| New user boundary (`/reply`, `POST /turns`) | true | Flush selection; commit any pending prefix at reserved positions; drop empty placeholders; clear candidates; clear token; publish terminals; then the boundary row is written and a new token is minted. |
| Running job cancel/stop | false | Commit the selected/streamed prefix at reserved positions; drop empty placeholders; clear pending and token; **keep** the committed candidates so R1 swipe still works; publish `slot_final`/`slot_complete`/`slot_remove`; do not drop the turn. |
| New generation trigger (regenerate/continue) | true | The job is guarded by M-21, so no active prefix should exist; flush the selection debounce and drop the old overlay before the new token. |
| Chat close/shutdown | true | Flush the selection debounce, commit non-empty pending text, drop empty placeholders; no provider call. |

- A stop writes **whatever text exists**, short or not; nothing is marked. `pending` is derived from the active job, so after the cancel terminal the turn is complete. There is no `meta.extra.stopped`, no partial flag, and no stored generation state (M-9/M-18).
- A queued job cancel writes nothing (no boundary row yet). The job terminal is `cancelled`; the draft restores client-side.
- Every text job runner (`Reply`, `Continue`, `Regenerate`, party phases) installs the settlement hook; the job layer calls it on ctx cancellation before emitting `cancelled`/`job_done`. The hook is token-checked; a newer turn makes it a no-op.
- Settlement publishes the sync events after the storage commit, before the job terminal. The client sees the committed prefix, then the job cancellation. `current_turn_closed` is not emitted for a stop (the turn stays current); the React overlay sees `slot_complete`/`slot_remove` and `pending=false`.
- No `DropTurn` on stop. The overlay stays current so R1/R2/R3/R4/R6 remain available; the next user send seals it.

### 4.5 Regeneration, deletion, and generation (TR-6 / TR-16 / R1-R6)

One primitive, `regenerate(ctx, chatID, afterTurnID, stages StageMask)`.

**Preconditions**

- `afterTurnID` exists and is a keep-through row: a boundary (user/greeting), a primary (`meta.slot="main"`), a party row, or a follow-up row.
- The target is a valid regenerate target: R2/R4/R5 require a boundary; R3 requires a primary (party rows optional when the `party/generate` alias is used; existing party rows are deleted); F5-followup requires the last party row. A greeting is not a generate target (M-19); R6 delete still applies.
- No active or queued text job for the chat intersects the deleted range (M-21). The server refuses with `409` and a code that names the live job. A range delete may cancel explicitly (F8); regenerate never auto-cancels.
- Flush the selection debounce before deleting.

**Operation**

1. Lock the chat.
2. Delete every row with `(position, id) > (after.Position, after.ID)` in one storage transaction. Re-anchor images, clean `parent_ids`, clear edit leases for deleted rows, mark prompts stale, touch activity, notify scroll `ChangeDeleted` **before** any new append, publish `history_delete` with the ids (new behavior), and drop the overlay. Commit before publishing.
   **Kept candidates.** When `afterTurnID` is a primary (R3) or the last party (F5 follow-up), snapshot the overlay's candidate lists for stages at/before `afterTurnID` before the delete and reinstall them after the new token. Only the deleted/re-generated stages lose candidates. R2/R4/R5 discard the whole tail and start fresh. This follows M-17's "destructive from the target": the target's predecessors keep their swipes.
3. Build the payload with `Main{Kind: MainTurnRefs, TurnIDs:[after.ID]}`. The referenced row and everything after it are stripped; the main text is the keep-through row (user boundary for R2/R4/R5; primary for R3; last party for F5-followup).
4. Dispatch; then mint a new token with `Overlay.BeginAtBoundary(boundary, stages)`:
   - R2/R4/R5: main stage at `boundary.Position+1000`; party/followup only if the chain config enables them and the stage mask requests them.
   - R3: no new main; party slots at `primary.Position+seq*1000`; follow-up after; the primary row is kept.
   - F5-followup: no new main/party; one follow-up slot at its reserved position.
5. Emit `start` after the token exists; stream; commit each stage at its reserved position with `CommitSlot`/`commitReplySlot`, not `UpdateChatTurnContent` + `AppendCommittedCandidate`. New rows start at `1/1`; deleted candidates are unrecoverable.
6. If a stage fails after the deletion, the deletion stands; the turn is complete with fewer responses; the error is an attempt event; repair is another R2/R3/R4/R5.

**Entry mapping**

| ID | `afterTurnID` | Stage mask | Notes |
|---|---|---|---|
| R1 swipe | n/a | n/a | Non-destructive; selection only; no cascade, no stale flag (M-14). |
| R2 regenerate universe | boundary | primary + configured party + followup | Deletes the whole tail from the boundary; party/followup re-run if configured. |
| R3 party block (D-084) | primary | party + followup | Deletes party/followup rows; reruns every member; followup automatic when present (O-6). A single member is never regenerated alone. |
| R4 whole turn | boundary | primary + configured party + followup | Same primitive as R2; the group kebab names the counts. |
| R5 generate responses | boundary, no tail | primary + configured party + followup | No delete step; same primitive. |
| R6 delete response | n/a | n/a | `DELETE /turns/{id}`: boundary -> bounded turn delete; response -> one row. Candidate delete is buffer-only. |
| F5 follow-up only | last party | followup | Preserves primary and party. |
| F23 older regenerate | older boundary | primary + configured party + followup | Destructive through later turns; the target turn keeps its ordinal until later turns return. |

**Bounded turn delete (TR-16)**

- New storage primitive `DeleteChatTurnRange(ctx, chatID, start, end TurnEdge, includeImages bool)` in `storage/chatlog_delete.go`, where `TurnEdge{Position float64; ID int64}`: one transaction, selects `(position, id) >= (start.Position, start.ID) AND (position, id) < (end.Position, end.ID)`, re-anchors images to the nearest surviving row before the start edge, cleans `parent_ids`, deletes, commits, returns ids/images. Use `idx_chatlog_position`.
- The chat layer computes `end` as the next boundary's `(position, id)` (`role='user' OR origin='greeting'`, ordered by `(position, id)`); if none, use an infinite edge.
- `DELETE /chats/{id}/turns/{turnID}`: a boundary target deletes `[target edge, nextBoundary edge)`; a response target deletes one row. This makes F8 and F24 correct with one route and never orphans responses.
- A range delete (`POST /turns/delete`) keeps "cancel all chat jobs, then delete to the end"; add `history_delete` with the ids and a snapshot-consistent close.

**Candidate delete (C-2)**

- New route `DELETE /chats/{id}/sync/slots/{slot}/candidates/{candidateID}`.
- One transaction under `tm.mu`: verify the slot key and candidate id, remove it, reindex (`index > removed -> index-1`; `index == removed -> clamp to the new length`), publish a `current_turn_reset` (no active generation is allowed while deleting, so a full slot list is safe) with a new `seq`; the HTTP response returns the new index and total.
- The React client applies the returned index and forces a full resync on mismatch. `current_turn_reset` carries a full slot list, so a consumer never has to diff a partial candidate list.
- Deleting the selected candidate: if candidates remain, the clamped selection is written through the debounced R1 path; if none remain, the committed row is deleted through R6 and the turn becomes empty (R5 available).
- Deleting a committed response with a chosen candidate is still `DELETE /turns/{id}` (R6); this route is the buffer exception C-2 defines.

### 4.6 Selection debounce and the synced buffer (TR-4 / M-16)

- `POST /chats/{id}/sync/slots/{slot}/select` updates the overlay immediately, publishes `slot_select` with the new `candidate_id` and `index`, and schedules a debounced row write. Delay: `candidateSelectDebounce = 300 * time.Millisecond` (one package const; tests inject a clock). This matches the existing token-meter debounce and is short enough that a normal click feels immediate.
- The row write is coalesced per `(chatID, slotKey)`; a newer selection replaces the pending write. On flush: re-read the slot/selection under the lock, write `UpdateChatTurnContent` for the committed row, publish `history_patch`, mark prompts stale from that position, notify scroll `ChangeEdited`, and touch.
- Flush triggers: a new boundary/seal, a running-job cancel/stop, a new generation trigger, chat close/shutdown. The HTTP response returns the committed row view; the authoritative selected text is the overlay until `history_patch`.
- The event must not be coalesced: a consumer applies `slot_select` and ignores the POST response (`current-turn-slot.ts:268-290` is the previous client); the server coalesces only the row write. The React annotation store follows the same rule.
- A process restart loses unflushed selections at worst one debounce window and the unselected candidates; only the selected row text is durable. This is the M-4 contract; do not add a candidate table.
- Greeting selection stays on `PATCH /chats/{id}` `{greeting_index}`; it is not a slot select (D-H). Add a `ChangeEdited` scroll notification when the greeting row is rewritten; the current `syncGreetingTurnLocked` emits none.

### 4.7 Sync contract, terminals, and TR-7/TR-8

**Snapshot**

- `current_turn.anchor_id` is always the boundary row id, including a greeting. `slots` are the overlay stages; an empty tail after a boundary yields only the boundary identity slot (no tail/pending slot; pending comes from an active generation). Keep `epoch`, `seq`, `history`, `jobs`, `locked`.
- `anchor_id` must match a row that is in `history` when the window contains it; committed rows appear in both `history` and their slot (`committed`), so a snapshot consumer sees one row once (`chat-sync.ts:335-352` records the previous shape). Do not remove the row from `history` when it commits.
- The snapshot is derived from the boundary query, not the 200-row window. If the boundary is outside the window, the client loads it; do not synthesize a fake endpoint.
- **Snapshot consistency.** Capture `epoch`/`seq` before reading `history`/scope (or under the same chat read lock), then let the client replay events with `seq > captured`. A commit that lands during the read may appear both in the snapshot and in a replayed event; dedupe by row id. Do not set the snapshot seq from a state read that happens after the history read without replaying the intervening events; a client drops `seq <= snapshot.seq`, so that race would lose a row. Add a sync test that commits between the two reads.
- **Lock order.** chat lock -> storage -> `tm.mu` for publish; never hold `tm.mu` across storage or a provider call. Overlay reads use a chat read transaction or the chat read lock.

**Events**

| Event | Change |
|---|---|
| `current_turn_reset` | Emitted when the scope/token changes (new boundary, regenerate, candidate delete). Full slots payload. |
| `current_turn_closed` | Emitted when the current turn is sealed/deleted. Publish **after** `history_delete`/`history_patch` commits. The React client invalidates on it. |
| `slot_start` | Unchanged; the stage exists before deltas. |
| `stream_delta`, `stream_retract` | Unchanged; retraction must describe the exact removed runes (the React client verifies). |
| `slot_final` | Final text for a stage that will commit or has committed; `candidate_id` must exist. |
| `slot_complete` | A row committed; `committed_id`/`turn_id` matches the history row. |
| `slot_error` | Now reachable: emit **before** removal/drop; carries the member/slot and error. |
| `slot_remove` | **New additive event** for a stage that ends with no row (empty reply, dropped party member, suppressed output). The React UI removes the placeholder. The event is additive; `chat_sync` stays `1`. |
| `slot_select` | Immediate on selection, before the debounced row write. Unknown candidate ids are a client error; never send one. |
| `history_patch` | After the debounced selection write, edit, move, and greeting rewrite. |
| `history_delete` | Single delete, bounded turn delete, and range delete. Range delete currently omits it; add it with all ids. `current_turn_closed` follows after the commit. |

**TR-8 `meta.phase`**

- Continue rows store `meta.phase="continue"` (slot `main`) and `origin=""`; badges come from `meta`, never `origin`. Keep the main reply `phase="reply"`, party `phase="party"`, follow-up `phase="universe"` (or the existing value), greeting `phase="greeting"`.
- `origin` stays the content-source marker (`greeting`, `party`, `universe`, empty for user/reply/continue). Do not add `origin="continue"`; that was only a doc claim.

**TR-7 party error policy**

- C-1: a malformed grouped section commits the raw text as **one** generic party response plus a forward-facing generation error naming the parse failure. Never fabricate a speaker, never drop a speaker silently, never persist a flag.
- Emit `slot_error` before `slot_remove`; drop the `party:group` slot on every failure path (fix the `party_turns.go:295-304` leak). A main/universe failure emits `slot_error` and `slot_remove`; a suppressed/blank output emits `slot_remove` without an error (F10):
- Every `slot_start` ends in exactly one of `slot_complete` (row) or `slot_remove` (no row); `slot_error` is an optional detail before `slot_remove`. A test asserts no dangling slot after each failure mode.

### 4.8 Active-generation guards (M-21)

Add one predicate, `Manager.ensureMutable(ctx, chatID, rowID, op)`:

- `live` = any queued/running text job for the chat (`reply|continue|regenerate|party`).
- `rangeStart` = the active overlay's boundary position, or the last boundary position when no overlay is live.
- Edit/delete/move/select/candidate-delete: refuse `409` when `live` and the target's position is at/after `rangeStart`. For move, also reject a `before` destination inside the live range, so an older row cannot be moved into the live turn. A committed row before the range may still be deleted/moved; that is the P3B `coverage-r6-older-row-allowed` case.
- Regenerate/R3/R4/R5: refuse whenever `live`, because the delete reaches forward from an older target and would remove the live turn.
- **Text-job admission.** A new reply/continue/party/regenerate must not build a payload while another text job is live in the same chat. Reply uses a chat-wide target; party/continue/regenerate use different targets, so the job target lock alone can let a reply build from a stale tail. The server refuses with `409` (the client's Stop & Send has already cancelled and waited for the terminal); the range delete is the explicit cancel exception. Add a test: `/reply` while a party/continue job is live does not build a stale payload.
- A range delete (`POST /turns/delete`) is the explicit exception: it cancels the chat's text jobs, settles, then deletes.
- The error carries the conflicting job id/kind so P3B can show "Stop generation" beside the disabled action. The UI guard is advisory; this is the server side of SR-6.

### 4.9 Greeting, branch, move

**Greeting**

- `InitChatSession` already writes the greeting row at position 1000 with `origin=greeting` and `meta{slot:greeting, phase:greeting, owner_kind:greeting, target_kind:user, source:injected, system:true}` (`greeting.go:51-57`; `session_create.go:123-124`). Keep it.
- A scenario change on an empty log replaces/appends the opening row; a started story appends the selected opener at the tail (`greeting.go:65-120`; `settings.go:65-85`). The appended row is a boundary by `origin`; the overlay and scroll grouping must agree.
- A greeting-index change without a scenario switch rewrites the newest greeting row (`turns.go:65-115`). Add the missing scroll notification (`ChangeEdited`) and publish `history_patch`; the scenario-change append path must also notify scroll (`ChangeAppended`) so the new boundary is regrouped. Do not mark prompts stale (greetings do not enter the prompt as a user turn). The greeting row's meta survives.
- Variants are settings, not slots: `chat_info.greetings` + `settings.greeting_index`. The greeting card uses the settings path, not `slot_select` (D-H/AMD-4). R2-R5 are absent on a greeting; R1 and R6 apply.
- Older greeting rows from previous scenarios have no source array; they are sealed (no variant control). Deleting a greeting uses the bounded turn delete; it does not clear `settings.greeting_index`.
- While a text job is live, a scenario/greeting patch that would rewrite or append the current boundary is refused (`409`); queued-work cancellation stays, but a running generation is not dropped.

**Branch**

- `POST /branch` `{turn_id, name?}` copies rows with `position <= target.Position` in one transaction, remaps ids/parents/meta, copies settings/roster/favorites/lorebook/images, and opens a new engine (`branch.go:32-152`; `storage/branch.go:37-181`). No change is required for F12 except tests: a branch can cut mid-turn; the destination's overlay is derived from its own history and renders a shorter tail, never "broken" (SR-11). Greeting rows are copied if within the cutoff; the destination derives their boundary from `origin`.

**Move**

- `MoveChatTurn` `turns.go:193-232` calls the storage rebalance (`storage/chatlog_position.go:21-100`), marks all prompts stale, drops the live turn. Add the M-21 guard (refuse when the moved row or its `before` destination is at/after `rangeStart` while live), drop placeholders whose anchor row moved, and publish `history_patch` for the moved row (position change) before/with the overlay reset. The moved row's `parent_id` clearing at `before=0` (`turns.go:209-220`) stays; F25 crossing a boundary is a derived-order change, not a schema change.
- The reader anchor survives by row id; the client re-sorts on `history_patch`.

---

## 5. Reused modules and libraries

No new dependency.

| Need | Reuse |
|---|---|
| Transactions, locks | `storage.beginWrite`, `lockChat` (`chat.go:121-127`), `BeginRead`/`BeginChatRead`; one transaction per logical mutation. |
| Image re-anchoring | `reanchorImagesForTurnsTx` / range re-anchor in `storage/chatlog_delete.go:53-98,214-222`. |
| Parent cleanup | `cleanParentIDsForTurnsTx` `:103-159`; `parent_id` self-FK. |
| FTS | existing chatlog triggers (`migrations.go:981-1014`); no explicit search code. |
| Seq/ring/events | `TurnManager.publishLocked` `turnmanager.go:666-682`; keep the 512-event ring and 256-subscriber buffer. |
| Scroll | `scroll.Manager.Window`/`RenderProfile`, `rebuild`, `allocateBudget`, `refreshPromptCache`; extend with `Main`. |
| Test fixtures | `newStack` `chat_test.go:73`, `newReplyStack` `reply_test.go:62`, `fakeTransport` `reply_test.go:18`, `waitSyncEvent` `chatsync_test.go:509`, `pinChatServer` `httpapi/chatsync_test.go:40`, golden pattern `prompt_golden_test.go:19-48`. |
| Docsgen | literal `.Handle`/`.HandleFunc` patterns in `httpapi`; `route(...)` for request docs. |
| Windows/Go commands | root `AGENTS.md`: prepend `C:\Program Files\Go\bin`; run from `server/`. |

Do not add a candidate table, a turn column, a second overlay, a second payload builder, or a second delete path.

---

## 6. Phases

Phase note: S1 is locked in full. S2-S5 are confirmed at the S1 exit gate rather than redesigned; the UI program gates them per [ui-integration-lock.md](ui-integration-lock.md) I-22. Each phase is independently verifiable. The Lit UI remains the shipped default until the D-169 server changes land; afterward it is a source reference only, not served, tested, or promised runnable. No compatibility shim is added for it.

### Phase S1 - Boundary truth, overlay owner, payload main, write order (UI B1 partner)

**Goal.** One scope owner; no user row in the buffer; the user row is written after dispatch; the payload carries a main text or turn reference and strips refs; party/follow-up prompts stop duplicating the main; greeting is a boundary. This is the server half of UI Phase B1; **do not land TR-15 without the UI B1 grouping change** (D-169 forbids separating the payload builder and the UI grouping).

**Status:** COMPLETE (2026-12-12), landed in two verified runs with P3A B1.

- **S1-A - scope owner (landed):** new `chat/turnoverlay.go` (`isBoundary`, `turnEdgeAfter`/`inTail` on `(position,id)`, `deriveTurnScope` from one full-history read, `deriveTurn`, `ensureDerived`); `SyncSnapshot` captures `epoch`/`seq` before reads, anchors on the boundary row (greeting included) and dedupes history by id; `SelectCurrentCandidate`/`regenerate`/`delete` read the overlay; `consumeActiveTurnLocked` -> `settleTurnLocked` behind `settleOnSealLocked`; `deriveCurrentTurn`, `currentTurnStart`, `currentTurnContains`, `currentTurnRows` deleted (grep clean). Verification: `go build`/`go vet` clean, `go test ./src/chat ./src/httpapi ./src/scroll` 513 pass.
- **S1-B - payload main and write order (landed):** `scroll.Main` (`MainContinue` is the zero value so every pre-existing `Window{}` pull is byte-identical, `MainText`, `MainTurnRefs`) resolved inside scroll from its own turn list; refs truncate history and force a delete-shaped rebuild; `allocateBudget` takes the resolved main (no newest-user scan); `MainBlock(role,text)` is the one main constructor (replaces `appendProfileMainReply`); greeting is a boundary in `groupTurns`; `PrefixHash`/`PromptCacheKey` stay prefix-derived while `mainKey` gates `previousResponseID`; reply runs payload -> dispatch (deltas gated on `ready`) -> `settleOnSealLocked` -> user row at `MAX+1000` -> `BeginWithUser` (committed identity slot, no candidate) -> `start` -> deltas -> commit; party/follow-up use `MainTurnRefs{[primary]}` and strip after it; continue uses `MainContinue`, stage key `main:continue`, `meta.slot="main"` + `phase="continue"`, `origin=""`; `runInboundCommands` split pre-payload (`/db`) vs post-row (`/lastreply`, `/image`). Verification: 533 scoped invocations and `go test ./src/...` with 0 failures; F1/F2/F2-seal/F3/F4/F9/F19 cases plus the F1->F2->F3 golden; existing prompt goldens unchanged.

**S1 deviations (recorded, binding on later phases):** `BeginTurn` deleted (zero callers; it minted a `user` candidate, which M-2 forbids) - `BeginWithUser`/`BeginWithAnchor` replace it. A boundary identity slot carries **zero** candidates (clients read the DB row; the React projection already did). User-tail continue is refused with the additive `generate_required` code (O-3 restrict). `SyncSnapshot` still prefers a live turn over a boundary-only derive; the boundary-query-only path is S2. `PreviewPayload` still appends the draft as a chat-turn block (no `MainText` CT) - not gated by S1, tracked for S2.

**Files**

- New `server/src/chat/turnoverlay.go`: scope derivation, stage/candidate/placeholder state, snapshot, token boundaries, begin variants (`BeginWithUser`, `BeginAtBoundary`).
- `server/src/chat/turnmanager.go`: remove scope computation; keep the mutex/seq/ring; delegate stage/selection state; add settle hooks (S2 may fill the cancel path, but S1 adds the token/boundary reset).
- `server/src/chat/sync.go`: delete `deriveCurrentTurn`; snapshot `current_turn` from the overlay; remove the bounded-window derivation.
- `server/src/chat/turn_commit.go`: delete `EnsureDerived` frontier use; selection/commit read the overlay; commit at reserved positions.
- `server/src/chat/reply.go`: payload-then-boundary order; `start` after the row; main text; party/follow-up main refs.
- `server/src/chat/continue.go`: `MainContinue`; `BeginAtBoundary`; `meta.phase="continue"`; no user slot; tail stays.
- `server/src/chat/regenerate.go`: remove local frontier helpers; use the overlay; keep the in-place path only until S3 (mark the S3 replacement).
- `server/src/chat/universe_prompt.go`, `chat/generation.go`, `chat/prompt_identity.go`: pass `Main`; scene/lookahead seam; no duplicate main.
- `server/src/scroll/window.go`, `scroll/engine.go`, `scroll/rebuild.go`, `scroll/allocate_budget.go`, `scroll/allocate.go`, `scroll/profile.go`: `Main` type; history filter/strip; CT accounting; greeting boundary in `full_round`; main-role block; cache identity.
- `server/src/chat/party_turns.go`, `party_universe.go`: main refs, strip/dedupe, stage positions; no behavior change to modes.
- `server/src/chat/turns.go`: manual append uses `Settle(seal=true)`; greeting boundary helper.
- Tests: `chat/turnflow_test.go` (start with F1, F2, F3, F4, F9, F13, F19 server invariants), `chat/turnflow_golden_test.go` (F1->F2->F3 seed), `scroll` tests for main text/ref/continue, `httpapi` snapshot/start-order tests, a same-position scope test, an inbound-command ordering test, and a snapshot-consistency test.

**Invariants**

- Exactly one function computes scope; `grep` finds no `currentTurnStart`, `deriveCurrentTurn`, or ad-hoc newest-user anchor outside the overlay.
- Scope, regenerate delete, and bounded delete compare `(position, id)`, not position alone.
- The buffer never contains a `role=user` row; a boundary is always a DB row.
- The user row is written after payload dispatch and before any delta/commit; `start` follows the row.
- `MainText` adds no row at build time; `MainTurnRefs` strips the ref and everything after; `MainContinue` strips nothing.
- `PrefixHash`/`PromptCacheKey` stay prefix-derived; the main key only gates the response id.
- Inbound commands that affect the prompt run before the payload; row-dependent commands run after the boundary write.
- A greeting row is a boundary in the overlay, in `groupTurns` full_round, and in CT selection.
- Party/follow-up prompts contain the main text exactly once.
- No turn counter, no turn column, no persisted pending flag.

**Verification**

```powershell
cd server
$env:Path = "C:\Program Files\Go\bin;" + $env:Path
go test ./src/chat ./src/scroll ./src/httpapi -run 'TestTurnFlow|TestChatSync|TestReply|TestPrompt|TestUniverse|TestParty|TestContinue'
go build ./...
go vet ./...
```

**Exit.** F1/F2/F3/F4/F9/F13/F19 server cases pass; UI B1 can consume the real overlay annotation; report rows written per step, overlay state, payload main evidence, and any divergence from 6.4. Stop here; do not start S2 without review.

### Phase S2 - Settlement, stop, debounce, terminals, guards (UI B2 partner 1)

**Goal.** A stop leaves a complete visible turn; selection is debounced but the annotation is immediate; every slot has a terminal; `slot_error` is reachable; party parse failures follow C-1; edit/delete/move/select respect M-21; continue carries `meta.phase`.

**Status:** COMPLETE (2026-12-12). Verification: `go build ./...`/`go vet ./...` exit 0; `go test ./src/chat -run 'TestTurnFlow|TestJob|TestParty|TestChatSync|TestSwipe'` exit 0; `go test ./src/httpapi -run 'TestJob|TestChatSync'` exit 0; `TestTurnFlowStopCompletes`, `TestTurnFlowFailureBeforeCommit`, `TestPartyGroupedParseFailure`, `TestSwipeDebounceOneWrite`, `TestChatSyncSlotTerminal` (5 subtests), `TestTurnFlowEditRefusedDuringGeneration` pass. S3 (regenerate rewrite, bounded delete, candidate delete) not started.

**Files**

- `chat/turnoverlay.go`, `chat/turnmanager.go`: `Settle(seal)`, terminal publication, `slot_remove`, debounced selection state, candidate lookup.
- `chat/turn_commit.go`: selection schedules the write and flushes it.
- `chat/jobs_views.go`, `jobs_schedule.go`, `jobs_submit.go`, `chat/reply.go`, `continue.go`, `party_turns.go`, `party_universe.go`: cancel hooks, terminal ordering, parse failure policy, main/party error emission.
- `chat/turns.go`, `storage/chatlog_edit.go`: edit/delete/move guards; `meta.phase="continue"`; scroll notify on greeting rewrite; clear `summary` on a text change so `allocateBudget` cannot prefer a stale summary over the edit.
- `httpapi` only if the selection semantics need a response field; no new route except S3's candidate delete (keep S2 route-free).
- Tests: F10, F11 (server-side), F13 debounce/flush, F3 stop-and-send server part, F4/F10 party error, F15/F16/F18 no-row invariants, M-21 guards, text-job admission (reply while party/continue live), and summary clear on edit.

**Invariants**

- Cancel commits the selected/streamed prefix at its reserved position, drops empty placeholders, clears pending/token, keeps candidates, emits no marker.
- Every `slot_start` has exactly one terminal; `party:group` never leaks; malformed grouped sections commit raw text as one generic party response + error.
- Selection publishes `slot_select` immediately; the row write is one coalesced write after 300 ms, flushed on seal/stop/new generation/close.
- `meta.phase="continue"` on continue rows; `origin` stays empty.
- A text edit clears compression and summary (or marks summary stale); `allocateBudget` never prefers a stale summary over edited text.
- A new text job refuses while another text job is live in the same chat; the client Stop & Send owns the cancel.
- Active-generation guards return `409` with the conflicting job; older committed-row deletes remain allowed.
- The event set stays additive (`slot_remove` is a new name); the React B2 client handles `slot_remove`. The Lit tree is reference only after D-169 lands, not tested or promised runnable.

**Verification.** Scoped `go test ./src/chat -run 'TestTurnFlow|TestJob|TestParty|TestChatSync|TestSwipe'`; `go test ./src/httpapi -run 'TestJob|TestChatSync'`; `go build`/`vet`.

**Exit.** `stop-completes`, `failure-before-commit`, `party-grouped-parse-failure`, `swipe-debounce-one-write`, `slot-terminal`, `edit-refused-during-generation` pass. Report.

#### S2 execution spec (locked 2026-12-12)

**Settlement primitive.** `Manager.settleLocked(ctx, chatID, token, seal)` (caller holds `lockChat`) wraps `TurnManager.settleTake(chatID, token)`. `settleTake` runs under `tm.mu`: token-checked (`token==""` operates on the live turn; mismatch is a no-op); clears the turn token; classifies every uncommitted slot as a commit (non-blank selected text) or a drop (blank or errored); sets `Pending=false` on all; removes dropped slots publishing `slot_error` (when `Slot.Error`/`Slot.Code` is set) then `slot_remove`. Row writes happen after `tm.mu` releases (lock order chat -> storage -> tm.mu). Each commit: `AppendChatTurnAtMeta` at `Slot.Reserved` (mirror `commitReplySlot`) then `settleCommit` -> `slot_final` + `turn_committed` + `slot_complete`. `seal=true` also `DropTurn` (publishes `current_turn_closed`); `seal=false` keeps the overlay current with candidates intact. No `meta.extra.stopped`, no partial flag.

**Terminals.** `Observe` stores `Slot.Error`/`Slot.Code` instead of publishing `slot_error`; `DropSlot` is the single emission point (`slot_error` then `slot_remove`). Every `slot_start` ends in exactly one of `slot_complete` (row) or `slot_remove` (no row). Main stream/blank failure emits `ReplyEventError` then `DropSlot(main)`; suppressed/blank-visible emits `DropSlot(main)` only. Party/universe error sites emit `PartyError` before `DropSlot`; `party:group` is added before `PartyStart` and terminated on every path. Stop settlement runs in a deferred `settleStop(withoutCancel(ctx), chatID, token)` inside `generateMainReply` after the token exists, so it precedes `finish`'s `cancelled`/`job_done`.

**C-1 grouped parse failure.** Grouped output that parses to zero `<turn>` blocks with non-blank raw text commits that text as one assistant row under `party:group` (member `nil`, `origin=party`, `phase=party`) and returns a parse error so the job ends `error` (forward notice). Empty output drops the group slot with no error. Never fabricate a speaker.

**Debounce.** `candidateSelectDebounce = 300 * time.Millisecond`; `SelectCurrentCandidate` publishes `slot_select` immediately, schedules one coalesced `(chatID, slotKey)` write via injectable `Manager.selAfter` (`time.AfterFunc` default), and returns the committed row view. Flush writes `UpdateChatTurnContent`, `history_patch`, `MarkPromptStaleFrom`, `notify(ChangeEdited)`. Flush on settle/seal, stop, new generation (continue), and `CloseSession`; expose `Manager.FlushSelections(ctx, chatID)` for close/tests.

**M-21.** `ensureMutable(ctx, chatID, rowID, op)` returns `apperr.ErrBusy` (409) naming the live job kind/id when a queued/running text job exists and the target position is `>= rangeStart` (live overlay boundary `Turn.Position`, else derived boundary). Move also checks the `before` destination. Text-job admission refuses a new text job while another live text job exists in the chat. Older committed-row delete stays allowed.

**Storage/docs.** Text edit clears `compressed`/`compressed_text`/`summary` (`EditChatTurnText`); greeting-index rewrite notifies `ChangeEdited`; no prompt-stale mark for a greeting.

**Test drift.** The S2 `-run` regex misses the primary sync suite (`TestSync*`, `TestSelectCurrent*`, `TestContinue*`, `TestF1..F19`, `TestReply*`). New S2 cases are named `TestTurnFlow*`/`TestParty*`/`TestSwipe*`/`TestChatSync*`/`TestJob*`; verification additionally runs those existing families.

### Phase S3 - Destructive regenerate, bounded delete, candidate delete (UI B2 partner 2)

**Goal.** R2-R6/F20-F24 are real operations on one primitive; deleting a boundary removes exactly its turn; unselected candidates can be deleted; all destructive paths are guarded and publish consistent events.

**Status:** COMPLETE (2026-12-12), landed in three verified runs. Verification: `go build ./...` and `go vet ./...` exit 0; scoped `go test ./src/chat ./src/storage ./src/httpapi -run 'TestRegenerate|TestDelete|TestTurnFlow|TestChatSync|TestParty|TestCandidate'` exit 0; full `go test ./src/... -count=1` exit 0; docsgen regenerates the new route and `go run ./cmd/docsgen -root .. -check` exits 0 (R10 now allows the tracked `docs/AGENTS.md` standards file at the docs root). Exit cases: `TestF5RegenerateResponse`, `TestF5FollowupOnly`, `TestF20RegenerateTurn`, `TestF21RegenerateParty`, `TestF22GenerateReply`, `TestF23RegenerateOlder`, `TestF8BoundedDelete`, `TestF8RangeDelete`, `TestF24DeleteResponse`, `TestF24DeleteCandidate`, `TestDeleteCandidateRoute`, `TestDeleteOldTurnKeepsLiveTurn`, `TestRegenerateGreetingRefused`, `TestRegenerateBusyRefused`, `TestRegeneratePartyGenerateMapsR3`, `TestDeleteChatTurnRangeTies/Ties/Slices/Images/ImageNullAnchor/Parents/ImageTie`.

**S3 deviations (binding on S4/S5).**
- `StartParty` enqueues a zero mask so entry resolution computes the R3 mask; an explicit mask only narrows. `regenerate` is the only caller of the delete primitive.
- R3 refuses an older primary ("regenerate the turn boundary instead"): R3 is the current-turn party block, and an older turn is F23/R4 through its boundary. Party rows are always regenerated as a block.
- Regenerate emits no `SwipeInfo`: a new row starts at `1/1` and the `current_turn_reset` carries the whole slot state, so a swipe index would describe a candidate list that no longer exists.
- The primary stream is opened by the caller and consumed by `runMainStage`, preserving reply's dispatch-before-boundary order (F19) while regenerate dispatches before `BeginWithAnchor`.
- `DeleteChatTurnsAfter` is an additive second entry over the single `deleteChatTurnsWhere` transaction: a half-open `[lo, hi)` cannot express "strictly after" without an `id+1` hack. No image/parent/delete logic is duplicated.
- A settings patch that seals the turn flushes the debounce before dropping the overlay (S2's flush list implied it; the row write was previously lost).

**Files**

- `chat/regenerate.go`: rewrite as `regenerate(afterTurnID, stages)`; delete-then-generate; new token; stage mask; no in-place `UpdateChatTurnContent`/`AppendCommittedCandidate` path.
- `chat/reply.go`/`jobs_submit.go`/`jobs.go`: stage-mask job, request validation, `Generate reply` (R5) through the same primitive.
- `chat/delete.go`, `chat/turns.go`: bounded `DELETE /turns/{id}`, range `history_delete`, edit leases, snapshot-consistent close.
- `storage/chatlog_delete.go`: `DeleteChatTurnRange`; image re-anchor; parent cleanup.
- `httpapi/reply_routes.go`, `turn_routes.go`, `sync_routes.go`, `httpapi.go`: new `/regenerate` request, candidate delete route, bounded delete behavior; literal patterns; `route(...)` where request docs are wanted.
- Tests: F5, F8, F20, F21, F22, F23, F24; kept-candidate preservation for R3/F5-followup; `(position,id)` range tests; HTTP route tests; docsgen.

**Invariants**

- One primitive: `regenerate` = delete `(position, id) > (after.Position, after.ID)` then run the stage mask. R2/R4/R5 differ only by the tail; R3 keeps the primary; F23 is the older variant.
- Delete commits before notify/publish; `ChangeDeleted` reaches scroll before any new append; `history_delete` precedes `current_turn_closed`/reset; a snapshot at close is consistent.
- Bounded delete is `[position, nextBoundary.position)`, never the later turns; a response delete is one row; images re-anchor; parents clean; FTS triggers fire; leases clear.
- Candidate delete is one buffer transaction, reindexes, publishes a reset; a committed response delete uses the row route.
- Greeting is not a regenerate target; R1/R6 still apply.
- No second regenerate path; `POST /party/generate` maps to R3 or is retired (section 11).
- New routes are visible in `docs/generated/routes.md`; request shapes documented where `route(...)` is used.

**Verification.** Scoped `go test ./src/chat ./src/storage ./src/httpapi -run 'TestRegenerate|TestDelete|TestTurnFlow|TestChatSync|TestParty'`; storage range tests; `go run ./cmd/docsgen -check`.

**Exit.** `regenerate-last-reply`, `regenerate-whole-turn-cascade`, `regenerate-from-here`, `regenerate-party-block`, `generate-responses-broken`, `bounded-turn-delete`, `delete-one-response`, `candidate-delete` pass. Report.

#### S3 execution spec (locked 2026-12-12)

Live anchors, verified 2026-12-12: `RegenerateTurn` `chat/regenerate.go:17` (+ `updateRegeneratedTurn:172`, `regenerateKeepThroughRow:157`); in-place commit `UpdateChatTurnContent:196` + `AppendCommittedCandidate:200`; `StartRegenerate(turnID)` `jobs_submit.go:23`; request `{turn_id}` `reply_routes.go:74`; `StartParty(member)` `jobs_submit.go:56`; `DeleteTurn` `turns.go:174`; `DeleteTurnsFrom` `delete.go:15`; `DeleteChatTurnsFromPositionWithImages` `storage/chatlog_delete.go:172` (position-only, open-ended); `ensureMutable` `guards.go:17`; `SelectCurrentCandidate` `turn_commit.go:66`; `BeginWithUser:199`/`BeginWithAnchor:208`; `settleStop` in `generateMainReply` `reply.go:212`. No `TurnEdge`, `DeleteChatTurnRange`, stage mask, or candidate-delete route exists; a range delete ends in `DropTurn` (`delete.go:72`) with no `history_delete`.

**Entry resolution.** `after_turn_id` alone selects the entry; explicit `stages` may narrow the default mask and never widen it. Greeting target -> `ErrValidation` (M-19; R6 delete only). A row id is not a position: all comparisons use `(position, id)`.

| Target row | Entry | Default mask |
|---|---|---|
| user boundary, >=1 row after its edge | R2/R4, F23 when older | primary + party (if party configured) + followup (if party requested and universe response is not `user`/deferred) |
| user boundary, no row after its edge | R5 | same mask; no delete step |
| primary (`meta.slot="main"`) | R3 (= D-084) | party + followup when enabled; primary kept |
| last party row of the turn (F5 follow-up) | F5-followup | followup only; primary and party kept |
| any other party/universe row, system, injected, greeting | refused | `ErrValidation` naming the rule |

Explicit stages: `party` refused when party is not configured; `primary` refused unless the target is a boundary; `followup` refused when the universe response is `user`/deferred or the resulting turn has no party rows. Parse `["primary","party","followup"]`; unknown name -> validation. A single party member is never a target (R1 or R3 instead).

**Storage (one transaction, one logic path).** New in `storage/chatlog_delete.go`:

```go
type TurnEdge struct { Position float64; ID int64 }
func (m *Manager) DeleteChatTurnRange(ctx, chatID int64, lo TurnEdge, hi *TurnEdge, includeImages bool) (ids []int64, images []ImageRecord, err error) // [lo, hi)
func (m *Manager) DeleteChatTurnsAfter(ctx, chatID int64, edge TurnEdge, includeImages bool) (ids []int64, images []ImageRecord, err error)          // (position, id) > edge
```

Both call one unexported `deleteChatTurnsWhere(ctx, chatID, where string, args []any, includeImages bool)`: `beginWrite` -> `SELECT id FROM chatlog WHERE <where> ORDER BY position, id` (empty -> zero values) -> `reanchorImagesForTurnsTx` (keep) or `deleteImagesForTurnsTx` -> `cleanParentIDsForTurnsTx` -> `DELETE FROM chatlog WHERE id IN (...)` chunked 400 -> commit. Predicates: after = `(position > ? OR (position = ? AND id > ?))`; range = `(position > ? OR (position = ? AND id >= ?)) AND (position < ? OR (position = ? AND id < ?))`. `hi == nil` means unbounded. Plan line 330 names only the range entry; `DeleteChatTurnsAfter` is additive because a half-open `[lo, hi)` cannot express "strictly after" without an `id+1` hack, and it reuses the same tx helper (no second delete logic, no image/parent code duplicated).

**`regenerate` primitive.** `chat/regenerate.go` is rewritten around `func (m *Manager) regenerate(ctx context.Context, chatID, afterTurnID int64, stages StageMask, emit func(ReplyEvent) error) error`; `RegenerateTurn`, `updateRegeneratedTurn`, `regenerateKeepThroughRow`, `isReactionTarget`, `slotLegacyKey` are deleted. Keep `targetResponseTarget`-equivalent mapping and the actions/`applyResponse` pipeline by moving them into the extracted stage.

1. `lockChat`; load `after`; resolve entry + `StageMask` against settings; refuse greeting/other targets.
2. Refuse when `jobs.liveTextJob(chatID)` exists (`apperr.ErrBusy` naming the job); regenerate never cancels. `FlushSelections(ctx, chatID)`.
3. `kept := turns.KeptSlots(chatID, afterEdge)` for R3/F5-followup (R-3); nil for R2/R4/R5/F23.
4. `store.DeleteChatTurnsAfter(ctx, chatID, afterEdge, false)` - images re-anchor, keeps files. Empty result is legal (R5).
5. Same lock, after commit: `MarkPromptStaleFrom(after.Position, false)`; `clearEditLease` for each deleted id; `TouchActivity`; `turns.PublishHistoryDelete(ids...)`; `notify(Change{Kind:ChangeDeleted, OldestTouched: ids[0]})`; `turns.DropTurn(chatID)` (publishes `current_turn_closed`). Order: commit -> stale/lease/activity -> scroll notify -> `history_delete` -> `current_turn_closed`. Unlock.
6. Build the payload with `scroll.Main{Kind: MainTurnRefs, TurnIDs: []int64{after.ID}}`; the ref and everything after are stripped (M-20). Dispatch the provider stream before minting the token (TR-3 shape, no row write here).
7. `lockChat`; `turns.BeginWithAnchor(chatID, anchorRow, anchorKey, "main", mainPosition, mainMeta, kept)` where anchor = the boundary for R2/R4/R5/F23/R3 and the last party row for F5; `mainPosition` = `after.Position+1000` for boundary entries, the kept primary position for R3, and no main slot for F5. The begin publishes one `current_turn_reset` carrying kept slots (candidate ids unchanged), skips the pending main slot when a kept `main` exists, and returns the new token. R3 reserves party slots at `primary.Position + seq*1000`; F5 reserves one `universe:1` at the existing follow-up position. Unlock.
8. Primary stage (R2/R4/R5/F23 and no-kept-main cases): `runMainStage` with the minted token/slot/position; party/followup stages run through `runPartyPhases` with the same token and `StageMask`. R3 calls `runPartyPhases` with `Party:true, Followup:<mask>` and no primary. F5 calls `runUniversePhase` directly with the existing party results (no party stream, no new main).
9. Defer `settleStop(withoutCancel(ctx), chatID, token)` for every entry (TR-5 applies to regenerate and party phases now). A stage failure after the delete leaves the deletion standing and the turn complete-but-short; the error is the job's attempt error; no repair call is made.

**Primary stage extraction.** New `chat/reply_stage.go`: `type mainStage struct { Token, SlotKey string; Position float64; Member int64; Gen *generation; Built *builtPrompt; Stream io.ReadCloser; Channel regex.Target; ReplyCtx replyContext }` and `func (m *Manager) runMainStage(ctx, chatID int64, st mainStage, emit func(ReplyEvent) error) (storage.ChatTurn, string, error)`. It is the existing `generateMainReply` body from `emit(ReplyEventStart)` through `commitReplySlot` + `runGeneratedCommands` + `PublishHistoryPatch`, moved verbatim (no rewrite of stream/retract/action logic). `generateMainReply` calls it after the boundary write + begin; `regenerate` calls it after step 7. No second stream/commit path.

**Kept candidates.** `TurnManager.KeptSlots(chatID int64, edge TurnEdge) []*Slot`: clones, under `tm.mu`, every slot whose committed row or reserved position is at/before the edge, with candidates/index/committed/reserved/meta intact. `BeginWithAnchor` gains a trailing `kept []*Slot` (reply/continue pass nil) and installs the clones before its single reset publish; kept candidate ids keep their existing form so `slot_select` stays valid. Only deleted/regenerated stages lose candidates.

**Job wiring.** `jobSpec` and `Job` gain `stages StageMask`; `StartRegenerate(ctx, chatID, afterTurnID int64, stages StageMask, requestID string)`. `StartParty(ctx, chatID int64, requestID string)` drops `member`, enqueues kind `regenerate` with the R3 mask, and the party runner resolves the current turn's committed primary row (live overlay, else derived scope) then calls `regenerate` with the R3 mask; no primary -> `apperr.ErrGenerateRequired`. `POST /party/generate` therefore has exactly one implementation (R3); `partyGenerateRequest.member` is removed. The regenerate runner calls `regenerate`; the reply runner is unchanged.

**Bounded turn delete.** `chat.DeleteTurn` (`turns.go`): load row; `ensureMutable`; a boundary row (`isBoundaryRow`: `role=user` or `origin=greeting`) deletes `[rowEdge, nextBoundaryEdge)` via `DeleteChatTurnRange` (unbounded when no later boundary), a response row deletes one id via `DeleteChatTurn`. `nextBoundaryEdge(turns, row)` reuses the overlay's boundary predicate over one full-history read. After the commit: `MarkPromptStaleFrom(row.Position, true)`, clear edit leases for every deleted id, `TouchActivity`, `PublishHistoryDelete(ids...)`, `notify(ChangeDeleted)`, and `DropTurn` **only when the deleted range covers the live/derived turn's boundary** - deleting an older sealed turn must not drop a live overlay.

**Range delete.** `DeleteTurnsFrom`: `CancelChat` first (stays), then lock, resolve start, delete (existing include-images flag), `MarkPromptStaleFrom(inclusive)`, clear leases, `TouchActivity`, notify, `PublishHistoryDelete(ids...)`, then `DropTurn`. `history_delete` precedes `current_turn_closed` on every delete path.

**Candidate delete (C-2).** Route `DELETE /chats/{id}/sync/slots/{slot}/candidates/{candidateID}` (literal, `handleErr`, no body -> not `route(...)`); `Manager.DeleteCandidate(ctx, chatID int64, slotKey, candidateID string) (index, total int, err error)`; storage read for a committed-row delete. Existing slot-key strings are passed through untouched. Under `tm.mu`, `TurnManager.DeleteCandidate(chatID, key, candidateID) (removed Candidate, index, total int, ok bool)` removes and reindexes (`index > removed -> index-1`; `index == removed -> clamp to the new length`; empty list -> `index=0`). Refuse with `apperr.ErrBusy` while a text job is live in the chat (no active generation may see its buffer change). `FlushSelections` runs first so committed == selected. Deleting an unselected candidate publishes one `current_turn_reset` (full slots, new seq). Deleting the selected/committed candidate with remaining candidates deletes the row through the R6 single-row path, selects the clamped index, and lets the normal debounced write persist it; deleting the last candidate removes the row, drops the slot (`slot_remove`), and leaves the turn empty (R5 precondition, not an error). The HTTP response returns `{index,total}`. No `slot_candidate_remove` event is added.

**R1 reachability note.** Destructive regenerate plus "new rows start at `1/1`; deleted candidates are unrecoverable" (4.5 step 5, F5 row "variants") means a regenerated stage holds one candidate. The only multi-candidate stages are kept predecessors (R3/F5/R-3) or a test-seeded buffer; no production path mints a second candidate on a new row. R1 selection + the 300 ms debounce stay implemented and tested (seeded buffer), but F13's swipe surface has no S3 production path. S5 signs this consequence or reopens the model; S3 does not invent candidate retention to fake it.

**Non-goals.** No schema change; no candidate table; no new event names; no UI edits (`webui/**` untouched); no `slot_candidate_remove`; no auto-cancel on regenerate; no per-member regenerate target; no API version bump.

### Phase S4 - Greeting, branch, move, full conformance harness, docs

**Goal.** Close the remaining flow rows, make the flow table executable, and update the present docs. No UI implementation.

**Files**

- `chat/greeting.go`, `chat/settings.go`, `chat/turns.go`: greeting boundary/notification/variant target; current-scenario constraint; delete behavior.
- `chat/branch.go` and tests: F12 verification; no copy change unless a test exposes a gap.
- `chat/turns.go`/`storage/chatlog_position.go`: F25 guard/event; no schema.
- `chat/turnflow_test.go`, `chat/turnflow_golden_test.go`: one case per F id that has a server invariant; golden traces for F1->F2->F3->F8; `-update` pattern.
- `scripts/check-turnflow-ids.ps1`: parse the model table, Go test names, and (when present) `webui/app-react/src/chat/stream/project-stream.test.ts`; fail on a missing F id; integrate into `scripts/check.ps1` at the final gate.
- Docs: `docs/subsystems/chat.md`, `chat-reply.md`, `prompting.md`, `prompting-scroll.md`, `generation.md`, `http.md` (route family only); `docs/generated/*`; `PLAN.md`/changelog.

**Invariants**

- F1-F25 each have a server-side assertion where a server fact exists; client-only rows assert the server invariant (F14 no chat before create; F17 no synthesized boundary; F19 no row before dispatch; F18 no lore row).
- Greeting index changes notify scroll; appended greeting is a boundary in overlay and grouping; older greetings are sealed.
- Branch cut mid-turn renders shorter, not broken; move re-derives membership and survives by row id.
- `scripts/check-turnflow-ids.ps1` passes server-side; the TS side is pending until `webui/app-react` exists and is enabled in the final review.
- All docs reflect the implemented contracts; no stale "newest prompt plus later rows" or "append user before payload" lines.

**Verification.** Full `go build ./...`, `go vet ./...`, `go test ./...`, `go test -race ./...`; coverage `go test ./src/... -coverprofile=...` + `go run ./cmd/covercheck`; docsgen `-check`; flow-id script.

**Exit.** Full server harness and docs; report the F-id matrix. Stop for the final review.

#### S4 execution spec (locked 2026-12-12)

**Live anchors (verified 2026-12-12).** `greetingSeedFromSettings` `chat/greeting.go:30`; `InitChatSession` `storage/session_write.go:34` (seed at `:65`); `appendScenarioGreetingLocked` `chat/greeting.go:65`; `applySettingsLocked` `chat/settings.go:305`; settings notify `chat/settings.go:88`; greeting patch `chat/settings.go:80-87`, `:320-332`; `syncGreetingTurnLocked` `chat/turns.go:64`; `DeleteTurn` `chat/turns.go:228`; `MoveTurn` `chat/turns.go:266`; `MoveChatTurn` `storage/chatlog_position.go:21`; `BranchSession` `chat/branch.go:32`; `CloneChatBranch` `storage/branch.go:37`; `ensureMutable` `chat/guards.go:17`; `rangeStart` `chat/guards.go:42`; `isBoundary` `chat/turnoverlay.go:15`; `nextBoundaryEdge` `chat/turns.go:180`; `publishDeletedRowsLocked` `chat/turns.go:197`. Absent: `scripts/check-turnflow-ids.ps1`; greeting-append `ChangeAppended`; greeting/settings live-job 409; move-to-end live guard; move `history_patch`; `(position,id)` branch cutoff.

**Decisions (binding).**

| ID | Decision |
|---|---|
| S4-D1 | Scenario-change append notifies `ChangeAppended` and greeting rewrite notifies `ChangeEdited`; `PublishHistoryPatch` targets the written row only. Remove the generic last-row greeting patch in `UpdateSettings` when it duplicates the rewrite patch. |
| S4-D2 | Greeting/scenario mutation while a text job is live is refused `ErrBusy` (kind/id in the message) when the row to rewrite or the append position is at/after `rangeStart`; `ClearQueued` stays. |
| S4-D3 | Branch cutoff is `(position,id) <= (target.Position,target.ID)` (R-1 tie-break). A same-position higher-id row after the target never copies. |
| S4-D4 | `MoveTurn` refuses `before=0` while live (the tail is inside the live range). An allowed older-row move preserves the live overlay: no `DropTurn` while a text job is live; `DropTurn` only when no live turn. |
| S4-D5 | Move publishes `history_patch` for the moved row after the storage commit and before the overlay reset/close. |
| S4-D6 | The model doc has no literal `F17` token (only the `**17. autopilot**` flow-section heading), so the checker derives required ids from 6.4 first-cell rows, doc `F<id>` tokens, and the 6.4 numbered flow-section headings; required is the contiguous range `1..max`, and a model-side gap throws before the Go check. |
| S4-D7 | TS flow ids were pending until the P3A/P3B renames land; a partially-tagged TS file fails. **Amended in S5:** the checker scans the four React flow suites (`chat/host/stream-flows.test.tsx`, `chat/host/lifecycle-flows.test.tsx`, `chat/stream/stream-scenarios.test.tsx`, `chat/stream/project-stream.test.ts`), matches `F<id>` titles with a non-digit lookahead, and reports the landed count; missing TS ids are fatal only under `-RequireTs`, which is the P6 cutover gate and is not wired into `check.ps1`. |
| S4-D8 | F-prefixed cases may live in the owning package's test file (HTTP/scroll facts) instead of `chat/turnflow_test.go`; the checker scans every `server/src/**/*_test.go`. |
| S4-D9 | The golden trace extends to F1->F2->F3->F8 as `turnflow_f1_f2_f3_f8.golden`; the shorter golden is deleted. |

**S4-A greeting (`chat/greeting.go`, `chat/settings.go`, `chat/turns.go`).**

- `appendScenarioGreetingLocked` returns the written row and `appended bool`; `applySettingsLocked`/`UpdateSettings` publish `ChangeAppended` (new boundary) or `ChangeEdited` and one `history_patch` for that row. No prompt-stale mark.
- Live guard per S4-D2 inside the settings path (rewrite row or `tail.Position+1000` append against `rangeStart`); refusal names the job kind/id and leaves the job running.
- Fix the false comment at `chat/session_create.go:129-131` (the greeting row is written by `InitChatSession`).
- Variants stay on `chat_info.greetings` + `settings.greeting_index`; no greeting candidate list is minted; older greeting rows stay sealed.
- Greeting delete already routes through the bounded range delete and leaves `settings.greeting_index`; add the assertion instead of code.
- Cases (in `chat/turnflow_test.go`): `TestF1GreetingAppend` (append notify + boundary membership + patch), `TestF1GreetingDelete` (bounded turn, later sealed turns kept, index untouched), `TestF1GreetingIndexRewrite` (ChangeEdited + patch + no stale mark + no candidate list), `TestF1GreetingRefusedWhileLive` (409; Job still running).

**S4-B branch (`chat/branch.go`, tests).**

- Cutoff predicate per S4-D3; no other copy change. Verify parents/meta remap and asset/favorites/settings copies stay untouched.
- Source rows untouched; destination derives its own overlay lazily, so a mid-turn cut renders a shorter tail, never broken; greeting rows inside the cutoff stay boundaries by `origin`.
- Cases: `TestF12Branch` (mid-turn cut at the first party row: source unchanged, destination shorter tail, parent remap, greeting copied), `TestF12BranchTieBreak` (same-position higher-id row excluded).

**S4-C move (`chat/turns.go`, tests).**

- Add the `before=0` live refusal (S4-D4); keep the existing `ensureMutable` checks for row and `before` destination.
- Publish `history_patch` for the reread moved row (S4-D5). Keep `MarkAllPromptsStale`, reply-target clearing on move-to-end, `TouchActivity`.
- Overlay: `DropTurn` only when no live text job; the guard already forbids moving the live boundary, so no live placeholder can anchor a moved row.
- Keep the HTTP 204 shape.
- Cases: `TestF25Move` (older move while live: job survives, row order + `history_patch`, derived membership after crossing a boundary, anchor by id), `TestF25MoveRefusedLive` (live boundary, `before` inside the range, and `before=0` all 409).

**S4-D conformance cases (new files, no code change).**

| Case | File | Assertion |
|---|---|---|
| `TestF4PartyGrouped` | `chat/turnflow_flows_test.go` | one row per member at `main+seq*1000`; grouped parse; no synthesized speaker |
| `TestF4PartyError` | same | C-1 raw fallback row + job error; `party:group` terminated |
| `TestF6EditUser` | same | row edit in place, FTS updated, compression/summary cleared, downstream stale, scope unchanged |
| `TestF7EditAssistant` | same | same with candidate annotation updated and no reorder |
| `TestF10Stop` / `TestF10Failure` / `TestF10PartyError` | same (rename `TestTurnFlowStopCompletes`, `TestTurnFlowFailureBeforeCommit`, `TestPartyGroupedParseFailure` in `s2_turnflow_test.go`) | stop commits the prefix, no marker; `slot_error` before `slot_remove`; no dangling slot |
| `TestF11Resync` | same | seq gap -> snapshot; placeholder/candidates dropped, not merged; anchor by id |
| `TestF13Swipe` (+ rename `TestSwipeDebounceOneWrite` -> `TestF13SwipeDebounce`) | same / `s2_turnflow_test.go` | immediate `slot_select`, one debounced write, no cascade, no stale badge |
| `TestF17NoAutopilot` | same | tail with no user boundary anchors on the greeting; no synthetic row written |
| `TestF14GuidedNoChat` | `httpapi/turnflow_guided_test.go` | no chat row, no chatlog row, no sync state before `POST /chats` |
| `TestF15Actions` | `chat/turnflow_actions_test.go` | `action.Run` strips markup/commands from stored text; the reply summary writes to the committed row (no extra row; `meta.system` marks only injected rows, which keep their source) |
| `TestF16ImageAnchor` | `chat/turnflow_image_test.go` | image job anchors to a turn and adds no `chatlog` row; no TTS runner |
| `TestF18LoreNoRow` | `scroll/turnflow_lore_test.go` | lorebook/instructions surface as profile blocks; chatlog unchanged |

**S4-E flow-id checker (`scripts/check-turnflow-ids.ps1`, `scripts/check.ps1`).**

- Params: `-Model` (default `docs/plans/chat-turn-flow-position.md`), `-GoRoot` (default `server/src`), `-TsPath` (default: the four React flow suites listed in S4-D7 as amended), `-RequireTs`.
- Model ids: 6.4 first-cell `F<id>` rows, `F<id>` doc tokens, and the 6.4 numbered flow-section headings; require contiguous `1..max` (a model-side gap throws before the Go check). Go: `func TestF<id>` with a non-digit lookahead across all `*_test.go`. TS: per S4-D7.
- Print `turnflow ids: model=<n> go=<n> ts=<pending|n>`; throw with the missing ids. Wire into `scripts/check.ps1` after the docs check via `Invoke-Step "turnflow ids"`.

**S4-F docs + goldens.**

- `chat/turnflow_golden_test.go`: extend the trace to F8 and regenerate `testdata/turnflow_f1_f2_f3_f8.golden` with `-update`; delete the old golden. Review the trace shows greeting, both sends, and only the bounded turn's rows removed.
- `docs/subsystems/chat.md:20,51`, `chat-reply.md:20,26,38,61`, `prompting.md:27,41,69`, `prompting-scroll.md:49,50,54`, `generation.md:37,63` (stale user-row-before-payload, newest-turn CT, pending-text, `slot_error`-unreachable, and regenerate-shape lines) rewritten in place. `http.md` only if the route family changes (it does not).
- Regenerate `docs/generated/*` with `scripts/docs.ps1`; `PLAN.md` + changelog by the orchestrator.

**S4 verification.** `go build ./...`, `go vet ./...`, scoped `go test ./src/chat ./src/storage ./src/httpapi ./src/scroll`, the checker, then the section 9 full matrix sequentially (no parallel full-suite runs).

**S4 COMPLETE (2026-12-12).** Verification: `go build ./...` and `go vet ./...` exit 0; full `go test ./... -count=1` 52 packages ok, 0 failures; coverage `72.9%` total with every package floor ok (chat 78.1, chat/prompt 92.8, httpapi 67.6, scroll 87.1, storage 56.0); `go run ./cmd/docsgen -root ..` rewrote `docs/generated/*`; `-check` fails on exactly one external line (below) and on no S4 file; `scripts/check-turnflow-ids.ps1` prints `model=25 go=25 ts=pending` and exits 0. `go test -race` cannot run in this environment (`gcc` absent; `CGO_ENABLED=1` fails with `C compiler "gcc" not found`); the race run remains an environment-gated item for a machine with cgo.

S4 deviations (binding on S5, recorded):

- `chat/settings_test.go` `TestUpdateSettings` asserted the old single-notify contract; it now expects `ChangeAppended` then `ChangeSettings` for an empty-log scenario switch (S4-D1). No production behavior beyond the locked spec.
- F15 "summary row with `meta.system`" in the S4-D table was wrong: `action.Run` writes the summary to the committed row's `summary` column and creates no system row; the only `meta.system` row is the injected greeting, which keeps `origin=greeting`/`source=injected`. The test pins the actual pipeline.
- The checker's F17 anchor is the 6.4 numbered flow-section heading (`**17. autopilot**`), not an `F17` token, which the model doc does not contain (S4-D6).
- `TestF4PartyError` and `TestF10PartyError` share the C-1 fixture by design: F4 asserts the row/event result, F10 asserts the terminal `slot_error`/`slot_remove` order.
- The golden trace deletes the last opened turn, so "leaves later rows" is demonstrated as "earlier turn untouched"; a middle-turn bounded delete stays covered by `TestF8BoundedDelete`.
- `docsgen -check` failed during S4 on `docs/plans/ui-composer-jobs.md:667` (a non-ASCII section-sign escape written by the parallel P3B session, R4 check). Fixed in S5 together with the same byte in this file (section 6 S4 deviation line); the S5 gate re-runs `docsgen -check` and passes.




### Phase S5 - Final cross-plan review (the user's overview session)

**Status:** COMPLETE (2026-12-12). Findings S5-F1..S5-F9 applied; sign-off in 11.1; the plan stays in `docs/plans/` until the P6 cutover because that gate names this page's matrix and `-RequireTs`.

**Goal.** One read of the whole D-169 plan after the piecemeal phases. No new feature work.

Checklist:

1. Every F1-F25 row maps to: model row, server phase/Go case, UI phase/TS case. Missing or renamed ids and AMD-6/AMD-7 wording are fixed in the same review.
2. Every M-1..M-21 and R1-R6 has one implementation owner and one test; no rule is implemented twice.
3. Every TR-1..TR-16 has a disposition: implemented (which phase), client-owned, already satisfied, or deleted (M-8).
4. One scope owner; no `deriveCurrentTurn`/`currentTurnStart`/ad-hoc anchor remains.
5. Write order, payload main/strip, stop settlement, debounce, destructive cascade, bounded delete, M-21 guards, greeting boundary, branch, move are each demonstrated by a named test.
6. Sync contract: `chat_sync:1` unchanged; new `slot_remove` handled by React B2 and additive to the event set; `history_delete` before close; snapshot consistency.
7. Docs: subsystem pages match the code; generated docs have no missing routes/tests; `PLAN.md` and changelog updated.
8. Confirm AMD-1..AMD-7 are applied and sign the section 11 choices; no open question is silently defaulted.

**Exit.** Reviewer signs the matrix; the plan is approved for implementation and moves to `docs/archive/plans/` only after completion.

#### S5 execution spec (locked 2026-12-12)

**Status:** COMPLETE (2026-12-12). Findings below are applied; sign-off rows are in 11.1.

**Findings applied**

| ID | Finding | Resolution |
|---|---|---|
| S5-F1 | The flow-id checker read one TS file that carries no flow ids, so its TS arm was blind (`ts=pending`) | `-TsPath` now defaults to the four React flow suites; TS ids match `F<id>` with a non-digit lookahead (so `F2_x` and `F10-x` match and `F20` is not read as `F2`); missing TS ids fail only under `-RequireTs`, the P6 cutover gate. `model=25 go=25 ts=20`. |
| S5-F2 | O-10 (`prefix both`) was applied to Go only; 23 React flow cases carried hyphen titles with no id | Titles prefixed on `chat/host/lifecycle-flows.test.tsx` (14) and `chat/stream/stream-scenarios.test.tsx` (9); `chat/host/stream-flows.test.tsx` already compliant. `ui-chat-stream.md` section 10 records the suffix-only table convention. |
| S5-F3 | `docsgen -check` failed on non-ASCII bytes in plan text (3 lines, 2 files) | Replaced with `section N` wording in `chat-turn-server.md` and `ui-composer-jobs.md`; `docsgen -check` passes. |
| S5-F4 | `chat.md` said a late result is dropped by the "tail check" | Rewritten to "dropped by the turn token", matching `turn_commit.go` token validation. |
| S5-F5 | Two M-21 rules had a guard in code but no named test | `TestTurnFlowSelectRefusedDuringGeneration` and `TestTurnFlowDeleteRefusedDuringGeneration` added; the older-row delete stays allowed (`TestDeleteOldTurnKeepsLiveTurn`). Select on a fresh-prompt turn is architecturally unreachable (the main slot is uncommitted, so the "not committed" validation fires before `ensureMutable`); the test therefore holds a committed party stage open. |
| S5-F6 | `api-requests.md` has no request shapes for `reply`/`continue`/`regenerate`/`party/generate` | Pre-existing docsgen limitation: those handlers decode through `decodeBody`/`startJob`, and the generator reads only `route(...)`. Routes are present in `routes.md`; the request-shape gap is assigned to D-015 in `PLAN.md` rather than fixed by hand-editing generated output. |
| S5-F7 | Five flow rows had no landed UI case although B2 met its own exit list (`regenerate-from-here` and `move-reposition` were table rows, not exit rows) | Assigned to `ui-chat-stream.md` Phase C with the exact case list; `-RequireTs` is the cutover gate. |
| S5-F8 | S4-D7/S4-E described the old single-file TS behavior | Amended in place; no other S4 decision changes. |
| S5-F9 | The full-suite gate flaked (`TestF4PartyError` "job did not finish", `TestTTLExpiryDropsResponseID` "response id before TTL") although both pass in isolation | `waitJob` and `waitSyncEvent` raise their wall-clock budget from 5 s to 30 s (test-only; the package runs every case with `t.Parallel()`, so a 5 s cap is a load test, not a job test). The scroll TTL case is a different class: its 1 s cache TTL is asserted after a full payload build, so it needs a clock/TTL seam or a direct cache read rather than a bigger sleep; logged in `PLAN.md` as a test-stability follow-up, not patched here. |

**F matrix - server 25/25, UI 20/25**

| Phase | F ids with a Go case |
|---|---|
| S1 | F1 `GreetingBoundary`, F2 `SingleSend`/`PriorScopeSealedOnSend`/`PromptCarriesMainExactlyOnce`, F3 `MultiSend`/`StaleDeltaRejected`, F4 `PartyIndividual`, F6 `EditUser`, F7 `EditAssistant`, F9 `Continue`, F13 `Swipe`, F19 `NoRowBeforeDispatch` |
| S2 | F10 `Stop`/`Failure`/`PartyError`, F11 `Resync`, F13 `SwipeDebounce` |
| S3 | F5 `RegenerateResponse`/`FollowupOnly`, F8 `BoundedDelete`/`RangeDelete`, F20 `RegenerateTurn`, F21 `RegenerateParty`, F22 `GenerateReply`, F23 `RegenerateOlder`, F24 `DeleteResponse`/`DeleteCandidate` (+ `TestDeleteCandidateRoute`) |
| S4 | F1 `GreetingAppend`/`GreetingDelete`/`GreetingIndexRewrite`/`GreetingRefusedWhileLive`, F4 `PartyGrouped`/`PartyError`, F12 `Branch`/`BranchTieBreak`, F14 `GuidedNoChat`, F15 `Actions`, F16 `ImageAnchor`, F17 `NoAutopilot`, F18 `LoreNoRow`, F25 `Move`/`MoveRefusedLive` |

UI landed with an `F<id>_` title (20): F1, F2, F3, F4, F5, F6, F8, F10, F11, F13, F14, F15, F16, F17, F18, F19, F20, F21, F22, F24. Deferred to `ui-chat-stream.md` Phase C (5): F7 assistant edit, F9 continue, F12 branch, F23 regenerate-from-here, F25 move-reposition.

**M-1..M-21 - one owner, one proof**

| Rule | Owner seam | Proof |
|---|---|---|
| M-1 | `chatlog` row per settled message; snapshot dedupe by id | `TestF2SingleSend`, `TestSyncSnapshotSeparatesCurrentTurn` |
| M-2 | `BeginWithUser` commits an identity slot with zero candidates | `TestF2SingleSend`, `TestTurnScopeF1GreetingBoundary` |
| M-3 | `deriveTurnScope` (boundary -> tail) | `TestF17NoAutopilot`, `TestTurnScopeF1GreetingBoundary` |
| M-4 | memory-only candidates, selected-only write | `TestF13Swipe`, `TestF24DeleteCandidate`; no candidate table in `storage` |
| M-5 | per-message candidates, one pass per operation | `TestF20RegenerateTurn`, `TestF21RegenerateParty` |
| M-6 | payload -> dispatch -> boundary row -> `start` | `TestF19NoRowBeforeDispatch`, `TestTurnFlowStartAfterBoundaryRow` |
| M-7 | reserved positions per stage | `TestF4PartyIndividual`, `TestF2SingleSend` |
| M-8 | withdrawn | no code; F4 has no inline case |
| M-9 | stop writes existing text, no marker | `TestF10Stop` |
| M-10 | six entries, one primitive | `TestF5`, `TestF20`, `TestF21`, `TestF22`, `TestF23`, `TestF24` |
| M-11 | boundary + tail, ordinal by boundary, no column | `TestF1GreetingAppend`, `TestF17NoAutopilot`; no turn column |
| M-12 | non-message rows are data | `TestF15Actions`, `TestF18LoreNoRow` |
| M-13 | party/follow-up second-class | `TestF4PartyGrouped`, `TestF21RegenerateParty` |
| M-14 | swipe never cascades or marks stale | `TestF13SwipeDebounce`, `TestF13Swipe`; UI `F13_primary_swipe_no_cascade` |
| M-15 | `position` orders, `id` breaks ties, placeholders are reservations | `TestTurnScopeF1GreetingBoundary`, `TestDeleteChatTurnRangeTies`, `TestF11Resync` |
| M-16 | server-authoritative buffer, selection-only debounce | `TestF13SwipeDebounce`, `TestF13Swipe` |
| M-17 | destructive, response-anchored regeneration | `TestF23RegenerateOlder` |
| M-18 | `pending` derived from the live job | `TestF10Stop`, `TestChatSyncSlotTerminal`; UI `reply-job.ts` |
| M-19 | greeting is a boundary; variants are settings; not a regenerate target | `TestF1GreetingIndexRewrite`, `TestRegenerateGreetingRefused` |
| M-20 | one main slot, refs stripped with everything after | `TestWindowMainRefsStripsRef`, `TestF2PromptCarriesMainExactlyOnce` |
| M-21 | edit/delete/move/select refused while covered; range delete may cancel | `TestTurnFlowEditRefusedDuringGeneration`, `TestTurnFlowSelectRefusedDuringGeneration`, `TestTurnFlowDeleteRefusedDuringGeneration`, `TestF25MoveRefusedLive`, `TestJobTextAdmissionGuard` |

**R1-R6 - one primitive, one proof**

| Rule | Proof |
|---|---|
| R1 swipe | `TestF13Swipe`, `TestF13SwipeDebounce`; boundary-only if no candidates |
| R2 regenerate universe | `TestF5RegenerateResponse` |
| R3 party block | `TestF21RegenerateParty` (primary kept, candidates kept) |
| R4 whole turn | `TestF20RegenerateTurn` |
| R5 generate responses | `TestF22GenerateReply` |
| R6 delete one response | `TestF24DeleteResponse`, `TestF24DeleteCandidate`, `TestDeleteCandidateRoute` |

**TR-1..TR-16 - disposition**

| Rule | Disposition |
|---|---|
| TR-1 | Implemented S1 - `chat/turnoverlay.go` is the only scope owner. |
| TR-2 | Deleted S1 - `deriveCurrentTurn`/`currentTurnStart`/`currentTurnContains`/`currentTurnRows` absent (repo grep). |
| TR-3 | Implemented S1 - payload then boundary row, `start` after the row. |
| TR-4 | Implemented S2 - `slot_select` immediate, one coalesced write after 300 ms, flush list. |
| TR-5 | Implemented S2 - prefix commit at reserved positions, no marker. |
| TR-6 | Implemented S3 - one `regenerate` primitive (R2-R6, F23). |
| TR-7 | Implemented S2 - `slot_error` stored then emitted before `slot_remove`; `party:group` never leaks. |
| TR-8 | Implemented S1/S2 - `meta.phase=continue`, `origin` stays empty; the stale `origin='continue'` doc claim is gone. |
| TR-9 | Client-owned - React annotation store (P3A B1/B2); server sends slots, never rows-as-render-source. |
| TR-10 | Client-owned - `committedIds`/`historyForDisplay` replaced by the derived scope (P3A). |
| TR-11 | Client-owned - optimistic boundary only; `F19_optimistic_boundary_not_in_tail` landed. |
| TR-12 | Client-owned - `repairAfterClose` replaced by load triggers (P3A). |
| TR-13 | Already satisfied - `chat_sync:1` at `/capabilities`; the client deletes the legacy job-stream turn model (P3A). |
| TR-14 | Client-owned - `mergeTurnHistory` merges by id, older pages survive (landed). |
| TR-15 | Implemented S1 - `scroll.Main` kinds, strip, main key as the response-id gate. |
| TR-16 | Implemented S3 - `TurnEdge` + `DeleteChatTurnRange`/`DeleteChatTurnsAfter` over one transaction. |

**S5 verification** (every step run after the last S5 edit; no production `.go` file changed in S5):

| Gate | Result |
|---|---|
| `go build ./...`, `go vet ./...` | exit 0 |
| `go test ./src/chat ./src/scroll -count=1` | exit 0 |
| `go test ./... -count=1` | exit 0, 50 packages |
| `go test ./src/... -coverprofile` + `covercheck` | 72.9% total (floor 65.0%), every package floor ok (chat 78.1, chat/prompt 92.8, httpapi 67.6, scroll 87.1, storage 56.0) |
| `go run ./cmd/docsgen -root .. -check` | `docs: up to date`, `docs: curated checks passed` |
| `scripts/check-turnflow-ids.ps1` | `model=25 go=25 ts=20`, exit 0 |
| `scripts/check-turnflow-ids.ps1 -RequireTs` | exit 1 listing `F7, F9, F12, F23, F25` (the Phase C gap; this is the cutover gate) |
| React: `npx tsc -p app-react/tsconfig.json --noEmit`, `npm run test:react -- src/chat/host src/chat/stream` | exit 0; 26 files / 206 tests pass |
| `go test -race ./...` | environment-gated: no `gcc`/`cl`, `CGO_ENABLED=0` (unchanged since S4) |

Flake evidence for S5-F9: one default-parallelism run failed `TestF4PartyError` and `TestTTLExpiryDropsResponseID`; both pass in isolation, a `-p 2` full run is green, and the default gate is green after the waiter-budget change. The scroll TTL fixture remains the logged follow-up.



---

## 7. Per-flow server coverage

`Go case` is the case name inside `server/src/chat/turnflow_test.go` (or the named existing test where a flow is pure storage/HTTP). `UI` is the consuming React case from `ui-chat-stream.md` section 10 / `ui-composer-jobs.md` section 11. "Server" means the server fact asserted; client-only rows still get a server guard.

| Flow | Phase | Server behavior / assertion | Go case | UI |
|---|---|---|---|---|
| F1 greeting open/change/append/delete | S1/S4 | Greeting row is a boundary by `origin`; empty log replaces, started story appends; variants use settings, not slots; delete is a bounded turn; scroll grouping agrees | `F1_greeting_boundary`, `F1_greeting_append`, `F1_greeting_delete` | `first-open-with-greeting`, `greeting-appended-at-tail` |
| F2 single send + one reply | S1 | No row at build; row after dispatch; `start` after row; main commit at `anchor+1000`; previous scope sealed | `F2_single_send` | `single-send-one-reply`, `single-send-user-never-in-tail` |
| F3 multi-send | S1/S2 | Cancel settles the prior prefix; new boundary appends after dispatch; late deltas rejected by token; no user row in tail | `F3_multi_send` | `multi-send-seals-previous`, `multi-send-queued-does-not-seal` |
| F4 party group | S1/S2 | Party rows at `main+seq*1000`; one row per member; grouped parse; no inline mode; errors terminal | `F4_party_individual`, `F4_party_grouped`, `F4_party_error` | `party-individual`, `party-grouped-stream-split` |
| F5 regenerate one response (R2) | S3 | Delete after boundary, regenerate 2a + configured stages; new rows `1/1`; older allowed destructively | `F5_regenerate_response` | `regenerate-last-reply` (B2; AMD-6 applied) |
| F6 edit user | S1/S2 | Row edit in place, FTS, compression and summary clear, stale downstream, no scope change; guard while live | `F6_edit_user` | `edit-user-message` |
| F7 edit assistant | S1/S2 | Same; summary/compression clear; candidate annotation updated; no reorder | `F7_edit_assistant` | edit tests (add assistant case in B1/B2) |
| F8 delete/truncate turn | S3 | Boundary delete is `[position, nextBoundary)`; range delete cancels then deletes; `history_delete`; ordinals derived | `F8_bounded_delete`, `F8_range_delete` | `bounded-turn-delete`, `delete-boundary-truncate` |
| F9 continue | S1 | `MainContinue`; tail stays; new row after tail; `meta.phase=continue`; no strip | `F9_continue` | continue tests (B2) |
| F10 stop/fail/retry | S2 | Stop commits prefix, deletes empty placeholders, no marker; error `slot_error` + `slot_remove`; repair R1/R2/R3/R4/R6 | `F10_stop`, `F10_failure`, `F10_party_error` | `stop-completes`, `failure-before-commit` |
| F11 disconnect/resume | S2 | `GET /sync` rebuild; seq gap -> snapshot; candidates/placeholders dropped, not merged; anchor by id | `F11_resync` | `stream-disconnect-resync` |
| F12 branch | S4 | Copy `position <= target`; remap parents/meta; mid-turn shorter tail; source untouched | `F12_branch` | branch tests |
| F13 swipe/select | S1/S2 | Immediate `slot_select`, debounced row write, no cascade, no stale badge; greeting settings path | `F13_swipe`, `F13_swipe_debounce` | `primary-swipe-no-cascade`, `swipe-select-no-jump` |
| F14 guided pre-execution | S4 | No chat/row/stream before `POST /chats`; draft is client state | `F14_guided_no_chat` | `guided-draft-not-stream` |
| F15 actions/tool rows | S4 | `action.Run` strips; summary writes; `meta.system` is data; injected row keeps source | `F15_actions` | action tests |
| F16 image/TTS | S4 | Image rows anchor; no chatlog; no TTS runner | `F16_image_anchor` | `image-row-not-a-turn` |
| F17 autopilot/scheduled | S4 | No feature; overlay handles a tail with no boundary; no synthetic user row | `F17_no_autopilot` | `autopilot-orphan-tail` |
| F18 lore/trigger | S4 | Lore/instructions are profile blocks; no row; counts in details | `F18_lore_no_row` | `lore-not-a-row` |
| F19 optimistic echo | S1/S4 | No row while queued; row after dispatch; no negative id; provisional boundary is client-only | `F19_no_row_before_dispatch` | `optimistic-boundary-not-in-tail` |
| F20 whole turn (R4) | S3 | Delete tail; rerun 2a->2b->2c; ordinal unchanged; each message `1/1` | `F20_regenerate_turn` | `regenerate-whole-turn-cascade` |
| F21 party block (R3) | S3 | Keep primary; delete party/followup; rerun members + automatic followup; new ids at reserved positions | `F21_regenerate_party` | `regenerate-party-block` (ids new; AMD-7) |
| F22 generate broken (R5) | S3 | Boundary with empty tail; no delete; run configured stages; no chain -> primary only | `F22_generate_reply` | `generate-responses-broken` |
| F23 older regenerate (R4 generalized) | S3 | Delete through later turns; target keeps ordinal until they return; repair is regenerate/branch | `F23_regenerate_older` | `regenerate-from-here` |
| F24 delete one response (R6) | S3 | Committed row delete or candidate buffer delete; boundary -> whole turn; last response leaves R5 | `F24_delete_response`, `F24_delete_candidate` | `delete-one-response` |
| F25 move/reposition | S4 | M-21 guard; rebalance; membership re-derives; placeholders dropped; `history_patch`; anchor by id | `F25_move` | `move-reposition` |

Client-only checks (F14/F19) still have a server assertion because the model's defect lives at the server boundary; the React cases assert the rendering side.

---

## 8. API and wire changes

### 8.1 Routes

| Route | Change | Request / response |
|---|---|---|
| `POST /chats/{id}/reply` | Semantics only: row after dispatch, `start` after row; queue stays serial (the client owns Stop & Send) | `{text, request_id?}` -> `202 {job}` or SSE |
| `POST /chats/{id}/continue` | Restrict to non-user tails (recommended); `MainContinue`; `meta.phase=continue` | `{turn_id?, request_id?}` -> `202`/SSE |
| `POST /chats/{id}/regenerate` | Replace the in-place request with the destructive primitive | `{after_turn_id, stages?: ["primary","party","followup"], request_id?}` -> `202`/SSE. `after_turn_id` is the keep-through row; empty tail means generate. |
| `POST /chats/{id}/party/generate` | Map to R3 or retire (section 11). If kept: same primitive, no per-member target | `{request_id?}` -> `202`/SSE |
| `DELETE /chats/{id}/turns/{turnID}` | Boundary -> bounded turn delete; response -> one row; `409` while covered | `204` |
| `POST /chats/{id}/turns/delete` | Keep range-to-end; cancel + settle; publish `history_delete` | `{from_turn_id, images?}` -> `{deleted, images}` |
| `POST /chats/{id}/sync/slots/{slot}/select` | Immediate overlay select + debounced row write | `{candidate_id}` -> `{turn}` (selected view) |
| `DELETE /chats/{id}/sync/slots/{slot}/candidates/{candidateID}` | **New**; buffer-only transaction; no active generation | -> `{index,total}` or `204` + reset event |
| `GET /chats/{id}/sync` | `current_turn` from the boundary owner; `anchor_id` is a boundary (including greeting) | unchanged shape plus semantics; no schema |
| `GET /capabilities` | `chat_sync:1` unchanged; `slot_remove` is additive | |

New routes must be literal patterns directly in `server/src/httpapi/*.go`; use `route(...)` for `api-requests.md` coverage. Any job route that returns 202/SSE keeps the existing `finishJob` pattern.

### 8.2 Sync events

- Add `slot_remove {slot, member}` (no row). Keep `chat_sync:1`; the event set stays additive.
- Fix `slot_error` emission order; never send `slot_final` with an unknown `candidate_id`.
- Publish `slot_select` immediately on selection; `history_patch` only after the debounced write.
- Publish `history_delete` for range/bounded deletes; publish it before `current_turn_closed`/reset; the snapshot must be consistent at close.
- `turn_committed`/`slot_complete` carry the row id that also appears in `history`; never hide a committed row from `history`.
- `stream_retract` keeps the exact-rune contract; no change.

### 8.3 Job events

- `start` is emitted after the boundary row; `queued` before any row.
- `cancelled`/`job_done` are emitted after the settlement/terminal slot events; `error` after the failure terminal.
- `JobView` keeps `turn_id`/`request_id`/`kind` so the UI can compute M-21 coverage; no new job table.
- `request_id` dedupe stays; a retry never creates a second row/job.

### 8.4 No schema change

No chat/profile/system migration. If a future decision wants persisted candidates, that is a new issue; M-4 and M-16 do not require it. `docs/generated/database.md` should not change.

---

## 9. Verification matrix

**Per phase (scoped; run from `server/`)**

```powershell
$env:Path = "C:\Program Files\Go\bin;" + $env:Path
go build ./...
go vet ./...
go test ./src/chat ./src/scroll ./src/storage ./src/httpapi
```

**Full (S4/S5 only; sequential, no parallel full-suite runs)**

```powershell
$env:Path = "C:\Program Files\Go\bin;" + $env:Path
go build ./...
go vet ./...
go test ./...
go test -race ./...
go test ./src/... -coverprofile=C:\_projects\chronicles_decree\cov.txt
go run ./cmd/covercheck -profile C:\_projects\chronicles_decree\cov.txt
go run ./cmd/docsgen -check
powershell -NoProfile -ExecutionPolicy Bypass -File ..\scripts\check-turnflow-ids.ps1
```

**Docs gate.** `scripts/docs.ps1` / `scripts/check.ps1` per repo policy; `docs/generated/tests.md` auto-enumerates the new Go tests; `routes.md`/`api-requests.md` include the new routes; no stale `Lit`/turn-model claims in the updated subsystem pages.

---

## 10. Risks and mitigations

| Risk | Mitigation |
|---|---|
| A second "current turn" owner reappears | New file is the only scope function; delete the three old helpers; a review checklist item and a test that snapshot/regenerate/delete agree. |
| Payload builder and UI grouping drift again | S1 is vertical with UI B1; no server-only authorization for TR-15; the flow table is the traceability artifact. |
| Write-order race or position collision | Settle, then append the boundary under the chat lock; main position is computed from the actual row; a boundary-write failure aborts the provider stream; tests pin the collision case. |
| Cancel leaves a wedge | Settlement hook on every text runner; prefix committed at reserved positions; pending derived from the job; test `stop-completes` and restart-shaped snapshot. |
| Debounce loses a selection | 300 ms cap; flush on seal/stop/new generation/close; document the one-window restart loss; no candidate table. |
| Destructive cascade surprises the user | R2-R6 confirm names counts; older R4 names later turns; M-21 blocks forward deletes while live; server refuses, not just the UI. |
| Bounded delete corrupts images/parents/FTS | One storage transaction reusing the existing re-anchor/parent helpers; storage tests for start/middle/end ranges; FTS triggers are the only writers. |
| Greeting grouping diverges between chat/scroll/UI | One boundary predicate (`role=user OR origin=greeting`); scroll `groupTurns` test with an appended greeting; snapshot anchor includes greeting. |
| Party errors leak or vanish | `slot_error` before `slot_remove`; drop `party:group` on every path; C-1 raw fallback; no dangling `slot_start`. |
| Sync event additions break a consumer | `slot_remove` is a new additive name; `chat_sync` stays 1. The Lit tree is not served or tested after D-169 (I-42); no compatibility shim or repair path is promised. |
| `history_delete` before close ordering | Commit, notify scroll, publish `history_delete`, then reset/close; snapshot after commit; test with a reconnect. |
| Docsgen silently drops a route | Literal patterns in `httpapi`; `route(...)` where request docs are needed; `docsgen -check` in the phase gate. |
| Flow-id drift across table/Go/TS | `scripts/check-turnflow-ids.ps1`; F-prefixed Go/TS cases; final review fixes names. |
| M-8/TR-5 model text conflicts | AMD-1/AMD-2 are applied in the model (MODEL LOCKED); no inline code, no stop marker. |

---

## 11. Open decisions for sign-off

Each has a recommendation and a default. "Default" is what implementation will follow if the review does not change it.

| # | Decision | Options | Recommendation / default |
|---|---|---|---|
| O-1 | M-8 inline party mode | Keep (implement a new mode) or withdraw | **Withdrawn** (AMD-1; D-F says drop if absent). Applied: no inline code; appendix 2.4 and the F4 inline clause are deleted. |
| O-2 | TR-5 stop marker | `meta.extra.stopped` or none | **None** (AMD-2; M-9/M-18). Applied: prefix commit plus terminal events only. |
| O-3 | Continue with a user-row tail | Keep current allow, or restrict to non-user tails and route to R5 | **Restrict** to non-user; return validation with a `generate_required` code; update the blank-prompt test to R5. Default: restrict. |
| O-4 | `POST /party/generate` | Keep a separate non-destructive add path, map to R3, or retire | **Map to R3** (destructive, all members, automatic followup) and remove the per-member target. Default: map. |
| O-5 | Regenerate API shape | `{turn_id}` in-place, or `{after_turn_id, stages}` | **`{after_turn_id, stages}`**; one primitive; UI B2 maps R2/R3/R4/R5/F23/F5-followup. Default: this shape. |
| O-6 | New `slot_remove` event | Reuse `slot_final` with empty text, reset the whole turn, or add `slot_remove` | **Add `slot_remove`**; keep `chat_sync:1`; React B2 handles it. Default: add. |
| O-7 | Debounce delay | Client-side, 150 ms, 300 ms, 500 ms | **300 ms server-side**, with flush triggers; matches the token meter. Default: 300 ms. |
| O-8 | Greeting variants on older/previous-scenario rows | Support all greeting rows (requires storing scenario/array), or seal older rows | **Seal older rows**; only the current scenario's newest greeting is variant-selectable. Default: seal. |
| O-9 | `/reply` auto-supersede | Auto-cancel the live job in the server, or rely on the client's Stop & Send | **Client-owned sequence** (cancel terminal, then send); the server keeps queue serialization. Default: no auto-cancel. |
| O-10 | Flow-ID test naming | Keep descriptive names, or prefix Go/TS cases with `F#` | **Prefix both** so the script can compare; update the UI B1/B2 test names. Default: prefix. |
| O-11 | Snapshot anchor outside the 200-row window | Load pages only, or add the anchor row to the snapshot | **Pages only** for now; `anchor_id` is enough; revisit if a real chat exceeds the window. Default: no extra field. |

O-1/O-2 are model corrections; O-3..O-11 are implementation choices. The final review (S5) signs all of them; no open item is silently defaulted.

### 11.1 S5 sign-off

Signed 2026-12-12. Every row is verified against live code and a named test, not re-litigated.

| # | Signed as | Evidence |
|---|---|---|
| O-1 | Withdrawn (M-8) | No inline party mode in `chat/party_*.go`; F4 has no inline clause; no `role=user` party path. |
| O-2 | No stop marker | `turnoverlay.go:196` `settleStop` with `seal=false`; `s2_turnflow_test.go` asserts no `Extra["stopped"]`; no `partial`/`stopped` column or meta key. |
| O-3 | Continue restricted to non-user tails | User-tail continue refused with `generate_required`; `TestF9Continue`; blank-prompt case routes to R5. |
| O-4 | `POST /party/generate` maps to R3 | `StartParty` enqueues the R3 mask and resolves the current primary; no per-member target; `TestF21RegenerateParty`. |
| O-5 | `{after_turn_id, stages}` | Single `regenerate` primitive; `TestF5/F20/F21/F22/F23`. |
| O-6 | `slot_remove` added, `chat_sync` stays 1 | `turnmanager.go:520`; `sync_routes.go:15`; `TestChatSyncSlotTerminal`. |
| O-7 | 300 ms server-side debounce + flush list | `turn_commit.go:60`; `TestF13SwipeDebounce`; flush sites settle/seal, stop, new generation, close. |
| O-8 | Older greeting rows sealed | Variants only for the current scenario's newest greeting; `TestF1GreetingIndexRewrite`. |
| O-9 | No server auto-cancel; client owns Stop & Send | `jobs_submit.go:204-213` refuses a second text job; range delete is the only cancel exception. |
| O-10 | Prefix both (Go and TS) | Go `TestF<id>*`; React `F<id>_` titles across the four flow suites; checker `model=25 go=25 ts=20`. |
| O-11 | Pages only, no extra snapshot field | `anchor_id` may sit outside the 200-row window; client pages. |

AMD-1..AMD-7 are applied as recorded in section 3 and 3.1 (M-8 withdrawn, no stop marker, followup naming, greeting sealing, main role seam, AMD-6 B1/B2 split with TR-15, AMD-7 ids-new wording). Review findings R-1..R-9 are all closed by implementation: `(position,id)` edges, main key as a response-id gate, kept-slot reinstall, seq-before-reads snapshot, text-job admission, inbound-command split, summary clear on edit, move `before` destination guard, greeting/scenario live refusal.

**R1 reachability - signed.** Reviewer accepted the S3 consequence: destructive-only regeneration (M-17/R2) plus memory-only candidates (M-4/M-16) means a new row holds one candidate, so multi-variant swiping is reachable only from kept predecessors (R3/F5) or a seeded test buffer. No model change, no candidate table, no schema migration. `TestF13Swipe`/`TestF13SwipeDebounce` remain the R1 proof.

**Kept-slot tie-break - accepted as is.** `KeptSlots` (`turnmanager.go:217`) filters by reserved position only, unlike the `(position,id)` comparisons elsewhere. Reserved positions are unique within a turn (boundary at `MAX+1000`, party at `main+seq*1000`, follow-up after the last), so the reinstall is correct; no code change, recorded so a future position scheme does not silently reintroduce ties.

---

## 12. Next session handoff

Use when S1 starts, after the Phase 1 cross-plan verification and the P1/store gate ([ui-integration-lock.md](ui-integration-lock.md) section 5).

```text
Read docs/plans/chat-turn-server.md sections 1-7 and 11, then docs/plans/ui-chat-stream.md section 9.
This is the D-169 server refactor. Implement Phase S1 only, together with UI Phase B1;
do not implement S2+ and do not land TR-15 without the UI grouping change.

Rules:
- One scope owner: boundary is user or greeting; scope is position > last boundary.
- The user row is written after payload dispatch, never before (M-6).
- The payload main is text, turn refs, or continue; refs are stripped with everything after.
- The buffer never holds a user row; a greeting is a boundary.
- No stop marker, no partial flag, no turn column.
- The React B1 consumer is the target; the Lit tree is a source reference only after D-169 lands, not served, tested, or promised runnable (no compatibility shim).

Stop after S1 and report: rows written per flow, overlay state, payload main evidence,
test pass/fail, and any divergence from the signed table. Do not continue into S2.
```

Implementation ends at S5 with the cross-plan matrix and reviewer sign-off; then the plan moves to `docs/archive/plans/` only after every phase is complete or cancelled.

---

## 13. Server review sign-off

**Verdict:** SOUND and APPROVED FOR IMPLEMENTATION, signed 2026-12-11. Phase gates per [ui-integration-lock.md](ui-integration-lock.md) I-22: S1 with UI B1, S2/S3 with UI B2 and P3B, S4/S5 before cutover.

**Reviewed:** the live-code evidence in section 2; M-1..M-21 and R1-R6; F1-F25; TR-1..TR-16; the UI consumer contract only where it fixes server wire ordering (`start` after the boundary, `slot_select`/`history_delete`/`current_turn_closed`, greeting metadata); storage transactions, lock order, range deletes, scroll cache identity, docsgen, and the test harness.

**Findings applied in this pass:**

| ID | Finding | Resolution |
|---|---|---|
| R-1 | Scope and delete ranges compared `position` only; `id` breaks ties (M-15) | `(position, id)` edges in scope, regenerate delete, and bounded delete; add a same-position test. |
| R-2 | Placing the main key in the prompt-cache identity would break party prefix reuse | Main key gates `previousResponseID`; `PrefixHash`/`PromptCacheKey` stay prefix-derived. |
| R-3 | R3/F5-followup would discard the kept primary/party candidate lists | Snapshot and reinstall candidates for stages at/before the target; only regenerated stages reset. |
| R-4 | Snapshot `history` and `seq` could be read non-atomically, losing a commit | Capture seq before reads (or under one read lock); replay and dedupe by row id. |
| R-5 | A reply could build its payload while a party/continue job was live because targets differ | Text-job admission guard; `409`; the client Stop & Send owns the cancel. |
| R-6 | `runInboundCommands` ordering was undefined after the payload move | Split pre-payload prompt commands from post-row commands; test. |
| R-7 | Editing text leaves a stale `summary` that can outrank the edit in `allocateBudget` | Clear or mark summary stale on text change; test with `<preplan>`. |
| R-8 | Move guard did not cover moving an older row into the live turn | Reject a `before` destination inside the live range. |
| R-9 | A greeting/scenario rewrite could mutate the live boundary | Refuse while live; queued cancellation stays. |

**Conditions:** AMD-1..AMD-7 and O-1..O-11 are the logical defaults; a reviewer may override any of them before implementation. S1 remains the first gate and must land with UI B1; S2+S3 with UI B2. Any new finding is a plan amendment before code.

**Signed:** server-side planning, 2026-12-11. Implementation: approved per the I-22 phase gates.
