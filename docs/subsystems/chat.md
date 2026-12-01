# Chat

## Status

current

## Scope

Chat sessions and committed history: creation, settings, turn rows and pull windows, branches, starred lore entries, full-text search, and the party roster.
Transient drafts and variants are [chat-drafts.md](chat-drafts.md); reply and command execution are [chat-reply.md](chat-reply.md); job execution, pools, SSE replay, and image pipelines are generation concerns.

## Owners

`chat` (sessions, turns, settings, party, branches, favorites, search, commands), `chat/prompt` (block-to-message transform).

## Overview

One chat is one `Chat_<id>.db`; `chat` writes raw rows to `chatlog`, `universe_settings`, and `party`, and never writes `compressed_text`.
The Scroll engine is read-only: `chat` links it at creation, pulls a window, and notifies after a change commits.
`chatlog.position` is the display and cursor scale; `id` is identity only.

## Precedence

Session creation: validate universe, scenario, greeting, and connection -> allocate the chat file -> write settings, fixed roster, and seeded members in one transaction -> open the engine.
Settings patch: validate the whole patch -> discard a scenario greeting draft -> commit every transient group -> cancel queued work -> write all keys together -> notify.
Scenario switch: an empty log reseeds the greeting draft; a started story appends the selected opener at the tail; an existing tail greeting is replaced, never stacked.
Pull window: `before` (position, exclusive) or `focus` -> filters -> newest-first limit + 1 -> reversed to display order.

## Ownership

| Concern | Owner | Contract |
|---|---|---|
| Session | `chat.Manager` | create, list, close, delete; engine link at open |
| Settings | `SettingsPatch` / `SessionInfo` | typed keys from `chatsettings`; one write per patch |
| Turn row | `storage.ChatTurn` | text, summary, origin, meta, position |
| Pull window | `ListChatTurnsWindow` | cursor plus filters; `has_more` and `next_before` |
| Branch | `chat.BranchSession` | source untouched; destination one transaction |
| Starred lore | `ListFavorites` / `AddFavorite` | reference only; cap 24 |
| Search | `chat.Manager.Search` | fan-out merge; per-chat isolation |
| Party roster | `AddPartyMember` / `NextPartyID` | row 0 is the user; ids never recycle |

## Invariants

- `chat` writes raw rows only; compressed text belongs to the compressor and summaries to command rules.
- Every logical chat mutation takes the striped per-chat lock (64 shards) and never holds it across a provider call.
- One transaction per logical mutation: session init, settings patch, branch clone, group commit, group reopen, and range delete.
- `position` orders history; range delete removes turns and optionally their image rows in one transaction, then marks later prompts stale.
- Turn and image reads are bounded newest-first windows (`before`/`limit`, `has_more`/`next_before`); the UI keeps one virtualized tail and pulls older pages on demand.
- A branch copies settings, roster, favorites, chat lorebook, turns, and anchored images into the destination DB in one transaction; media files are compensating and the source is never modified.
- Favorites store `scope`/`book`/`name` references; edits resolve through the owning book, and a deleted entry resolves as `missing` and can only be unstarred. A new note from the star panel creates a transient, ignore-budget, every-turn chat entry at priority 10000.
- FTS5 is external-content over `chatlog`; its triggers are the only writers, so reply, edit, delete, and branch paths carry no search code.
- Search never attaches chat DBs: profile scope fans out over at most 100 chats, merges by `bm25`, then recency, and paginates the merged page.
- Party row 0 is the user; NPC ids come from a monotonic counter (`party.next_id`) that survives deletion.
- Deleting a chat cancels jobs, drops drafts, removes the DB, then image assets; a media failure reports orphans without restoring the DB.

## Interface

- `POST /chats`, `GET /chats`, `GET`/`PATCH`/`DELETE /chats/{id}`, `POST /chats/{id}/close`, `POST /chats/{id}/branch`.
- `GET`/`POST /chats/{id}/turns`, `GET`/`PATCH`/`DELETE /chats/{id}/turns/{turnID}`, `POST /chats/{id}/turns/delete`, `POST /chats/{id}/turns/{turnID}/move`, `POST /chats/{id}/turns/{turnID}/editing`.
- `GET /chats/{id}/images` accepts `before` and `limit` and returns `images`, `has_more`, `next_before`.
- `GET`/`POST /chats/{id}/favorites`, `POST /chats/{id}/favorites/reorder`, `DELETE /chats/{id}/favorites/{favoriteID}`.
- `GET /search` accepts `q`, `scope=profile|chat`, `chat`, `role`, `member`, `origin`, `before`/`after`, `limit`, `offset`.
- `chat.Manager` `CreateSession` / `UpdateSettings` / `SessionInfo` / `ListSessions` / `BranchSession` / `ListTurnsWindow` / `Search` / `DeleteSession`.

## Failure modes

- Empty universe, unknown scenario, out-of-range greeting, or non-chat connection -> validation error; a failed creation removes the new chat file and its assets.
- Missing chat file -> `storage.ErrChatNotFound`; missing turn or group -> `storage.ErrNotFound`.
- A rejected settings patch leaves drafts, the greeting, and queued work untouched.
- Malformed FTS syntax -> validation error; an unreadable or foreign chat file is skipped and excluded from `chats_searched`.
- `limit` clamps to 500 turns and 100 search hits; `before` is a position, not a timestamp.
- A branch without a turn at or before the given id -> validation error; a missing source image drops that image row instead of failing the branch.
- Creating a favorite above 24 rows -> validation error; a dangling reference still lists as `missing`.
