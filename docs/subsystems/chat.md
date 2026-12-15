# Chat

## Status

current

## Scope

Chat sessions and committed history: creation, settings, turn rows and pull windows, branches, starred lore entries, full-text search, and the party roster.
Reply and command execution are [chat-reply.md](chat-reply.md); job execution, pools, SSE replay, and image pipelines are generation concerns.

## Owners

`chat` (sessions, turns, settings, party, branches, favorites, search, commands), `chat/prompt` (block-to-message transform).

## Overview

One chat is one `Chat_<id>.db`; `chat` writes raw rows to `chatlog`, `universe_settings`, and `party`, and never writes `compressed_text`.
The Scroll engine is read-only: `chat` links it at creation, pulls a window, and notifies after a change commits.
`chatlog.position` is the display and cursor scale; `id` is identity only; selection moves the swipe index immediately and the 300 ms debounce rewrites that committed row in place, while the buffer holds unselected candidates and pending text that is never stored.

## Precedence

Session creation: validate universe, scenario, greeting, and connection -> allocate the chat file -> write settings, fixed roster, seeded members, and the greeting row in one transaction -> open the engine.
Settings patch: validate the whole patch -> cancel queued work -> write all keys together -> rewrite or append the greeting -> notify.
Scenario switch: an empty log receives the opening row; a started story appends the selected opener at the tail; an existing tail greeting is replaced, never stacked.
Pull window: `before` (position, exclusive) or `focus` -> filters -> newest-first limit + 1 -> reversed to display order.

## Ownership

| Concern | Owner | Contract |
|---|---|---|
| Session | `chat.Manager` | create, list, close, delete; engine link at open |
| Settings | `SettingsPatch` / `SessionInfo` | typed keys from `chatsettings`; one write per patch |
| Turn row | `storage.ChatTurn` | text, summary, origin, meta, position, parent_id/parent_ids |
| Current turn | `chat.TurnManager` | boundary-derived overlay: slots/candidates, settlement and slot terminals, debounced selection, epoch/seq, chat-wide events |
| Sync view | `chat.Manager.SyncSnapshot` | newest history window, current turn, active jobs |
| Pull window | `ListChatTurnsWindow` | cursor plus filters; `has_more` and `next_before` |
| Branch | `chat.BranchSession` | source untouched; destination one transaction |
| Starred lore | `ListFavorites` / `AddFavorite` | reference only; cap 24 |
| Search | `chat.Manager.Search` | fan-out merge; per-chat isolation |
| Party roster | `AddPartyMember` / `NextPartyID` | row 0 is the user; ids never recycle |

## Invariants

- `chat` writes raw rows only; compressed text belongs to the compressor and summaries to command rules; a real text edit clears `compressed`/`compressed_text` and `summary`.
- Every logical chat mutation takes the striped per-chat lock (64 shards) and never holds it across a provider call.
- One transaction per logical mutation: session init (settings, roster, greeting), settings patch, branch clone, and range delete.
- `position` orders history; every delete commits first, then marks downstream prompts stale, clears edit leases, touches activity, notifies scroll, and publishes `history_delete` before `current_turn_closed`/reset; a boundary delete (`role=user` or greeting) is bounded `[position, nextBoundary.position)` and never orphans its responses or reaches a later turn; images re-anchor by `(position,id)`, and the overlay drops only when a deleted id is its anchor or a committed slot; a move rewrites position only, publishes `history_patch` for the moved row, and never drops a live overlay.
- Completed replies commit immediately at reserved positions; the boundary row is written after the payload is dispatched and before the first delta, and `start` follows the row; a stopped/cancelled text job commits its streamed prefix at reserved positions, drops empty/errored placeholders, emits no stop marker, and never stores `pending`; a boundary-only turn derives only its boundary identity slot (no pending `main` slot; pending comes from an active generation); the current turn is the rows after the newest boundary (`role=user` or greeting), ordered by `(position,id)`, so a greeting appended after a user row opens a new turn.
- Every `slot_start` ends in exactly one `slot_complete` (row) or `slot_remove` (no row), and `slot_error` precedes removal; a committed swipe updates the same `chatlog` id and position, selection publishes `slot_select` immediately and coalesces one `history_patch` row write after 300 ms (flushed on seal, stop, new generation, close, and a settings patch that drops the turn), and a late result after a new prompt is dropped by the turn token. A continuation row keeps `meta.slot=main` with `meta.phase=continue` and an empty `origin`; a user-tail continue is refused with `generate_required`.
- `TurnManager` assigns the chat-wide `seq` under its own lock; edits/deletes publish `history_patch`/`history_delete`, and a current row emits its slot candidate so only that slot re-renders; boundary identity slots carry no candidates; edit/delete/move/select refuse `409` naming the live text job kind/id while a text job covers the target, while a row before the live boundary stays editable/deletable and a second text job is refused while one is live; a greeting/scenario patch that would rewrite or append at/after the live boundary is refused `409`, a scenario append notifies `ChangeAppended`, a greeting rewrite notifies `ChangeEdited` with the row id and never marks prompts stale; a candidate delete is one buffer transaction that reindexes and publishes one full reset (`slot_remove` when the list empties), a selected delete with candidates left rewrites the row through the debounced selection, and the last-candidate delete routes the committed row through the single-row path so the turn becomes empty (R5); `EditTurn` persists `meta.edited=true` while preserving prompt stale, and greeting rewrites never set it.
- `parent_id` is the authoritative primary reply target; `parent_ids` is the ordered grouped-reaction set with the primary first, and copy paths remap both through destination ids.
- Turn and image reads are bounded newest-first windows (`before`/`limit`, `has_more`/`next_before`); the UI keeps one virtualized tail and pulls older pages on demand.
- A branch copies settings, roster, favorites, chat lorebook, turns at or before the target edge `(position,id)`, and anchored images into the destination DB in one transaction; media files are compensating and the source is never modified.
- Favorites store `scope`/`book`/`name` references; edits resolve through the owning book, and a deleted entry resolves as `missing` and can only be unstarred. A new note from the star panel creates a transient, ignore-budget, every-turn chat entry at priority 10000.
- FTS5 is external-content over `chatlog`; its triggers are the only writers, so reply, edit, delete, and branch paths carry no search code.
- Search never attaches chat DBs: profile scope fans out over at most 100 chats, merges by `bm25`, then recency, and paginates the merged page.
- Party row 0 is the user; NPC ids come from a monotonic counter (`party.next_id`) that survives deletion.
- Deleting a chat cancels jobs, removes the DB, then image assets; a media failure reports orphans without restoring the DB.

## Interface

- `POST /chats`, `GET /chats`, `GET`/`PATCH`/`DELETE /chats/{id}`, `POST /chats/{id}/close`, `POST /chats/{id}/branch`.
- `GET`/`POST /chats/{id}/turns`, `GET`/`PATCH`/`DELETE /chats/{id}/turns/{turnID}`, `POST /chats/{id}/turns/delete`, `POST /chats/{id}/turns/{turnID}/move`, `POST /chats/{id}/turns/{turnID}/editing`.
- `GET /chats/{id}/sync`, `GET /chats/{id}/sync/check?epoch=&seq=`, `GET /chats/{id}/sync/events?after=&epoch=`, `POST /chats/{id}/sync/slots/{slot}/select`, `DELETE /chats/{id}/sync/slots/{slot}/candidates/{candidateID}`, `GET /capabilities` (`chat_sync:1`).
- `GET /chats/{id}/images` accepts `before` and `limit` and returns `images`, `has_more`, `next_before`.
- `GET`/`POST /chats/{id}/favorites`, `POST /chats/{id}/favorites/reorder`, `DELETE /chats/{id}/favorites/{favoriteID}`.
- `GET /search` accepts `q`, `scope=profile|chat`, `chat`, `role`, `member`, `origin`, `before`/`after`, `limit`, `offset`.
- `chat.Manager` `CreateSession` / `UpdateSettings` / `SessionInfo` / `ListSessions` / `BranchSession` / `ListTurnsWindow` / `Search` / `DeleteSession`.

## Failure modes

- Empty universe/unknown scenario/out-of-range greeting/non-chat connection -> validation; a failed creation removes the new chat file and assets; missing chat/turn -> `storage.ErrChatNotFound`/`ErrNotFound`.
- A rejected settings patch leaves the committed greeting and queued work untouched; an edit/delete/move/select covered by a live text job (or a second text job) -> `409` naming the live job.
- Malformed FTS syntax -> validation error; an unreadable or foreign chat file is skipped and excluded from `chats_searched`.
- `limit` clamps to 500 turns and 100 search hits; `before` is a position, not a timestamp.
- A branch without a turn at or before the given id -> validation error; a missing source image drops that image row instead of failing the branch.
- Creating a favorite above 24 rows -> validation error; a dangling reference still lists as `missing`.
- A sync cursor older than the replay ring or from another epoch -> full snapshot; a slow subscriber is dropped and recovers the same way.
