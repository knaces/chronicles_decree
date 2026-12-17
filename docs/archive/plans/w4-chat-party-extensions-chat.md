# W4 chat core phase spec

**Parent:** [w4-chat-party-extensions.md](w4-chat-party-extensions.md). **Design:** [chat.md](../../../server/docs/chat.md), [streaming.md](../../../server/docs/streaming.md), [generation.md](../../../server/docs/generation.md), [http-api.md](../../../server/docs/http-api.md), [storage.md](../../../server/docs/storage.md), [configuration.md](../../../server/docs/configuration.md), [prompting.md](../../../server/docs/prompting.md), [prompting-cache.md](../../../server/docs/prompting-cache.md), [prompting-scroll.md](../../../server/docs/prompting-scroll.md), [prompting-lore.md](../../../server/docs/prompting-lore.md), [actions.md](../../../server/docs/actions.md), [images-media.md](../../../server/docs/images-media.md), [libraries-sharing.md](../../../server/docs/libraries-sharing.md), [extensions.md](../../../server/docs/extensions.md). W3 contracts: [w3-prompting-scroll.md](w3-prompting-scroll.md). Party tables: [w4-chat-party-extensions-party.md](w4-chat-party-extensions-party.md). Extension tables: [w4-chat-party-extensions-extensions.md](w4-chat-party-extensions-extensions.md).

This file freezes the chat tier DDL owned by chat core, chat settings keys, chat store lifecycle/locking, chat route/DTO names, W3 P4 chat-side integration contracts, and phase acceptance. It is an execution brief; design pages own behavior.

## 1. Frozen DDL (profile tier migration 3 + chat tier migration 2)

Storage owns migrations (`server/internal/storage/schema.go`). W4 appends profile migration 3 and chat migration 2; W3 frozen `chat_row` columns and `compression_lease` DDL are preserved verbatim (W4 columns are appended to `chat_row`). Party and extension tables frozen in their phase specs are added to chat migration 2 in the same phase-S change.

### 1.1 Profile tier migration 3: chat registry

```sql
CREATE TABLE chat (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_chat_updated ON chat(updated_at DESC, id);
```

- Profile chat registry is the single source for chat list/lookup/name updates; chat DB is the single source for settings, rows, lorebook, party, starred, extension records.
- Chat ids are opaque safe path segments; `Chat_<id>.db` under `users/<accountID>/chats/`.

### 1.2 Chat tier migration 2: chat core tables

```sql
CREATE TABLE chat_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  data_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE chat_row (
  id TEXT PRIMARY KEY,
  position INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  text TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  compressed_text TEXT NOT NULL DEFAULT '',
  compressed_at INTEGER NOT NULL DEFAULT 0,
  compressed_model TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL DEFAULT '' CHECK (origin IN ('', 'greeting', 'party', 'universe')),
  member_id TEXT NOT NULL DEFAULT '',
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_chat_row_position ON chat_row(position, id);

CREATE VIRTUAL TABLE chat_row_fts USING fts5(
  row_id UNINDEXED,
  text,
  tokenize = 'unicode61'
);

CREATE TABLE compression_lease (
  turn_id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  token TEXT NOT NULL,
  granted_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE chat_lorebook (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE chat_lorebook_entry (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES chat_lorebook(id) ON DELETE CASCADE,
  entry_key TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  spec_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  UNIQUE (book_id, entry_key)
);
CREATE INDEX idx_chat_lorebook_entry_book ON chat_lorebook_entry(book_id, position);

CREATE TABLE starred_note (
  id TEXT PRIMARY KEY,
  entry_id TEXT NOT NULL,
  book_id TEXT NOT NULL DEFAULT '',
  book_scope TEXT NOT NULL DEFAULT 'chat' CHECK (book_scope IN ('chat', 'profile')),
  position INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  comment TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  UNIQUE (book_scope, book_id, entry_id)
);
CREATE INDEX idx_starred_note_position ON starred_note(position, id);
```

- `chat_settings` is one aggregate row holding the flat sparse override object in `data_json` (same shape as profile config sparse flat keys); only registered keys pass validation. Creation snapshots are written into the same object at chat creation and behave as normal chat values afterwards.
- `chat_row` W3 columns (`position`, `role`, `text`, `summary`, `compressed_text`, `compressed_at`, `compressed_model`, timestamps, `revision`) keep the frozen names/defaults; `compress` SQL targets them unchanged. W4 appends `origin`, `member_id`, `meta_json` (`meta.phase`, `meta.job_id` keys; internal `author` key persists derived author without a DDL column while DTO `ChatRowMeta` exposes only `phase`/`job_id`).
- `parent` and `turn_ordinal` are NOT stored columns; they are derived per read/commit from `(position, id)` boundary scan (`parent` = turn boundary row id, empty for boundaries; `turn_ordinal` = zero-based boundary count).
- FTS5 index rows (`row_id`, `text`) are maintained by the chat manager in the same transaction as each committed row create/edit/delete; no triggers, no second writer. If the pinned modernc SQLite build lacks FTS5, stop and report before substituting a table.
- `starred_note` references an ordinary lorebook entry by `(book_scope, book_id, entry_id)`: `chat` scope = chat G1 book entry; `profile` scope = profile/user lorebook entry. New quick notes create a transient ignore-budget always-on chat G1 entry in the chat's default notes book; attaching an existing entry only creates the reference. Deleting a starred note removes only the reference; deleting a referenced entry leaves a missing reference until unstarred.
- Party tables (`party_state`, `party_member`) and extension store (`extension_store`) are appended to this same chat migration 2 per their phase specs.

## 2. Chat store lifecycle, locking, and S seams

`server/internal/chat/store.go` owns per-chat database handle lifecycle for one profile space. No other package opens a chat DB handler directly in W4; storage remains the only SQL driver and chat manager remains the single chat-table writer.

```go
type StoreOptions struct {
    IdleTTL time.Duration // <= 0 disables idle auto-close
    Clock   func() time.Time
}

type Store struct { /* per-chat entries, mutex */ }

type Session struct {
    ChatID string
    DB     *storage.DB // only valid until Release
}

func NewStore(dir string, opts StoreOptions) *Store
func (s *Store) Path(chatID string) (string, error)       // dir/Chat_<chatID>.db, validates chat id segment
func (s *Store) Acquire(ctx context.Context, chatID string) (*Session, error)
func (sess *Session) Release()                            // idempotent; unlocks per-chat op lock, updates lastUsed
func (s *Store) Snapshot(ctx context.Context, chatID, srcPath, destPath string) error
func (s *Store) Delete(ctx context.Context, chatID string) error
func (s *Store) Close() error
```

- `Acquire` pins an entry, waits on its per-chat operation mutex (the chat serialization lock), lazily opens/migrates `Chat_<id>.db` with `storage.Open(..., storage.Chat)` on first use, and returns the session. `Release` unlocks and records activity. Provider I/O never runs while holding a session; the reply pipeline acquires per state transition/commit.
- Idle sweep runs on `Acquire`: entries with no active refs and idle >= `IdleTTL` are removed and closed with a WAL checkpoint. `Close` closes all open handles for space shutdown. `Delete` waits for the per-chat lock, closes the handle, and removes `Chat_<id>.db` plus `-wal`/`-shm` sidecars (idempotent when absent).
- `Snapshot` serializes with active chat sessions: an open handle snapshots through `DB.SnapshotTo`; a chat with no open handle pins a per-chat entry like Delete and copies the closed file plus present sidecars to `destPath` under the per-chat lock (same layout as profile snapshot). Backup calls it through `backup.Options.ChatSnapshot` (`space.Manager.SnapshotChat`); missing source returns nil.
- Exported `chat.AcquireExisting(ctx, store, chatID)` validates the chat id, serializes on the per-chat operation lock, checks the data file exists inside the held lock, and returns typed `apperr.NotFound("chat data not found")` without creating files; `Manager.acquireExisting` calls it after the profile registry check and party reuses it.
- Chat ids validate as one safe path segment (`[A-Za-z0-9._-]`, no leading/trailing dot, no separators); invalid ids return `apperr.Validation`.

Space integration (`space.Space`/`space.Manager`, `cmd/chronicles`):

- `Space.Chats *chat.Store` is built in `openLocked` rooted at `ChatDir(dataDir, accountID)` with `StoreOptions{IdleTTL: m.opts.IdleTTL, Clock: m.clock}`; `Space.Close` closes `Chats` before the profile DB. `space.Manager.Delete` already closes the space before removing the profile directory.
- `space.Manager.SnapshotChat(ctx, accountID, chatPath, destPath string) error`: validates account id and resolves chat id from `Chat_<id>.db`; when the account space is open snapshots through `Space.Chats.Snapshot`, else copies the closed file/sidecars. Wired as `backup.Options.ChatSnapshot` in `cmd/chronicles` (`backup.New(..., backup.Options{..., ChatSnapshot: spaceMgr.SnapshotChat})`).
- Notify/invalidation seam (`server/internal/chat/notify.go`): `chat.TopicChanged = "chat.changed"`; `func PublishChange(bus *notify.Bus, change scroll.Change)`. Chat/party/extension managers publish after commit through this helper; phase I wires the per-space subscriber that forwards `scroll.Change` to the scroll engine's `ApplyChange` (and `ForgetChat` on chat delete). No new bus.
- Route module registration seam: `httpapi/chat_routes.go` exports `RegisterChatRoutes`, `httpapi/party_routes.go` exports `RegisterPartyRoutes`, `httpapi/extension_routes.go` exports `RegisterExtensionRoutes`; all three are appended to `DefaultRouteModules()` in `route_modules.go` after `RegisterPromptRoutes`. S creates the empty module functions; C/P/E fill them. Prompt route functions (`prompt_routes.go`) are never edited or duplicated.
- Connection delete reference guard seam (`server/internal/provider`): add `ConnectionReferenceChecker` (`ConnectionReferenced(ctx context.Context, connectionID string) (bool, error)`) and `Manager.ConnectionReferences` field; `deleteConnection` checks existence/revision, then the checker outside the write transaction (referenced -> `apperr.Conflict("connection is referenced", nil)`), then deletes with revision CAS inside the write transaction. Nil checker keeps current unconditional delete semantics. Phase I wires a space-level checker scanning chat settings `connection_id` and party member `connection_id` references across the profile chat registry.

## 3. Chat settings keys and creation snapshots

Single typed registry in the chat manager validates flat dotted keys; unknown keys, wrong types, and clear of unknown keys reject with `apperr.Validation`. Sparse semantics: absent = inherit/default, `0` is a meaningful value, clear removes the key. Creation snapshots are written at chat creation from request/effective values and are ordinary chat values afterwards.

| Key | Type | Mode | Semantics / W3 mapping |
|---|---|---|---|
| `universe_id` | string | creation snapshot | Active universe card id (empty = no card); resolved through W2 universe manager |
| `scenario` | string | creation snapshot | Active scenario name inside the card (empty = none) |
| `connection_id` | string | creation snapshot | Chat connection id; `scroll.ChatSettings.ConnectionID` |
| `promptbook.refs` | []string | creation snapshot | Chat extra promptbook refs appended after profile refs, deduped; `PromptbookRefs` |
| `greetings` | []string | creation snapshot | Scenario greetings copied at creation; greeting row variants |
| `greeting_index` | int >= 0 | live | Selected greeting variant index; default 0; only current scenario newest greeting is variant-selectable |
| `context.settings.max_tokens` | int > 0 | live override | MCW override; `MaxTokens`; absent inherits connection context size |
| `context.settings.rebuild_turns` | int >= 0 | live override | 0 auto, N turns; `RebuildTurns`; absent inherits connection/scroll |
| `toggles.instructions` | map[string]bool | live override | Instruction id toggles; `InstructionToggles`; absent inherits card default/required |
| `toggles.promptbook` | map[string]bool | live override | Promptbook entry toggles; `PromptbookToggles` |
| `regex.disabled` | []string | live override | Disabled rule ids; `RegexDisabled` |
| `actions.toggles.db` | bool | live override | Generated `<db>` body toggle; absent resolves true; `ActionsDBEnabled` |

- Additional W4/W5 keys use registered namespaced flat keys (for example `party.*`, `images.*`, `history.*`, `compression.*`); only keys registered by an owning phase are accepted. W4-owned keys above are the only keys chat settings accepts until later phases register theirs.
- Chat creation (`POST /chats`) materializes creation-snapshot keys from the request (validating universe/scenario/connection/promptbook refs; empty values stored as normalized empty values) and initializes settings/greeting state; effective inheritance is resolved by readers, not by copying profile values other than the creation snapshot fields. When scenario greetings exist, creation writes the initial greeting boundary row (`role=assistant`, `origin=greeting`, `meta.phase=greeting`, author = universe display name) at the first position using the selected `greeting_index`.
- Settings patches: greeting changes edit the newest greeting row when resulting greetings are non-empty, create a greeting boundary row in the same transaction when non-empty and no greeting row exists (allocator position, FTS insert, author from the resolved universe display name, publish append), and leave the newest greeting row untouched when resulting greetings are empty. Unknown keys persisted in `data_json` are skipped by typed projection and preserved untouched by valid patch/clear operations; patch/clear inputs still reject unknown keys and malformed known persisted keys still reject.
- `ChatSettings` -> `scroll.ChatSettings` mapping: `MaxTokens`, `RebuildTurns`, `InstructionToggles`, `PromptbookToggles`, `PromptbookRefs`, `RegexDisabled`, `ActionsDBEnabled`, `ConnectionID` map directly; `UserDisplayName`/`UniverseDisplayName` are derived from party user row/effective persona and active card display name, not stored settings keys.

## 4. Frozen chat route/DTO names

All chat routes are `AccessSession`; handlers live in `httpapi/chat_routes.go` (registration), `chat_dto.go`, `chat_handlers.go`. JSON fields snake_case, timestamps unix milliseconds, revisions int64 CAS. W3 prompt routes (`/chats/{id}/context`, `/payload`, `/commands`, `/turns/{turnID}/compression-lease`, `/compressed`) stay owned by `prompt_routes.go`. `turnID` in compression routes targets a committed `chat_row` id.

| Method / path | Request | Response |
|---|---|---|
| `GET /chats` | `NoRequest` | `ChatListResponse{Chats []Chat}` sorted updated_at desc, id |
| `POST /chats` | `ChatCreateRequest{Name, UniverseID, Scenario, ConnectionID string; PromptbookRefs []string; GreetingIndex *int}` | `ChatResponse{Chat Chat}` |
| `GET /chats/{id}` | `NoRequest` | `ChatResponse{Chat Chat}` (profile registry row) |
| `PUT /chats/{id}` | `ChatUpdateRequest{ExpectedRevision int64; Name string}` | `ChatResponse{Chat Chat}` |
| `DELETE /chats/{id}` | `ChatDeleteRequest{ExpectedRevision int64}` | `Empty` (removes profile row + chat DB files) |
| `GET /chats/{id}/state` | `NoRequest` (optional `limit` for newest rows) | `ChatStateResponse{Chat Chat; Settings ChatSettings; Rows []ChatRow; HasMoreRows bool}` |
| `GET /chats/{id}/rows` | `NoRequest` (query `before_position`, `limit`) | `ChatRowsResponse{Rows []ChatRow; HasMore bool}` (ascending `(position,id)`) |
| `PUT /chats/{id}/rows/{rowID}` | `ChatRowEditRequest{ExpectedRevision int64; Text string}` | `ChatRowResponse{Row ChatRow}` |
| `DELETE /chats/{id}/rows/{rowID}` | `ChatRowDeleteRequest{ExpectedRevision int64}` | `Empty` (boundary delete removes its turn) |
| `POST /chats/{id}/rows/delete-range` | `ChatRowDeleteRangeRequest{StartRowID string; EndRowID string}` | `Empty` (bounded by `[position, nextBoundary.position)`) |
| `POST /chats/{id}/rows/{rowID}/move` | `ChatRowMoveRequest{BeforeRowID string; AfterRowID string}` | `ChatRowResponse{Row ChatRow}` |
| `POST /chats/{id}/branch` | `ChatBranchRequest{ThroughRowID string; Name string}` | `ChatResponse{Chat Chat}` (new chat) |
| `GET /chats/{id}/search` | `NoRequest` (query `q`, `limit`) | `ChatSearchResponse{Hits []ChatSearchHit}` |
| `GET /search` | `NoRequest` (query `q`, `limit`) | `ChatSearchResponse{Hits []ChatSearchHit}` (profile-wide across chats) |
| `GET /chats/{id}/settings` | `NoRequest` | `ChatSettingsResponse{Settings ChatSettings}` |
| `PATCH /chats/{id}/settings` | `ChatSettingsPatchRequest{ExpectedRevision int64; Patch map[string]any; Clear []string}` | `ChatSettingsResponse{Settings ChatSettings}` |
| `GET /chats/{id}/lorebooks` | `NoRequest` | `ChatLorebooksResponse{Books []ChatLorebook}` |
| `POST /chats/{id}/lorebooks` | `ChatLorebookCreateRequest{Name string}` | `ChatLorebookResponse{Book ChatLorebook}` |
| `GET /chats/{id}/lorebooks/{bookID}` | `NoRequest` | `ChatLorebookResponse{Book ChatLorebook; Entries []ChatLorebookEntry}` |
| `PUT /chats/{id}/lorebooks/{bookID}` | `ChatLorebookUpdateRequest{ExpectedRevision int64; Name string}` | `ChatLorebookResponse{Book ChatLorebook}` |
| `DELETE /chats/{id}/lorebooks/{bookID}` | `ChatLorebookDeleteRequest{ExpectedRevision int64}` | `Empty` |
| `POST /chats/{id}/lorebooks/{bookID}/entries` | `ChatLorebookEntryCreateRequest{Key string; Position int; Spec json.RawMessage}` | `ChatLorebookEntryResponse{Entry ChatLorebookEntry}` |
| `PUT /chats/{id}/lorebooks/{bookID}/entries/{entryID}` | `ChatLorebookEntryUpdateRequest{ExpectedRevision int64; Key string; Position int; Spec json.RawMessage}` | `ChatLorebookEntryResponse{Entry ChatLorebookEntry}` |
| `DELETE /chats/{id}/lorebooks/{bookID}/entries/{entryID}` | `ChatLorebookEntryDeleteRequest{ExpectedRevision int64}` | `Empty` |
| `GET /chats/{id}/starred` | `NoRequest` | `StarredListResponse{Notes []StarredNote}` |
| `POST /chats/{id}/starred` | `StarredCreateRequest{EntryID, LorebookID string; BookScope string; Title, Text, Comment string; Position *int; Enabled *bool}` | `StarredResponse{Note StarredNote}` |
| `PATCH /chats/{id}/starred/{noteID}` | `StarredPatchRequest{ExpectedRevision int64; Title, Text, Comment *string; Position *int; Enabled *bool}` | `StarredResponse{Note StarredNote}` |
| `DELETE /chats/{id}/starred/{noteID}` | `StarredDeleteRequest{ExpectedRevision int64}` | `Empty` |
| `POST /chats/{id}/starred/reorder` | `StarredReorderRequest{IDs []string}` | `StarredListResponse{Notes []StarredNote}` |

DTO shapes:

- `Chat{ID, Name string; CreatedAt, UpdatedAt, Revision int64}`.
- `ChatRow{ID string; Position int64; Parent string; Role string; Author string; MemberID string; Text string; Origin string; Meta ChatRowMeta; TurnOrdinal int; CreatedAt, UpdatedAt, Revision int64}`; `ChatRowMeta{Phase string \`json:"phase,omitempty"\`; JobID string \`json:"job_id,omitempty"\`}`; `Parent` is the derived boundary row id (`""` for boundaries or no preceding boundary), `TurnOrdinal` is derived zero-based boundary count; `Summary`/compressed columns stay internal to rows/compress/prompt source.
- `ChatSettings{Values map[string]any \`json:"values"\`; Revision int64 \`json:"revision"\`; UpdatedAt int64 \`json:"updated_at"\`}` where `Values` is the flat dotted key object (known keys only).
- `ChatSearchHit{ChatID string; Row ChatRow}`; search query `q` trims and caps at 256 runes, `limit` default 50 max 100; hits ordered by chat updated_at desc then `(position, id)`; empty query returns validation error; search never mutates state or enters prompts.
- `ChatLorebook{ID, Name string; CreatedAt, UpdatedAt, Revision int64}`; `ChatLorebookEntry{ID, BookID, Key string; Position int; Spec json.RawMessage; CreatedAt, UpdatedAt, Revision int64}`; entry specs validate/normalize through the W3 `lore` hook like W2 entries. The shared `ChatLorebookResponse{Book; Entries []ChatLorebookEntry \`json:"entries,omitempty"\`}` populates `entries` only for GET; POST/PUT book-only responses omit the field.
- `StarredNote{ID, EntryID, LorebookID, BookScope string; Position int; Enabled bool; Comment, Title, Text string; CreatedAt, UpdatedAt, Revision int64}`; `Title`/`Text` reflect the underlying lorebook entry fields; position ordering uses `StarredReorderRequest` (all listed ids first in order, unlisted keep relative order after).
- 409 conflicts use `apperr.Conflict` with `current` payload where a resource/row is the conflict target; live-generation conflicts return 409 naming the live action/job (W5 action state supplies ids; W4 guards refuse when a covering lock/action is registered).

## 5. C Chat core phase contract

- **Profile chat registry:** `chat` table CRUD/list with CAS, name update, delete ordering (delete chat data then profile row; profile CAS failure returns typed conflict and leaves a retryable registry row; retry missing-files path completes; overlay drops after completed delete; `ChangeDeleted` publishes only after the profile delete completes). Profile registry Update/Delete serialize on a manager registry mutex so a concurrent rename cannot invalidate the CAS after file deletion. Chat creation creates profile row, opens chat DB (migration), writes settings snapshot + greeting row; branch creates new id/profile row and new chat DB with copied state.
- **Rows/positions/allocator:** chat manager owns one position allocator for chat rows and future image rows; W5 appends the image table migration and reuses the allocator seam (no second allocator). Exported session-held helpers `NextHistoryPositionTx(ctx, chatID, tx)` and `PositionOccupiedTx(ctx, chatID, tx, position)` include overlay reservations and all registered position sources; `PositionSource` reports max and point occupancy (`SourceName`, `Max`, `Occupied`). Row create/commit/edit/delete/move and branch copy are single-writer transactions updating FTS index (`chat_row_fts`) and clearing compressed/summary state on text edits; search index writes happen in the same transaction as row writes. Default position allocation leaves a gap after current max; move recomputes only the moved row's position with one neighbor using `+/-PositionGap` and both using the ordered midpoint, rejecting negative/overflow computed positions without renumbering or mutating; occupancy conflicts include all registered sources (`existing_row` for chat rows, typed `existing_source` for other sources); turn membership/parent/turn ordinal always derived from `(position,id)`.
- **Turns/boundaries/overlay/candidates/selection:** derive boundaries (user row or greeting row), turns, current-turn tail membership, and stage slots purely from rows; overlay/candidates are in-memory and server-authoritative; one overlay writer serializes commit, debounced selection flush, edit, delete, move, candidate add/drop, bind, and settle through the chat session lock with revision checks; `m.mu` covers short in-memory sections only and is never held across DB tx/I/O or session acquisition; `BindStageRow` flushes dirty selections before rebinding; `Stages(chatID)` returns deterministic sorted snapshots and `DropStages(ctx, chatID, names...)` performs explicit multi-drop with idempotent missing-chat cleanup; selection flushes on seal/stop/new generation/close/before conflicting mutation. Candidate selection (R1) is non-destructive; destructive regenerate runs inside the owning operation; delete change publishes after the delete tx commits even if later main reservation fails; runner errors drop all planned uncommitted stages (including candidate-bearing ones) while keeping stages bound to committed rows; no candidate table/partial marker/stop marker.
- **Operations:** R1-R6, continue, branch, edit, delete (one row or bounded range), move implemented as one primitive with thin entry points on the chat manager; branch copies settings, party roster, starred refs, chat lorebook books/entries, extension records (via extension manager hooks), rows `(position,id) <= through`, and anchored images when image table exists (W5); source untouched. Greeting boundary rows are never regenerate targets; only current scenario newest greeting is variant-selectable; older greetings sealed. Continue refuses empty/user-ended tails with `generate_required`. Range delete bounded by next boundary; deleting a boundary deletes its turn; 409 guards name live job when supplied by W5 action state.
- **Chat lorebook:** CRUD books/entries in chat DB (G1); entries validate via `lore.Normalize`/`ValidateSpec` hook; exposes `ChatLoreEntries(ctx)`/tx read adapter returning shared lore entry view (home `G1`, book name, key, position, spec) for prompt source, branch copy, and D-121 future copy. Starred refs as in §1; reference-only starred creates publish nothing while quick-note creates keep lorebook-added.
- **Compression wrappers:** chat manager exposes session-held `ScanCompressed(ctx, chatID, policy)` and `ClearCompressed(ctx, chatID, turnID)` (changed bool; empty compressed rows/absent leases are no-ops; `ChangeCompression` publishes after release only when state changed); W6 workers call these instead of raw `compress.Scan`/`ClearCompressed`; `compress.Acquire` verifies a committed `chat_row` exists in the lease transaction (missing -> `apperr.NotFound("turn not found")`).
- **Delete/cleanup:** deleting a chat removes its profile row and chat DB files (including extension records, search index, lorebook, party, starred, images, leases); publishes invalidation/forget after commit; failures typed, no partial silent record.
- **Tests (non-obvious):** CAS conflicts return current; row/position/turn derivation after delete/move/edit; FTS index maintained in same tx and profile-wide search isolation; branch prefix copy incl. mid-turn shorter tail, party/starred/lorebook/extensions copied, source untouched; range delete boundary/turn bounds; greeting create/variant seal; overlay selection serialization/revocation; chat settings key validation/clear/defaults/creation snapshot; chat store lazy open/idle checkpoint/snapshot/delete/locking; route registration metadata + strict decode + error envelopes.

## 6. I Integration phase contract (W3 P4 chat side + wiring)

- **PromptSource implementation (`server/internal/chat/prompt_source.go`):** concrete type implements `scroll.PromptSource` (`Snapshot(ctx, chatID) (scroll.Snapshot, error)`). It opens one chat `Session`/read tx for chat-owned data (rows -> `scroll.Row`, settings -> `scroll.ChatSettings`, G1 lore entries -> `lore.Entry`, party roster -> `scroll.PartyRoster`, extension snapshot via extension manager reader) and resolves profile-owned data via W2/W3 read APIs (`universe`, `character`, `lorebook`, `promptbook`, profile config scroll/regex/promptbook, `provider` connection snapshot/counter. Could be injected readers/interfaces for party/extension to avoid package cycles; no direct SQL outside owning managers). Snapshot fields: card/scenario from active `universe_id`/`scenario`, character sheets for party members/persona, resolved promptbook entries profile-first then chat deduped with toggles, `Scroll` settings from profile config, `LastCommittedRowID` newest prompt-visible committed row id, `LastActivityAt` newest prompt-visible row/settings activity, `CommitSeq` from chat committed state sequence used by engine pending detection, extension snapshot pointer (nil only when extension provider absent). System rows are excluded from prompt rows and last-row/activity derivation (stored rows API/search still include them); `PromptProfileData.ProfileLore` entries append to `Snapshot.ChatLore` after chat G1 entries in resolver order without reordering or field rewriting; settings row is read once.
- **Chat settings keys:** implement registry in §3 used by chat settings route, PromptSource mapping (`actions.toggles.db` absent -> `ActionsDBEnabled=true`), and creation snapshots.
- **Extension reader:** `extensions.Manager` read method returns `*scroll.ExtensionSnapshot` ordered definitions (validated card definitions; disabled/missing skipped; raw fallback reads keep records but omit injection) + current records; PromptSource calls it inside the same chat read tx. Missing definitions preserve records and are not injected.
- **Provider connection snapshot adapter:** map `provider.ConnectionSnapshot` -> `scroll.ConnectionSnapshot` (ID, ProviderIdentityKey, ContextSize, Counter -> Tokenizer, Scroll config decode with shipped fallback); `IdentityResolved` false when key absent; unresolved identity disables hints/fails closed.
- **PromptDeps closures (`cmd/chronicles` + space wiring):** all W3 routes stop returning `not_configured` when required chat/profile data exists: `ContextPreview`/`PayloadPreview` build snapshot + pull via per-space `scroll.ScrollEngine` preview (no provider calls/mutations/stored state); `Command` executes per-space `commands.Registry` (built-ins + `/store`, chat/extension `DataExecutor`, W5 action queue seam unset -> owner action commands return `not_configured` until W5); `AcquireLease`/`ReleaseLease`/`WriteCompressed` open chat session and call `compress` lease/CAS functions with the chat `*storage.DB` (model argument empty; route contract carries none). Per-space scroll engine instance and notify subscriber are owned by `space` composition (single instance, not per request).
- **Commands/DataExecutor seams:** W4 chat manager implements committed-row turn data commands (`summary`, `compressed_text`, text resolution for `/lastreply` owner selectors; never uncommitted tail; live-action guard with owner bypass, pending selection flush first, summary writes through the rows-owner revision-CAS summary helper), extension manager implements `/store` command targets over `commands.Registry`; W5 supplies real `ActionQueue` (`/image`, `/party`) and response transforms/commands after commit.
- **Notify/invalidation:** publishers call `chat.PublishChange` after commit with `scroll.Change` (`Kind`/`Action` vocabulary from W3; chat append emits appended/add; lorebook/starred/settings/party edits emit their kinds; branch/delete publishes forget/delete); space subscriber forwards changes to the chat's scroll engine (`ApplyChange`/`ForgetChat`); W3 invalidation mapping covered by tests (append no-op, settings/lore/party dirty, delete forget, compression clears).
- **Backup/connection guard:** `backup.Options.ChatSnapshot` wired to `spaceMgr.SnapshotChat`; provider `ConnectionReferences` wired to space connection-ref checker (chat settings/party member connection ids across registered chats) and tested through provider delete conflict.
- **Docs/verification:** regenerate docsgen outputs (`routes.md`, `api-requests.md`, `database.md`, `tests.md`) and update design pages only if frozen contracts change. Static `go build ./...`/`go vet ./...`; scoped tests `go test ./internal/{storage,chat,party,extensions,httpapi,space,scroll,compress,backup,provider} -v`; docs gate `go run ./cmd/docsgen -root .. -check`.
