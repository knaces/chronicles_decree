Issues
1. Guided universe
	- Has a weird page toggle instead of showing the generation in a dual panel (left for control, right for output) page
	- Generation is single threaded, this is okay on unverse shell but scenario and greetings SHOULD NOT be single threaded, see the dual panel design, it should allow for multiple request generation concurrently while the user decides what scenario or greetings they want. Also allow to show thinking or pending / complete for the generations
	- Universe doesn't autosave (if they accepted the draft, it should autosave (at the end of the full guided prompt, it should obviously autosave and not force the user to remember to save the universe again).
2. The <pre is still being outputted and not cleaned up (there should have been code to handle this of backtracking data during generation, not when it finished generation. Obviously when it is streaming, a mid adjustment can be sent before more text is sent, not after the fact since it is a continuous streamed output.
3. Committed swipe just appends, the whole issue is beyond stupid. Apparently the foundational system is stupidly designed



# Refactor Specification: Go Backend & Lit Frontend Sync Architecture

## 1. Database Schema & State Model
Drop the `origin` column and promote `parent_id` to a first-class nullable foreign key. Keep `meta` strictly for non-structural metadata.

### Updated SQLite Schema
```sql
CREATE TABLE IF NOT EXISTS chatlog (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL DEFAULT (unixepoch()),
    role TEXT NOT NULL,              -- API role: user | assistant | system
    member INTEGER,                  -- party attribution: 0=user, >0=member, -1=universe, NULL=internal system
    parent_id INTEGER,               -- first-class FK to chatlog(id) (replaces meta.target)
    text TEXT NOT NULL,
    summary TEXT,
    compressed INTEGER NOT NULL DEFAULT 0,
    compressed_text TEXT,
    position REAL NOT NULL DEFAULT 0, -- ordering: midpoint moves + rebalance (id is NOT order)
    meta TEXT NOT NULL DEFAULT '{}'   -- JSON auxiliary/non-structural metadata only
);
CREATE INDEX idx_chatlog_position ON chatlog(position);
CREATE INDEX idx_chatlog_parent ON chatlog(parent_id);
```

### Greeting / Initial Turn Handling
* **No `origin` column:** A greeting is simply the first committed turn (`position = 1.0`, `parent_id = NULL`).
* **Initial State:** On a fresh session, load the greeting directly into the **Current Turn Buffer** as a committed turn (`id = greeting.id`, `committed = true`) with `generationLocked = true` so generation controls are disabled on the UI unless the user explicitly resets to Turn 0 to re-pick/regenerate initial turns.

---

## 2. Go Server In-Memory State (`TurnManager`)
Because multiparty generation runs concurrently across goroutines, `TurnManager` must guard all reads/writes with a `sync.RWMutex` and serialize SSE sequence numbering inside the lock.

### Go Domain Structs
```go
type SwipeCandidate struct {
	ID   int64          `json:"id"`   // 0 = uncommitted, >0 = committed DB row ID
	Text string         `json:"text"`
	Ts   int64          `json:"ts"`
	Meta map[string]any `json:"meta"`
}

type TurnSlot struct {
	Member           int              `json:"member"`           // 0=user, >0=member, -1=universe
	ActiveIndex      int              `json:"activeIndex"`      // Index pointing to the currently selected candidate
	Candidates       []SwipeCandidate `json:"candidates"`       // All generated/swiped variants for this member in this turn
	Committed        bool             `json:"committed"`        // True if activeIndex matches the committed DB row
	GenerationLocked bool             `json:"generationLocked"` // True for initial greeting unless reset to Turn 0
}

type CurrentTurnState struct {
	ParentID int64             `json:"parentId"` // Committed turn ID this frontier replies to (0 if root/greeting)
	Position float64           `json:"position"` // Target DB position upon commit
	Slots    map[int]*TurnSlot `json:"slots"`    // Keyed by member ID (including 0 and -1)
}

type TurnManager struct {
	mu              sync.RWMutex
	db              *sql.DB
	sessionEpoch    string
	seq             uint64
	current         CurrentTurnState
	autocommitTimer *time.Timer
	autocommitGen   uint64 // Generation counter to prevent stale timer fires
	subscribers     map[chan SSEEvent]struct{}
}
```

### Strict State Transitions (All Executed Under `tm.mu.Lock()`)
1. **New Turn Triggered (`PrepareNewTurn`):**
   * Stop `tm.autocommitTimer` and increment `tm.autocommitGen`.
   * Execute `tm.commitDirtyLocked(ctx)` to flush any dirty/uncommitted slots into SQLite (updating any candidate `ID` from `0` to the inserted `LastInsertId()`) and emit `HISTORY_PATCH` for each committed row.
   * Clear `tm.current.Slots`, set `ParentID` to the last committed turn's ID, compute the next `Position`, and initialize `Slots` with a single empty candidate (`ID: 0, Text: ""`, `ActiveIndex: 0`, `Committed: false`) for every active member.
   * Broadcast `CURRENT_TURN_RESET` with the new `seq` **before** spawning any LLM generation goroutines.
2. **Regeneration / Swipe Addition (`AddCandidate`):**
   * Append `SwipeCandidate{ID: 0, Text: "", Ts: time.Now().Unix()}` to `slot.Candidates`.
   * Set `slot.ActiveIndex = len(slot.Candidates) - 1` and `slot.Committed = false`.
   * Broadcast `SLOT_CANDIDATE_ADD` and return the assigned `candidateIndex` to the LLM worker goroutine.
3. **Swiping (`SelectSwipe`):**
   * Update `slot.ActiveIndex = newIndex` and `slot.Committed = false`.
   * Broadcast `SLOT_SWIPE_SELECT` (including `turnId: slot.Candidates[newIndex].ID`, which is `0` if uncommitted).
   * Call `tm.resetAutocommitLocked()` to start/reset the 30-second autocommit timer.
4. **30-Second Autocommit (`resetAutocommitLocked`):**
   * Increment `tm.autocommitGen`; capture `gen := tm.autocommitGen`.
   * Schedule `time.AfterFunc(30*time.Second, ...)`:
     * Acquire `tm.mu.Lock()`. If `tm.autocommitGen != gen`, return immediately (prevents race if user swiped again or started a new turn right at the 30s mark).
     * Run SQLite transaction: `INSERT` if `candidate.ID == 0` (updating `candidate.ID` with `LastInsertId()`), or `UPDATE` if `candidate.ID > 0`.
     * Set `slot.Committed = true` and emit `SLOT_COMMITTED` + `HISTORY_PATCH` so the client updates `turnId` from `0` to the new DB ID.
5. **Reordering Turns (`ReorderTurns`):**
   * Call `tm.commitDirtyLocked(ctx)` to immediately commit the Current Turn Buffer.
   * Execute midpoint `position` update (and rebalance if gap `< 1e-5`) in SQLite.
   * Query the turn(s) with the highest `position` in SQLite (`ORDER BY position DESC LIMIT 1`), reconstruct `tm.current` around that single turn (`1` candidate per active member at that position, `Committed: true`), and emit `HISTORY_PATCH` + `CURRENT_TURN_RESET`.

---

## 3. Sync Protocol (REST + Ordered SSE) & Stream Sanitizer

### Lock-Coupled Sequence Numbers
Never assign `seq` outside `tm.mu.Lock()`. Every state mutation and every stream chunk goes through a single critical-section helper:
```go
func (tm *TurnManager) broadcastLocked(eventType string, payload any) {
	tm.seq++
	ev := SSEEvent{
		Epoch:   tm.sessionEpoch,
		Seq:     tm.seq,
		Type:    eventType,
		Payload: payload,
	}
	for ch := range tm.subscribers {
		select {
		case ch <- ev:
		default:
			// Slow consumer dropped; client will detect seq gap and call GET /api/chat/sync
		}
	}
}
```

### Granular SSE Event Payloads
* **`HISTORY_PATCH` / `HISTORY_DELETE`:**
  * Syncs individual committed rows by `id` (`id`, `position`, `role`, `member`, `parent_id`, `text`, `summary`, `compressed`, `compressed_text`, `meta`).
* **`CURRENT_TURN_RESET`:**
  * Replaces the client's `CurrentTurnState` buffer (used on new turn creation, reorder, or initial greeting load).
* **`SLOT_CANDIDATE_ADD` / `SLOT_SWIPE_SELECT` / `SLOT_COMMITTED`:**
  * Updates `member`, `activeIndex`, `turnId` (`0` if uncommitted, `>0` if committed), and `committed` boolean.
* **`STREAM_DELTA` (Out-of-Order Multiparty Safe):**
  * Payload: `{ epoch, seq, member, candidateIndex, appendText }`
  * Appends `appendText` directly to `clientState.currentTurn.slots[member].candidates[candidateIndex].text`.
* **`STREAM_RETRACT` (Tail-End Sanitization):**
  * Payload: `{ epoch, seq, member, candidateIndex, retractChars, replacementText }`

### Tail-End Stream Retraction (`StreamSanitizer`)
Each LLM generation goroutine owns an unshared `StreamSanitizer` struct (zero lock contention during token parsing):
* **Behavior:** Tracks whether the stream is inside an internal tag (e.g., `<preplan>`, `<think>`, or custom commands).
* **Handling Leaked Prefixes:**
  * Safe text is flushed immediately via `tm.AppendDelta(member, candidateIndex, cleanText)`.
  * When `<` is encountered, buffer runes while checking prefixes of known blocked tags (`<preplan>`, etc.).
  * **False Alarm** (e.g., `<3` or `<em>`): Flush buffered text as a normal `STREAM_DELTA`.
  * **Partial Leak Recovery:** If a partial tag prefix (e.g., `<pre`) already leaked to the browser before the tag match was confirmed during stream processing, emit `STREAM_RETRACT` with exact `retractChars` (`utf8.RuneCountInString` of the leaked prefix) and optional `replacementText`.
  * Suppress all tokens until the closing tag (`</preplan>`) is consumed, then resume normal `STREAM_DELTA` emission.

---

## 4. Browser Client (Lit & TypeScript Store)

### `ChatSyncStore` (Framework-Agnostic State + Lit `ReactiveController`)
* **Decoupled Memory:**
  1. `history: HistoryTurn[]` - **Always maintained sorted by `position ASC`** (SQLite queries always `ORDER BY position ASC`, and `HISTORY_PATCH` upserts by `id` and keeps the array sorted by `position`).
  2. `currentTurn: CurrentTurnState` - Mirrors server buffer.
* **Independent UI Reaction:** Upon update, the UI acts **independent of the server**. It updates in-memory state immediately and triggers Lit re-renders without waiting for server round-trips.
* **SSE Race Condition Guard:**
  ```ts
  handleSSE(ev: SSEEvent) {
    if (this.isResyncing) return;
    if (ev.epoch !== this.epoch || ev.seq !== this.lastSeq + 1) {
      this.triggerFullResync(); // Calls GET /api/chat/sync and replaces state atomically
      return;
    }
    this.lastSeq = ev.seq;
    this.applyEvent(ev); // Mutates local history or currentTurn, then notifies Lit hosts
  }
  ```
* **Rune-Safe Stream Retraction:**
  Use `[...candidate.text]` (Unicode code-point array, matching Go `utf8.RuneCountInString`) so multi-byte characters/emojis never misalign slice offsets:
  ```ts
  const runes = [...candidate.text];
  candidate.text = runes.slice(0, -payload.retractChars).join('') + (payload.replacementText ?? '');
  ```

### Lit Component Architecture
- <chat-app>: Owns ChatSyncStore and the EventSource connection.
- <chat-history-list>: Renders store.history (already sorted by position ASC) using repeat(store.history, (t) => t.id, (t) => html...). Note: store.history dictates the display order (position), while (t) => t.id is strictly the DOM element identity key so Lit moves existing DOM nodes smoothly when position changes instead of destroying them.
- <chat-current-turn>: Renders one <party-turn-slot> per member in currentTurn.slots.
	- Each <party-turn-slot> binds strictly to slot.candidates[slot.activeIndex].
	- Out-of-order streaming updates from concurrent Go goroutines only trigger re-renders on the specific <party-turn-slot> whose member received a STREAM_DELTA or STREAM_RETRACT.

5. Execution Order for the Coding LLM

1. Step 1 (DB & Go Structs): Update SQLite migration (drop origin, add parent_id), ensure all history queries use ORDER BY position ASC, and update repository queries to use sql.NullInt64 for parent_id and 0 for uncommitted in-memory IDs.
2. Step 2 (Go TurnManager): Implement the mutex-protected state machine with autocommitGen 30s timer cancellation, dirty flush on new turn/reorder, and lock-coupled broadcastLocked.
3. Step 3 (Go StreamSanitizer): Add the rune-aware tag lookahead and STREAM_RETRACT emitter to the Go LLM streaming loop.
4. Step 4 (TS ChatSyncStore): Implement epoch + seq continuity verification, automatic GET /api/chat/sync fallback, position-ordered history array upserts, and rune-safe STREAM_RETRACT slicing.
5. Step 5 (Lit Components): Refactor Lit components into pure ReactiveController consumers rendering store.history (position-sorted) with repeat() keyed by id for DOM tracking, and isolated <party-turn-slot> components for multiparty streaming.

