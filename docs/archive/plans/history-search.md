# Full-history search (FTS5)

> **Status:** archived 2026-11-27. Landed/superseded record: frozen history,
> not current behavior. Any `Remaining`, `Open questions`, `Gaps`, unchecked
> box, or deferred list below is closed or carried in [PLAN.md](../../plans/PLAN.md);
> never read it as pending work.

**Status:** Landed 2026-11-22. Frozen record; see the banner above.

## Goal

A profile-wide, ranked full-text search over committed chat history that is
more useful than browser find (`Ctrl+F`): it searches across chats, understands
phrases/prefixes/boolean operators, ranks by relevance, returns highlighted
snippets, and can filter by chat, speaker/owner, role, origin, and date. Browser
find only matches the rendered rows currently in the DOM and has no ranking,
cross-chat scope, or server-side index.

## Storage

Each chat DB (`Chat_[ID].db`) owns its own FTS5 index because chat DB isolation
is intentional and chat delete/branch already operate per DB.

```sql
CREATE VIRTUAL TABLE chat_search USING fts5(
  text,
  content='chatlog',
  content_rowid='id',
  tokenize = "unicode61 remove_diacritics 2",
  prefix = '2 3'
);
```

- Index committed `chatlog` rows only (`role`, `member`, `origin`, turn text).
  Drafts are transient and are indexed when they commit.
- Keep it in sync with triggers on `chatlog` INSERT/UPDATE/DELETE
  (`chat_search(chat_search, rowid, text) VALUES('delete', old.id, old.text)`
  before update/delete). Triggers are the single writer; the reply/edit/delete/
  branch paths need no search-specific code.
- Backfill existing rows in a chat-schema migration:
  `INSERT INTO chat_search(chat_search) VALUES('rebuild')` (or row-by-row for a
  bounded rebuild), and set the chat schema version.
- Verify the bundled `modernc.org/sqlite` build exposes FTS5 before relying on
  it; the migration must fail loudly (not silently skip) if `MATCH` is
  unavailable.
- Search indexes are part of the chat DB backup/export automatically.

### Why not a browser text search

- Browser find cannot see older/virtualized history or other chats.
- No relevance ranking (`bm25`), phrase/prefix/boolean syntax, or filters.
- No snippets/highlights computed from stored text.
- No stable jump target (turn id) when the row is not loaded.

## Query and API

- `GET /search?q=&scope=&chat=&member=&role=&origin=&before=&after=&limit=&offset=`
  - `q` is FTS5 query syntax (`"exact phrase"`, `prefix*`, `AND`/`OR`/`NOT`,
    parentheses); empty `q` lists recent turns without ranking.
  - `scope=profile|chat` (default profile); `chat` accepts one numeric id for
    `scope=chat`.
  - `member` (party id), `role` (user/assistant/system), `origin`
    (reply/party/universe/greeting/...), and turn/date bounds filter before
    ranking.
  - `limit` default 20, max 100; `offset` for paging.
- Fan out across the profile's chat DBs (the profile store already knows
  `ChatIDs`), run each bounded query, merge by `bm25` score, and return the
  top page. Cap the fan-out (for example 100 chats per request) and expose a
  `truncated` flag; no cross-chat `ATTACH` keeps the isolation rule.
- Response hit:
  `{chat_id, chat_name, turn_id, role, member, owner, origin, position,
  created_at, score, snippet, highlights[]}`.
  Use `snippet(chat_search, 0, '<mark>', '</mark>', '…', 24)` and
  `bm25(chat_search, weight)`; higher weight for user prompts than assistant
  replies if desired.
- Searching one chat uses the same shape through the chat DB.

## UI

- Add a **Search** entry to the chat explorer (profile scope) and the history
  browser (current-chat scope), or a search field in the history browser.
- Result rows show chat name, speaker/owner, timestamp, snippet with
  highlights, and a jump action that opens the chat/history at `turn_id`
  (reuse the existing history-browser jump path).
- Filters: chat picker, speaker (party roster), role, origin, date range.
- Keyboard: `/` or `Ctrl+Shift+F` focuses search from the chat page; Enter
  searches, Escape clears.
- Empty state explains FTS syntax and links to examples.

## Constraints and follow-ups

- Chat DBs are isolated; no profile-wide FTS table. Fan-out is bounded (100
  chats); a worker pool is a follow-up, not part of this slice.
- Index only text, not images/lorebooks in the first pass; those
  can be separate scopes later.
- A chat branch copies rows into a new DB; triggers populate the new index
  automatically.
- Bulk delete and turn edits go through triggers; no extra invalidation.
- If FTS5 is unavailable in a future driver build, fall back to a per-chat
  `LIKE` scan behind the same API and mark results unranked, rather than
  failing search.
- D-108 tracks this note.

## Implementation notes (2026-11-22)

- **Schema:** chat v7 creates `chat_search` (`fts5(text, content='chatlog',
  content_rowid='id', tokenize="unicode61 remove_diacritics 2", prefix='2 3')`),
  the insert/delete/update triggers, and rebuilds existing rows in the
  migration. `modernc.org/sqlite` exposes FTS5; creation fails loudly if a
  future driver build does not.
- **Storage:** `storage.SearchChatTurns` returns ranked `SearchHit` rows with a
  plain snippet plus rune-index highlight ranges. Snippet markers are control
  characters, parsed in Go so the WebUI never trusts HTML.
- **Service:** `chat.Manager.Search` lists sessions (or one chat), fans out
  sequentially with a 100-chat cap, merges by `bm25` (empty query orders by
  timestamp), enriches chat name/owner, and paginates the merged page.
- **API:** `GET /search?q=&scope=profile|chat&chat=&role=&member=&origin=&before=&after=&limit=&offset=`.
  Bad FTS syntax maps to 400 `validation`.
- **UI:** the history browser's existing search field runs the ranked query (an
  empty query keeps browsing turns), with a single **This chat / All chats**
  toggle (this chat by default inside a session), role/origin filters, and the
  same virtual scroller switching between history rows and highlighted result
  snippets. A same-chat hit clears the query and loads history focused on that
  turn; a cross-chat hit opens the chat and reopens the browser focused on the
  turn. A compact in-chat `chat-search-panel` (hidden by default) sits between
  the budget row and history: `/search` opens it, `/search text` searches
  immediately, and a hit centers the turn in the main history. Opens from the
  explorer, menus, and Ctrl/Cmd+Shift+F.
- **In-chat quick panel:** `chat-search-panel` sits between the budget row and
  history, hidden until `/search` (or `/search text`, which also runs the
  query). It searches only this chat, shows up to 6 hits in a 132px scroll
  window centered on the best match, and a hit closes the strip and centers the
  turn in the main history. The history browser remains the cross-chat/full
  surface.
- **Out of scope now:** date pickers in the UI (API supports bounds), speaker
  filter chips, cross-chat worker-pool parallelism, and indexing
  images/lorebooks.
