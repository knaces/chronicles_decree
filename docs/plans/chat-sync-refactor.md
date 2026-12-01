# Chat sync refactor lead

Deferred design lead. Do not authorize until the current draft/group model is verified. The raw note is archived under `docs/archive/notes/`; never read it as current behavior.

- The note proposes making `parent_id` a first-class `chatlog` column, dropping `origin`, and moving turn state into a `TurnManager` with a 30-second autocommit timer.
- It also proposes lock-coupled SSE sequence numbers, `HISTORY_PATCH`/`CURRENT_TURN_RESET`/`SLOT_*` events, a stream sanitizer with retraction, and a `ChatSyncStore` client.
- Current code already has a striped per-chat lock, draft groups, `streamgate.go` with `ReplyEventRetract`, and position-based history; `origin` still exists and `parent_id` is not a `chatlog` column.
- Verify each proposal against `server/src/chat/`, `server/src/storage/chatlog.go`, `server/src/chat/streamgate.go`, and `webui/app/src/state/store.ts` before writing an implementation plan.
- Do not replace the current draft/group model without a migration and test plan.
