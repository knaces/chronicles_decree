# chat tripwires

- Every logical mutation takes `lockChat` (64 shards); never hold it across a provider call.
- One transaction per logical mutation: session init (settings/roster/greeting), settings patch, range delete, branch.
- `chat` writes raw rows only; `compressed_text` belongs to the compressor, summaries to command rules.
- `position` orders history; `id` is identity only; rebalancing changes positions, not ids.
- `parent_id` is the authoritative primary reply target; `parent_ids` is primary-first and only for grouped reactions; copy paths remap both.
- `TurnManager` owns the current-turn buffer, epoch, seq, and chat-wide events; assign seq under its lock, never hold it across provider calls or storage writes.
- Completed replies commit immediately at their reserved position; no transient turn/draft tables. Late results are dropped by the turn token.
- A committed swipe updates the same `chatlog` id/position via `UpdateChatTurnContent`; never delete/reinsert a committed row.
- A new user prompt cancels party/regenerate jobs, commits non-empty streamed text, invalidates the token, then appends the prompt.
- Party row 0 is the user; NPC ids come from `party.next_id` and never recycle.
- A settings patch validates the whole patch and writes all keys together; a rejected patch leaves the greeting, pending selection, and queued work untouched, and a sealing patch flushes the selection debounce before dropping the overlay.
- A branch copies into the destination in one transaction and never modifies the source; media copies are compensating.
- FTS triggers are the only search writers; reply, edit, delete, and branch paths carry no search code.
