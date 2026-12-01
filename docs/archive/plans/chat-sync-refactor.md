# Chat sync refactor lead

Phase 0 pin fixtures are implemented; Phase 1A (parent schema/backfill and stream-gate fixes), Phase 1B (TurnManager plus sync/event protocol), Phase 2A (client sync store, SSE client, current-turn panel, snapshot-on-reconnect), Phase 2B (old job-display/draft cleanup), Phase 3 (party/universe and swipe parity), and Phase 4 (draft and legacy-route retirement) are implemented. The chat-sync refactor ends here; Phase 5 is a parallel guided-universe UX track, not a chat-sync dependency, and is tracked in [guided-generation.md](guided-generation.md). The raw note is archived under `docs/archive/notes/`; never read it as current behavior.

- The note proposes making `parent_id` a first-class `chatlog` column, dropping `origin`, and moving turn state into a `TurnManager` with a 30-second autocommit timer.
- It also proposes lock-coupled SSE sequence numbers, `HISTORY_PATCH`/`CURRENT_TURN_RESET`/`SLOT_*` events, a stream sanitizer with retraction, and a `ChatSyncStore` client.
- Phase 1-4 landed the striped per-chat lock, `streamgate.go` retraction, position-based history, first-class `parent_id`, and removal of the draft tables/routes; `origin` remains.
- Verify each proposal against `server/src/chat/`, `server/src/storage/chatlog.go`, `server/src/chat/streamgate.go`, and `webui/app/src/state/store.ts` before writing an implementation plan.
- Do not replace the current draft/group model without a migration and test plan.

## Verified plan (Phase 0/1A/1B, 2A/2B, 3, and 4 implemented; guided UX is a separate track)

Verified against code on 2026-12-01, then narrowed by the user's current-turn model and commit-on-completion proposal on the same date. This section records the design; it does not authorize implementation. Phase 0 pins and their acceptance assertions live in [chat-generation.md](chat-generation.md) and do not change production. The core of `2026-11-30-chat-sync-spec.md` is sound: one current-turn view, stable identities, ordered events, and client-side resync. The corrections below are mandatory before coding.

### Verdict on the input spec

| Proposal | Verdict | Reason |
|---|---|---|
| One `TurnManager` owns the current turn | Keep, as a derived buffer | The current turn is the last user-triggered turn in history, not a durable entity. The buffer tracks candidates, pending slots, and swipe state; completed rows are the source of truth. |
| Lock-coupled `epoch`/`seq` and client gap detection | Keep | There is no chat-wide sequence today; per-job event ids only order one job and cannot prove the chat view is complete. |
| `STREAM_RETRACT` and a per-stream sanitizer | Keep the buffer; fix the retraction | The buffer is a deliberate safety threshold and minor latency, not a bug. Small leakage is acceptable when the threshold releases text; the capture tail must then retract the exact matching text immediately. Do not remove the buffer. |
| Snapshot plus `after` replay | Keep, prefer REST pull on gap | Each generated return is serial. Give it a monotonic stream counter; on a gap or out-of-order counter the client pulls the authoritative message/snapshot over REST instead of reconstructing. |
| `Slot.Candidates` with a committed row id | Keep, fix | `SwipeCandidate.ID == 0` still means INSERT on a committed swipe. A slot-level `Committed` row id is required. |
| `Slots map[int]` keyed by member | Reject | User and main assistant both use stream member 0. Use a stable slot key (`user`, `main`, `party:<id>`, `universe:<n>`, `greeting`) and keep `member` as attribution. |
| Swipe identity by `group_id` | Reject | Group ids are generation batches, not message identity. Use `(committed row id, member, parent turn id)`; `parent` describes the reply target and survives a reopen. |
| `parent_id` first-class in `chatlog` | Add now | It is the identity/flow anchor for swipes, generation payloads, and the current-turn memory object. `group_id` can remain as optional generation metadata but must not be the swipe key. |
| Drop `origin` in the same change | Defer | `origin` is used by search, greeting detection, party grouping, branch copy, and UI. It is orthogonal to the current-turn refactor; migrate readers separately if it is ever removed. |
| 30s autocommit | Remove | Completed replies commit on generation completion. In-memory current-turn state covers reload/navigation; a server outage may lose only in-flight text, which is accepted. |

### Verified root causes

- Keep the existing regex boundary design. `BoundaryBegin`/`BoundaryEnd` are optional; only boundary-bearing from-provider rules become `ResponseGate`s. `streamGate` uses `Begin`/`End` to locate the span, then `ReplaceSpan` runs the rule's `Find` on the captured span. A rule without a boundary stays final-only in `ApplyResponse`. Do not replace this with literal-only matching; the boundary is the efficient start/end check, and the regex remains authoritative on the captured span.
- `<pre` leak in `server/src/chat/streamgate.go`: `streamPrefixHold` flushes a possible prefix after 400ms (line 16, `heldTooLong` line 172); `rebaseStart` refuses to retract when the completed opener ends exactly at the retained tail boundary (`bestEnd <= len(g.tail)`, line 231). The tail is capped at 128 runes. A flushed `<pre`/`<preplan` can therefore never be retracted. `preplan` is only one example; the same failure applies to any boundary rule.
- Grouped party streams bypass the gate: `streamPartyRaw` calls `streamOnce` with `Party: true` but no `GateTarget` (`party_universe.go:169`), so `<turn>` and `<preplan>` stream raw. The client then applies `stripPreplan` as a regex on the accumulated buffer (`reply-runtime.ts:206`), which is post-hoc, truncates text after an unclosed tag, and desynchronizes the server retract counts from the client buffer.
- Committed swipe can append: `RegenerateTurn` reopens a group by deleting committed rows (`draft_regenerate.go:178`, `storage/drafts.go:176`), then `addDraftVariant` appends a candidate (`draft_variants.go:131`), and `CommitTurnGroup` inserts rows at positions (`storage/drafts.go:243`). There is no stable slot-to-row identity. If the group id is absent/legacy, a generation lands late, or the client is stale, the commit path inserts instead of updates.
- The proposed spec repeats this flaw: `SwipeCandidate.ID` is 0 for a new variant and `Committed` is cleared on select. Autocommit then sees `ID == 0` and INSERTs while the old committed row still exists. The slot needs `CommittedTurnID`; selecting a variant must not erase it.
- Current code treats draft groups as the source of current-turn state and deletes them on commit; on reload the turn is indistinguishable from ordinary history and the carousel state must be pulled from a separate table. The new model derives the current turn from the last history turn and commits completed generations immediately.
- User prompt rows have no turn identity: `AppendTurn` writes user `TurnMeta` without `GroupID` (`turns.go:34`). The current turn boundary cannot be recovered from durable rows.
- Client display churn: `store.subscribe` fires on every token (`store.ts:570`); `chat-history` rebuilds rows on every store emit (`chat-history.ts:215-253`); the current turn lives inside the virtual scroller with fixed `itemSize=110` (`chat-history.ts:564`); `last-reply` copies `generation.buffer` and `partyJobs` into local state. This is the Lit-side jank, not just a server bug.
- Server auto-commit is discovered by polling every 5s (`app-shell.ts:377-387`), and `refreshTurns`/`refreshDrafts` are independent REST snapshots. There is no atomic view of history + current turn + job state.
- Guided universe: `guided-wizard` is a stepper that replaces the body per `_step` (`guided-wizard.ts:494`); `onGuided` only loads the draft into the normal editor and toasts "review and save" (`settings-universes.ts:182`). Scenario requests are concurrent only inside one click (`guided-scenario-step.ts:187`); greetings are one request (`guided-greeting-step.ts:114`).

### Target model

#### Current turn is the last history turn

- There is no durable "this turn is current" marker. The current turn is derived: the newest user prompt (or the greeting set when no user prompt exists) and the rows after it. If the newest user prompt has no replies, the current turn is an empty/pending placeholder that needs regeneration.
- Completed generations commit to `chatlog` immediately at their reserved positions. `CurrentTurn` is an in-memory buffer/copy for display and carousel/swipe; it is not the persistence source.
- `Slot.Committed` is the row id for a completed slot. `TmpID` exists only for a pending/in-flight slot. Changing `Index` updates the committed row; unselected candidates are memory-only.
- Autosave is removed. Completed replies commit immediately; in-flight memory is the normal reload/navigation path. A server outage may lose only in-flight text, which is accepted.
- A new user prompt is the turn boundary. It builds the payload, commits the user prompt, cancels the previous turn's in-flight party/universe jobs, commits any text already streamed (if non-empty), and invalidates late results with a turn token. The send button can show `Stop & Send` while generation is active; a setting chooses confirm vs silent cancel.
- Greeting-only chats are special: the greeting is the current turn, with swiping/editing between scenario greetings but no generation. The first user prompt starts a normal turn; the greeting is already history.
- A newest user prompt with no replies is a blank current turn, as if generation was interrupted. The prompt remains the anchor; manual edit and regenerate act on that prompt. Regeneration must attach reply slots to the existing prompt row and must not insert a second copy of the prompt into history.
- Reload reconstructs from history. Uncommitted/in-flight text may be lost; this is accepted. Selected/completed rows and the current-turn identity survive because they are already history.
- If the user moves a prompt to the last position or deletes the generation target, the current turn can be empty. That is a valid "interrupted/needs regeneration" state; do not silently fall back to a new group.

#### Position reservation

- At a new turn, start at `max(position) + 1000`; the user prompt uses the anchor slot, the main universe reply follows, party slots are reserved in selected order, and the optional universe reaction comes after them. The universe response may be individual, grouped, or none according to settings; reserve accordingly.
- Positions are reserved before generation starts, so out-of-order completion inserts at the right display position instead of appending. Missing inserts leave larger gaps; that is harmless.
- A skipped slot leaves a gap. Rebalance only when the gap is exhausted; `position` remains the display order and `id` remains identity.
- If a late completion arrives after the next user prompt has started, reject it with the old turn token. Do not append it to the new turn.

#### CurrentTurn shape

Use an ordered array for display and a keyed index for lookup. A slot key is stable: `user`, `main`, `party:<id>`, `universe:<n>`, `greeting`.

```go
type CurrentTurn struct {
    AnchorID int64   // newest user prompt id, or greeting row id; 0 for a fresh empty turn
    ParentID int64   // previous committed turn this frontier follows (0 at root)
    Position float64
    Token    string  // generation token; late results with another token are dropped
    User     Slot    // trigger message; TmpID until committed after the payload is built
    Slots    []*Slot
}

type Slot struct {
    Key        string // user | main | party:<id> | universe:<n> | greeting
    TmpID      string // TMP_UID while pending; empty once Committed is set
    Member     int64  // 0 = user, >0 = party, -1 = universe
    ParentID   int64  // chatlog id this reply targets
    Parents    []int64 // grouped reactions only; primary ParentID still set
    Candidates []Candidate
    Index      int    // selected candidate
    Committed  int64  // chatlog.id of the completed/selected row; 0 while pending
    Reserved   float64 // position reserved for this slot
    Pending    bool
    Locked     bool   // greeting until the first prompt
    JobID      string
    Error      string
}

type Candidate struct {
    ID        string // stable per candidate, not an array index
    Text      string
    Reasoning string
    Summary   string
    Prompt    *storage.PromptMeta
    Dirty     bool
}
```

- `Committed` is the DB row id once a generation completes. There is no "0 vs update" ambiguity for completed slots: completed means a row exists.
- A slot may have one committed row and several candidate texts. Selecting another candidate updates that row; unselected candidates are lost on reload.
- The ordered array is authoritative for display order: user first, main universe, party members in selected order, optional universe reactions.
- The user prompt may be committed after the payload is built; once committed it has a row id, but it remains in the current-turn buffer until the next user prompt.

#### Identity and parent flow

Add first-class `parent_id` now. `group_id` stays only as optional generation metadata; it is not the swipe key.

```sql
ALTER TABLE chatlog ADD COLUMN parent_id INTEGER REFERENCES chatlog(id) ON DELETE SET NULL;
CREATE INDEX idx_chatlog_parent ON chatlog(parent_id);
```

- Swipe identity is `(Committed, Member, ParentID)`. `Committed > 0` is the hard `chatlog.id` and is authoritative. A pending slot has no database id; identify it by `(Member, ParentID, slot key)` plus `TmpID` until completion assigns `Committed`.
- For grouped reactions only, add one optional JSON array column rather than a second parent concept:
  ```sql
  ALTER TABLE chatlog ADD COLUMN parent_ids TEXT NOT NULL DEFAULT '[]';
  ```
  `parent_id` always means the primary target and stays indexable. `parent_ids` holds the complete ordered parent set when a grouped reaction has more than one parent; it includes the primary as its first element, and `json_each(parent_ids)` covers reverse queries. Normal rows keep `parent_ids = '[]'` and use only `parent_id`. Do not add a separate `group_parent`; that creates two overlapping owners. A join table is only justified if reverse traversal or FK integrity over multi-parent rows becomes a real hot path.
- Parent rules:
  - user prompt: parent = the last committed row of the previous turn in display order, or `0` at the root.
  - main universe reply: parent = user prompt id.
  - party reply: parent = main universe reply id, or the user prompt when no main reply exists.
  - universe reaction: parent = the party turn it reacts to; for grouped reactions use the main reply/user prompt as the primary `parent_id` and keep the member set in `meta.reply_to_turn_ids`.
  - greeting: parent = `0`.
- On completion: `Committed == 0` -> INSERT at `Reserved`; `Committed > 0` -> UPDATE that exact row. Never delete/reinsert a committed row to swipe.
- Backfill `parent_id` from `meta.reply_to_turn_id`, then `meta.anchor_turn_id`, then the previous row by position. User turns get the previous turn id; greetings get `0`. Backfill `parent_ids` from `meta.reply_to_turn_ids` only when it has more than one entry. This is a migration, not a display-time guess.
- `ON DELETE SET NULL` preserves children when a parent is deleted. A range delete must re-anchor the surviving tail by position; grouped reactions keep their `reply_to_turn_ids` in `meta` until a join table is justified.
- `origin` is not part of this identity. Keep it while its readers are migrated; do not drop it in the same change.
- `turn_group`/`turn_draft` have no role in the new model: completed rows are in `chatlog`, in-flight state is memory-only, and unselected variants may be lost on reload. Retire the tables after moving greeting/image/client references; do not keep a second durable turn model. Keep `TurnMeta.GroupID` only as a legacy read/provenance fallback until a separate metadata cleanup.

#### Payload and current-turn access

- Completed rows are already in `chatlog`, so Scroll sees them normally. Only the uncommitted user prompt (until after the payload is built) and in-flight partial text need a current-turn overlay. Deduplicate by row id/TMP.
- The current turn is exposed to Scroll as a read-only view. Party generation sees the committed primary universe reply; do not start party generation until that row exists.
- The user prompt is included in the payload before it is flushed. After the payload is built, commit it and set its row id; the current-turn buffer keeps its copy.
- Regenerating the universe while party rows already exist is a minor edge. Keep it allowed; the party rows can be regenerated later, and group party regeneration is a follow-up.
- MRT/scroll ordering must be verified when the current-turn overlay participates in an append. Do not let the overlay force a full rebuild unless the existing cache logic already requires it.

#### Event protocol

Use one chat-wide SSE stream per open chat, owned by `TurnManager`. The current `JobEvent` is missing turn metadata; add it instead of inferring identity from `job_id`/`member` alone. Every stream event carries `turn_id` (the committed `chatlog.id` or a `TMP_UID`), `member`, `target_id` (the parent/reply target), `candidate_id`, `stream_seq`, and `job_id`.

| Event | Payload | Owner action |
|---|---|---|
| `sync_snapshot` | `epoch`, `seq`, `history` window, `currentTurn` (slots + candidate text + TMP_UIDs), active `jobs` | on open/reconnect; replaces client state atomically |
| `current_turn_closed` | ids that stop being current and now render in history | on new user prompt/reset; rows are already persisted |
| `history_patch` / `history_delete` | one committed turn | edits, compression, deletes, reorder |
| `current_turn_reset` | `anchor_id`, `parentId`, `position`, slot list | on new user prompt |
| `slot_start` / `slot_candidate_add` / `slot_select` | `turn_id`, member, target_id, candidate id/index, job id | generation and swipe |
| `turn_committed` | `tmp_id`, `turn_id` (DB id), `member`, `target_id`, `position` | generation completion maps TMP_UID -> `chatlog.id` |
| `slot_final` | `turn_id`, member, target_id, candidate id, final visible text | completion; replaces leaked/transformed text |
| `stream_delta` / `stream_retract` | `turn_id`, member, target_id, candidate id, `stream_seq`, appended text; or `chars` + matching tail `text` + optional replacement | per-token display; retract is immediate mid-stream; counter detects gaps |
| `slot_complete` | `turn_id` (TMP/DB), `committed_id`, member, target_id, reserved position | generation completion; row is inserted/updated |
| `slot_error` | `turn_id`, member, target_id, message, code | phase failure |
| `sync_health` | `epoch`, `seq`, current turn anchor | optional verification response |

- Temporary ids: assign `TMP_UID` per uncommitted slot/user prompt. It is stable for the SSE epoch and lets the client key a stream before a DB id exists. On generation completion, `turn_committed` remaps it to the numeric `chatlog.id`; the client keeps the same DOM node and candidate id.
- Assign `seq` only under `TurnManager.mu`, in the same critical section that mutates state. Do not hold the lock across provider calls or socket writes; fan out through buffered channels with a non-blocking send.
- `epoch` changes on server restart, chat close/reopen, or explicit reset. Any epoch mismatch forces a full snapshot.
- On reconnect, do not replay token deltas. Send `sync_snapshot` with the current candidate text and the latest `seq`, then live events. An `after` cursor is only an optimization; missing/old cursors fall back to a snapshot. This is the self-healing behavior the current per-job replay lacks.
- Add `GET /chats/{id}/sync` (full snapshot) and `GET /chats/{id}/sync/check?epoch=&seq=` (cheap health). The stream is `GET /chats/{id}/sync/events?after=&epoch=`.
- Client gap rule: `ev.seq <= lastSeq` ignore; `ev.seq == lastSeq + 1` apply; `ev.seq > lastSeq + 1` or epoch mismatch -> full sync. The spec's current rule would resync on duplicate replay events; ignore duplicates instead.
- Chunk order is a separate, simpler rule: each candidate has `stream_seq`; apply only the expected next value. On a gap, do not try to repair the text; pull the authoritative candidate/snapshot over REST. This is sufficient because each generated return is serial but each turn may contain several serial returns.
- Keep `/chats/{id}/jobs` for status/cancel and `/jobs/{id}/events` for debug only. `httpapi/AGENTS.md` must change: the chat sync stream becomes the only display path; job SSE is no longer the display authority.

#### Stream sanitizer and capture hold

- Keep the existing buffer/stream gate. The base prefix hold is intentional: it absorbs a possible opener, then releases after a short threshold so output continues. Small leakage at release is acceptable because the capture tail can repair it.
- When a boundary/tag actually matches, extend the hold for that capture. Default `CaptureHold` = 30 seconds (range 15-30), or until the stream ends, instead of releasing after the current 3 seconds. While capturing, the block body stays buffered.
- If the hold expires or the capture exceeds a safety cap, release the buffered text. Do **not** mark the regex rule or tag exhausted. The regex rule is the primary transform and still runs in the final `ApplyResponse` pass; the boundary is only a mid-stream capture signal. A failed boundary is a display leak, not rule failure. Later matches in the same stream may still be captured.
- `CaptureOnce` is separate: it is a rule-level final semantic (apply the rule to the first match only), not a timeout flag. Do not reuse it to disable a rule after a boundary miss.
- Multiple rules and tags must have independent capture state. One unclosed or failed span must not skip, disable, or block the boundary checks for another rule. The scanner considers all openers and supports nested/overlapping spans: hide the union of captured ranges and emit each rule's replacement when its own span closes. The final pass applies every rule to the full text and remains authoritative. Example: `<preplan>wefef<image>fsef` with an unclosed preplan must still let the `<image>` rule check and capture; if preplan times out, release its text but leave the image rule intact.
- Add optional per-rule settings on `regex.Rule`: `capture_hold_ms` and `capture_max_chars` (and/or `capture_max_tokens` if a tokenizer is wired). Zero means the stream default. A real token cap needs a tokenizer; the gate can enforce a rune/char cap cheaply, with the token cap evaluated at coarse intervals by the caller. Document the distinction; do not pretend a rune cap is a token cap.
- Fix the retraction path rather than removing the buffer. `rebaseStart` must include the boundary case `bestEnd == len(tail)`; the current `<=` check is the leak. The tail must cover the largest boundary/opener prefix, not a fixed 128 runes.
- When a released tail is later identified as part of a captured span, the capture buffer knows the exact suffix. Emit `stream_retract` immediately with `chars`, the matching tail `text`, and an optional `replacement` before the next delta. This can happen mid-block; do not wait for close or final completion. The client verifies the tail matches `text`; on mismatch it pulls REST.
- Always gate grouped party output. Add a party-specific gate for `<turn ...>`/`</turn>` so tags never render; parse sections on completion (or add an incremental section parser later). Until a section parser exists, grouped party can stream as one clean group candidate, not raw tagged text.
- Remove `stripPreplan` from the client delta path. The client applies `stream_delta`/`stream_retract` to the raw candidate only. If a defensive display filter is ever added, run it on a render copy and never feed the filtered text back into the candidate buffer.
- Each generated return is serial. Put a monotonic `stream_seq` on delta/retract events for that candidate. The client applies `expected` only; a gap or out-of-order value triggers a REST pull (`GET /chats/{id}/sync` or the job snapshot) and replaces the candidate. No chunk merging or reordering logic.

#### Client dataset and Lit

- `ChatSyncStore` is the only active-chat authority. Keep a normalized dataset, not one giant reactive object:
  - `historyById: Map<turnId, Turn>`
  - `historyOrder: turnId[]` sorted by position
  - `currentTurn: { user, slotsById, slotOrder }`
  - `candidatesById: Map<candidateId, Candidate>`
  - `jobsById: Map<jobId, Job>`
  - `epoch`, `seq`
- Stream keys use `(turn_id, member, target_id, candidate_id)`, where `turn_id` is a numeric id or a `TMP_UID`. `turn_committed` remaps the temp key in place; the DOM is keyed by `candidate_id` so the commit does not recreate the row.
- `historyById` is storage, not display. It may contain the committed current turn. The display selector is `historyOrder` minus ids present in current slots' `committed` field, then the current-turn panel. This is how the current turn stays out of history even after its rows are committed.
- Apply SSE events as transactions: validate epoch/seq, mutate a working copy, run invariants, then commit once and notify selectors. A failed invariant discards the batch and triggers a full snapshot.
- Batch stream deltas per animation frame at most. Apply deltas and matching retractions in wire order to the working candidate buffer; render the committed state once per frame. A retraction that arrives before the frame is applied before the render, so a leaked tail does not visibly persist.
- Replace changed entity objects on commit; do not mutate objects that a Lit component already rendered. Use selector subscriptions: `subscribeHistory`, `subscribeCurrentTurn`, `subscribeSlot(slotKey, candidateId)`. History components must not re-render on token deltas.
- `currentTurn` is a normal panel outside the virtual scroller:
  - user prompt slot,
  - main assistant slot,
  - party/universe slots,
  - pending placeholders with status.
- Each slot component subscribes to its own slot/candidate; a delta only re-renders that slot. Use `repeat()` keyed by turn id/slot key/candidate id, not array index.
- Center layout: context bar, history scroller, current-turn panel (max height with its own scroll), prompt bar. The current panel is always visible even when the turn is committed.
- Prompt bar state: `Send` when idle, `Stop & Send` when the current turn has active generation and text is present, `Stop` when active with an empty composer. A preference chooses silent cancel vs confirmation.
- Remove the 5s draft poll, `attachJob` display handoff, `refreshTurns`/`refreshDrafts` after done, and `swipeOriginals` as a separate visual state. Swipe is an in-place candidate change in the current panel.
- Cross-window: every window may open its own sync stream, or a master relays a `verify` nudge. Chat state must always be verified against `epoch`/`seq`; `BroadcastChannel` is not a state transfer authority. Keep it for UI/preference messages.
- Health checks run on stream open, `visibilitychange` visible, `online`, reconnect, and after a rejected action. Only a mismatch triggers a full resync; normal streaming stays event-driven.

#### Swipe, edit, and close rules

- Swipe on the current turn: add a candidate, select it, and update `(Committed, Member, ParentID)` in place. No row count change, no position change.
- A completed generation is committed immediately; there is no autosave delay for it. Unselected candidates are memory-only and may be lost on reload.
- Swipe on a non-current history turn: reject with a clear validation error, or implement an explicit "rewind to this turn" that makes it current and regenerates. Do not delete/reinsert history in the background.
- Edit current slot: update the candidate and the same row. Edit non-current turn: `history_patch`.
- Delete the current turn: the previous turn becomes current; rebuild the buffer. `history_delete` removes the rows.
- Regenerating an empty current turn uses the existing latest user prompt row as the anchor. It must not append a second user row. If that prompt was never committed, commit it once with the generated set; add a dedicated manager path/flag and a regression test.
- New user prompt: build the payload from history + the uncommitted prompt, commit the prompt, start a new anchor, cancel the previous turn's in-flight jobs, and emit `current_turn_closed` + `current_turn_reset`.
- Navigation/close: completed rows are already persisted. Do not call `commitAllDraftGroupsLocked`/`commitIfDirty`; the current-turn buffer is memory-only.

### Phased execution

**Phase 0 - pin the failures (tests only)**

- Add failing fixtures for split `<pre`/`plan>`/`>`, grouped party `<turn>` leakage, committed swipe row count/id stability, reload mid-stream, completion-commit position, late completion after a new prompt, and history/current placement.
- Record exact acceptance assertions in `docs/plans/chat-generation.md`; no production change.

**Phase 1 - server current-turn slice (landed)**

Phase 1A: `parent_id`/`parent_ids` with backfill and copy remap plus the buffered gate retraction and grouped-party gating.
Phase 1B: derived `TurnManager`, sync routes/events, immediate commit at reserved positions, turn-token late-result rejection, new-prompt cancellation/commit, greeting and blank-turn derivation, and the `chat_sync` capability.
Completed contracts live in [../subsystems/chat.md](../subsystems/chat.md) and [chat-reply.md](../subsystems/chat-reply.md).

**Phase 2 - client sync store and center layout**

Landed (2A):
- `state/chat-sync.ts` `ChatSyncStore` + `ChatSyncClient`: normalized history, ordered current-turn slots, per-slot subscriptions, frame-coalesced deltas/retracts, `stream_seq` checks, TMP -> row-id mapping, gap/epoch snapshot recovery, and capability gating.
- `current-turn-panel` / `current-turn-slot` outside the virtual scroller; `chat-history` reads `historyForDisplay` and suppresses its reserved tail while the panel owns the frontier.
- App-shell starts/stops one sync stream per open chat and probes health on visibility/online; reply handlers stop copying sync-owned tokens into top-level generation state.

Landed (2B):
- `ChatSyncStore` applies `history_patch`/`history_delete`; edits and deletes publish them from the server.
- Greeting-only chats expose the greeting draft as the `greeting` current slot; select/edit publish `slot_candidate_add`/`slot_select`.
- `current-turn-slot` has in-panel candidate arrows, inline edit, and swipe; committed selection uses the sync route and keeps the row id.
- Prompt bar shows Send / Stop & Send / Stop; `user.config.composer.confirm_cancel` chooses confirm vs silent cancel.
- Removed the normal-flow 5s draft poll, `stripPreplan`, and sync-owned refresh-on-done; a capability-less server keeps the poll/refresh fallback.
- Added store/panel/history fixtures for per-slot updates, keyed DOM, no `<pre` history, reload, chat switch, two windows, and greeting-only.

Landed (Phase 3):
- Party/universe slots keep their Phase 1B reservations and per-slot status; grouped sections commit to member slots.
- `RegenerateTurn` updates the same `chatlog` id/position; `SelectCurrentCandidate` rewrites the committed text of one candidate.
- Tested party swipe, candidate select, greeting draft/edit, blank-prompt regeneration (no duplicate prompt), and history events.
- The old group reopen/delete path is test-only (`draft_reopen_internal_test.go`); production swipes never delete/reinsert.

**Phase 4 - optional schema cleanup (landed)**

- `parent_id` landed in Phase 1; `origin` remains the display/search marker.
- Retired `turn_group`/`turn_draft`, the `/groups` and `/drafts` routes, `regenerate_draft`, `GroupID`/`ReplyToDraftKeys`, and `image.draft_key`.
- The opening greeting is a committed row seeded with session init; scenario changes rewrite/append it in one transaction.
- `/lastreply` targets committed rows only; command summaries are written after the row exists.
- Chat schema v11 drops the draft tables and image draft key; no compatibility shim remains.

**Phase 5 - guided universe UX (parallel, separate plan; not chat-sync scope)**

- This is the independent UX report in [guided-generation.md](guided-generation.md), not a chat-sync deliverable. It is landed there: dual-panel wizard, `GuidedDraftStore`, concurrent scenario/greeting requests, and review autosave.
- Streaming "thinking" remains a guided follow-up behind a separate SSE endpoint.

### Test matrix

| Area | Required tests |
|---|---|
| Sanitizer | buffered threshold release + immediate matching-tail retraction; split tags, false prefixes (`<3`, `<em>`), multiple blocks, unicode runes, close-at-boundary, grouped party `<turn>`; client mismatch -> REST pull |
| Regex gate | boundary tag and regex boundaries, no boundary = final-only, extended capture hold, timeout/cap release does not disable rule, multiple/nested rules (`<preplan>...<image>...`) stay independent, per-rule override |
| TurnManager | new turn -> candidates -> completion commits at reserved position -> swipe updates same id; reload derives the last turn; greeting-only no-generation; blank prompt regeneration does not duplicate the prompt; late completion rejected after cancel; parent identity; payload dedup |
| SSE | chat `seq` monotonic; per-candidate `stream_seq`; TMP_UID -> DB id remap; turn/member/target/candidate metadata; `slot_final`; duplicate/gap handling; snapshot-on-reconnect; epoch change; slow subscriber drop -> resync |
| Storage | insert on completion/update on swipe, parent backfill, `parent_ids` JSON round-trip/`json_each`, reserved positions, history/current derivation, idempotent completion |
| Client store | apply/ignore/gap, snapshot replace, rune-safe retract, history append/patch/delete, current turn placement |
| Lit | history DOM untouched on delta, only target slot re-renders, repeat key preserves DOM, scroll behavior, no `<pre` text |
| E2E | send, stream split tag, swipe committed, reload mid-stream, switch chat and return, completion commit, cancel/stop-and-send, greeting-only, empty-current regeneration, two windows |
| Guided | concurrent scenario/greeting requests, accept while pending, autosave final, name collision |

### Risks and lock order

- Define one lock order: `chat.lockChat` -> `TurnManager.mu` -> storage write. Never reverse. Never hold either across a provider call.
- Channel fan-out is bounded and non-blocking; a dropped subscriber is detected by the next seq gap and recovers by snapshot.
- Snapshot size is bounded by the history window and current candidates; cap/omit oversized debug payloads only, never visible candidate text.
- Server restart loses in-memory jobs and in-flight text; the snapshot derives the current turn from the newest user prompt/greeting and shows missing reply slots as interrupted. Completed rows remain.
- Keep `origin` and the existing search/branch contracts until a dedicated migration proves every reader is migrated.
- Do not mass-rename existing components. Use `ui-*` for new shared primitives; feature components keep their domain prefix.

### Pre-implementation review notes

These are gaps to resolve before coding; they are clarifications, not new scope.

#### Critical decisions

1. **Current-turn derivation edge cases.** The newest user prompt anchors the current turn; greeting-only and prompt-with-no-replies behavior is specified. Still define: user prompt moved to the last position, deleting the newest user prompt, assistant-only tails, and whether descendants move/delete with an anchor.
2. **Cancel semantics.** On a new prompt, commit any non-empty streamed text, drop empty slots, cancel the remaining jobs, and reject late results. Confirm that a partial reply is acceptable as the committed row, and that the send button/setting is the only confirmation surface.
3. **Uncommitted user prompt durability.** The prompt is used for the payload before it is committed. If the payload fails or the page reloads, decide whether it survives in memory/draft or is lost; use `request_id` to dedupe retries.
4. **TMP identity.** Confirm per-slot `TmpID` plus `AnchorID` for the turn; SSE `turn_id` means the row identity, not the frontier. Define the TMP -> DB alias map and `target_ids` for grouped reactions.
5. **History filtering is not a blocker.** The UI can know the current anchor/ids and filter them from the history window. Specify that it over-fetches by the current-turn count and advances `before` from the oldest visible history row, or add a current-aware query. Images anchored to current rows follow the same rule.
6. **Turn table removal prerequisites.** `turn_group`/`turn_draft` can be removed, but first move greeting editing/swiping, image `draft_key` anchoring, client `/groups` consumers, and migration tests off them. Confirm there is no hidden consumer.
7. **Parent consistency.** `parent_id` is the last committed row of the previous turn; confirm that this is correct when the previous turn ends with party/universe rows. Keep `parent_id == parent_ids[0]`.

#### Correctness and migration traps

- **Dual ownership:** `parent_id` and `TurnMeta.ReplyToTurnID`/`AnchorTurnID` will both exist. Declare the column authoritative and stop writing competing values, or keep a documented read precedence during migration. Do not let branch/commit paths update one and not the other.
- **Parent cleanup:** `ON DELETE SET NULL` only clears the scalar. Range delete, reorder, and grouped-reaction deletion must also clean `parent_ids` and re-anchor surviving children; otherwise the current slot identity `(member, parent)` can collide.
- **Reorder:** moving a parent away from its children can make parent flow disagree with position order. Decide whether reorder reparents children, restricts moves, or accepts a non-monotonic flow.
- **Branch/export/import/share:** every copy path must remap `parent_id` and `parent_ids`: `storage.InsertChatTurns`, `storage/branch.go`, bundle/export/import, sharing. `RemapTurnMeta` covers only meta today.
- **Search/compression:** completed current rows become FTS/compressor candidates. Decide whether to skip compression while the turn is the swipeable last turn; a swipe updates the row and invalidates its prompt/compressed state.
- **Images:** `image.anchor_turn_id` and `image.draft_key` must map from TMP_UID to the committed row id. Current-turn images render in the current panel, not history. Define queued images against an uncommitted slot.
- **Admission:** define whether a new prompt is queued or rejected while a turn has an active stream. A new prompt cancels the old turn's in-flight party/universe jobs; late completions are rejected by token. Decide the confirm/warn behavior for skipping party turns.
- **Job failure/cancel:** pending slots must be cleared or marked `interrupted`; completed rows remain. The final event must reconcile the candidate text with storage.
- **Turn table removal:** `turn_group`/`turn_draft` have no role once completed rows commit on completion. Move greeting editing/swiping, image `draft_key` anchoring, and client `/groups` consumers to the current-turn buffer; drop the tables in a chat migration with a test for existing data.
- **Position reservation:** the party set and universe reaction may not be known when the turn starts. Reserve main first, then party in selected order before their calls, then the universe reaction. If the expected set changes, define whether to allocate a new reserved position or rebalance.
- **Delete/move anchors:** deleting or moving the newest user prompt changes the current-turn anchor. Decide whether descendants move/delete with it or become orphaned; current-turn derivation depends on the newest user prompt.
- **Edit anchor with replies:** editing the newest user prompt after replies exist must not create a second prompt. Decide whether replies stay and become stale, or are deleted and regenerated with the edited anchor.
- **Parallel candidate race:** if two completions for one slot race, define which becomes the committed row. The current UI serializes generation per slot; keep that guard server-side too.
- **Partial completion:** main may commit while party/universe later fails. Decide how the current turn renders the partial set and whether a failed phase leaves a committed row or only a pending placeholder.
- **Schema migration:** adding a self-FK to `chatlog` with `foreign_keys=ON` needs a tested migration order, invalid-reference cleanup, and a chat schema bump. `parent_ids` needs JSON1/`json_each` verification in the SQLite build.
- **Guided concurrency:** `generateGuidedCard` calls `h.client().Stream` directly (`guided_routes.go:216`), bypassing `JobManager` queue/connection/adaptive caps. Concurrent scenario/greeting requests can exceed provider limits. Decide whether to route guided requests through the job queue or add a guided limiter.
- **SSE auth/reconnect:** EventSource/fetch reconnect must handle 401/refresh, epoch changes, and buffered events during a REST snapshot. Ignore `seq <= snapshotSeq`; do not drop newer events while `isResyncing`.
- **Optimistic prompt:** assign the TMP_UID and `request_id` before the POST; on rejection, remove only the matching optimistic slot. On retry, reuse the request id to avoid a duplicate user row.
- **Client scroll/rich text:** history filtering is current-aware (over-fetch by current-turn count or advance `before` from the oldest visible history row); stick-to-bottom behavior when the current panel grows and safe rendering of partial Markdown/HTML during streaming still need implementation tests.
- **Budgets/context bar:** decide whether `GET /context` includes the uncommitted current turn; otherwise the budget bar and the actual next payload disagree.

#### Surfaces to update

| Area | Files/contracts |
|---|---|
| Chat schema | `storage/chatlog.go`, `chatlog_read.go`, `chatlog_edit.go`, `chatlog_delete.go`, `branch.go`, `migrations.go`, `schema.go` |
| Chat domain | `chat/turns.go`, `reply.go`, `draft_regenerate.go`, `draft_groups.go`, `draft_variants.go`, `streamgate.go`, `jobs*.go`, `scroll` payload seam |
| HTTP/SSE | `httpapi/reply_routes.go`, new sync routes, `sse.go`, `httpapi/AGENTS.md` |
| WebUI | `api/types-chat.ts`, `state/store.ts`, `state/reply-runtime.ts`, `api/sse.ts`, `components/chat/chat-history*`, `last-reply*`, `turn-view`, search/turn-detail |
| Docs | `docs/subsystems/chat.md`, `chat-reply.md`, `ui.md`, `http.md`, `generation.md`, `server/src/chat/AGENTS.md` |
| Migration tests | existing-chat upgrade, branch copy, bundle/export/import, parent cleanup on delete/reorder |

#### Verification gaps

- Add migration tests for parent backfill and branch/export remapping before any client work.
- Add `-race` tests for concurrent slot updates, SSE subscribers, and completion vs cancellation.
- Add slow-consumer and reconnect tests that prove a lost delta becomes a REST snapshot, not a corrupted buffer.
- Add a test for the final `slot_final` replacement after a boundary leak.
- Add observability: resync count, dropped subscribers, capture timeouts, retractions, unresolved TMP ids, duplicate commit attempts.
- The E2E job is still advisory (`D-010`); do not treat it as a release gate until it is blocking.
- Define a feature flag/capability handshake so the old client can fall back during rollout.

### Open decisions before authorization

1. Retire per-job SSE as a display path now (recommended) or keep it as a debug stream alongside the chat sync stream?
2. Keep `origin` as a separate marker (recommended) or migrate/drop it in this work? `parent_id` is now part of Phase 1.
3. Guided final accept saves immediately (recommended) or saves only after an explicit review confirmation with undo?
4. Capture cap: enforce a cheap rune/char cap in the gate (recommended) or require a real token count with the tokenizer for every capture? A tokenizer-based cap is more exact but costs per-delta work; a rune cap plus a coarse token check is the safer default.
5. Cancel UX: use the send button as `Stop & Send` while active (recommended) plus a setting for confirm/silent cancel, or only a modal confirmation?
6. Greeting swipe/edit: update the single greeting row in place (recommended; no generation) or keep a separate greeting row per scenario first message? In-place keeps the current-turn model simple and avoids history duplication.
