# Storage

**Purpose.** Persist all durable state in three isolated SQLite tiers with one owning manager, one handle per file, and transactional writes. Storage defines how state is organized and committed; domain managers decide what a write means.

## Tiers and ownership

| Tier | File | Owns |
|---|---|---|
| System | `App_Core.db` | accounts, roles, sessions/token families, invitations, system config, home access settings and its token (`home_access`, `secret`, system migration 7); minutes to log out after without activity and when a session was last used (system migration 9) |
| Profile | `users/<id>/profile.db` | profile config, chat registry (`chat`, profile migration 3), secrets, API/connection rows, promptbook, quick replies, universes/characters/lorebooks (including card extension definitions), favorites (`entity_favorite`, profile migration 8), sources (`entity_source`, profile migration 23), media index (`entity_media` gallery, ordered by `position` + `owner_action` durable action rows, profile migration 4), seed provenance, generic UI-state rows (`ui_state`, compound key `(ui, namespace, key, scope)`) |
| Chat | `users/<id>/chats/Chat_<id>.db` | chat settings (values copied at creation + the chat's own), chat log rows, chat lorebook, party roster, images (`chat_image`) and durable chat action rows (`chat_action`) added by chat migration 3, favorites/starred refs, rows held by a running regenerate (`replaced_row`), search index, card extension data (extension store compound key `(ext_uid, namespace, entry)`) |

- **System tier stays SQLite:** small, but accounts/session rotation/invitations/system config need atomic transactions; a JSON file would add locking/rewrite risk for no benefit.
- **Timestamps and revisions are first-class:** every durable table/entity carries `created_at`/`updated_at` and a compare token (integer revision, or `updated_at` for sparsely edited entities); internal state lives in real columns, not hidden `meta`/KV blobs when a domain owns it. Stored-shape exceptions: `chat_settings.data_json` holds the sparse settings object and `chat_row.meta_json` holds exposed `phase`/`job_id` plus the internal greeting `author` and reply `stage` keys, and `chat_row.variants_json` holds a reply's alternative texts, read and written only with their row.
- **Generic scoped stores:** UI state (profile DB: `(ui, namespace, key, scope)`) and card extension data (chat DB: `(ext_uid, namespace, entry)`) share the same single-table compound-key pattern: one table per database, namespace/entry grouping, revision/timestamp columns, no runtime DDL or per-UI/per-extension physical tables.

- One account = one profile space directory; every path addresses ids inside that space; cross-tier references are explicit ids, never joins.
- Each tier owns its schema version. A fresh install creates the baseline schema; every later change is an appended migration. Versions escalate independently; opening a newer schema than the binary knows fails loudly.
- Until 1.0 stored content is not converted when its shape changes. `oldestReadable` in `storage` names the version from which a tier's data has the shape the server reads (the numbers are there). `storage.Open` refuses an older file before writing to it. For the profile, requests then answer 503 `not_configured` with a plain message, and a backup with such a file is not restored; a chat concerns itself alone (next point). A profile stores every shipped setting, so removing one or taking a value away from it counts too: docsgen compares the settings with the committed `defaults.json` and fails until the profile version is raised.
- **One chat never stops the rest.** A chat whose database is too old, too new or damaged stays in the list, marked (`unreadable`: `older`, `newer`, `damaged`); opening it answers 422 `chat_unreadable`, and it can be renamed and deleted. Its file is never changed or removed by itself, and a backup holds and restores it as it is. Every loop over all chats asks `chat.Skip` whether to go on without one; any other error, such as a full disk, still ends the loop. What such a chat refers to can be deleted, since nobody can read the reference.
- `storage` is the only package importing `database/sql`. Repositories serve the owning manager; no other package reaches around an owner.

## Handles and transactions

- One connection per open database; pragmas (WAL, foreign keys, busy timeout) live in the DSN so pool reopens keep them.
- Writes use immediate transactions. Multi-statement reads use a read transaction (`query_only`) restored before the connection returns.
- Optimistic concurrency is the standard for durable updates: writes supply the known expected revision/timestamp (absent only for creation); a mismatch fails with a typed 409 conflict returning the current row. This covers entities, config, UI state, extension records, and chat rows/settings; chat state also serializes through per-chat locking.
- Commit hooks (`storage.CommitHooks`: `AfterCommit`/`AfterRollback`) let an owning manager tie compensating file cleanup (e.g. media bytes) to the transaction outcome; hooks never open handles or run SQL.
- BEGIN and COMMIT ignore cancellation: a cancelled request stops its statements, but a write that reached COMMIT is reported as what it was, and the connection is never left inside a half-open transaction.
- Handles open lazily: profile on first space use, chats on demand; idle chats close after a TTL with a checkpoint; idle spaces close when not serving requests or jobs; closing never leaves a handle referenced by another owner. Close blocks in-flight Read/Write operations (lifecycle lock) and rejects new ones as closed; a checkpoint that cannot acquire the database returns the typed busy error rather than ignoring SQLite's busy result.
- Backup/restore and integrity inspection run through the backup owner's contract; no second handle opens a live database outside the storage manager lifecycle. The integrity check (`storage.DB.QuickCheck`, SQLite `quick_check`) reads an open database through its own connection under the handle's lifecycle lock: writes continue, close waits. The backup owner checks one database at a time with a 10 s limit each and reaches profile and chat databases through the space manager, which refuses an account delete meanwhile.
- A profile space is a manager stack; active requests and jobs pin it (`BeginUse`/`EndUse`); deletion refuses busy spaces and closes handles before removing files.

## Owners beyond repositories

| Concern | Owner | Rule |
|---|---|---|
| Schema, migrations, typed repos, snapshot/checkpoint helpers | storage | only SQL writer |
| Profile config aggregate (`user.config`) | profile-config manager | single writer; domains mutate through it |
| Profile lifecycle (seeding, materialization, backfills) | profile bootstrap manager | idempotent steps, transactional per step |
| System config (`system_config`) | system-config manager | one owner for listen/auth/limits keys |
| Backup/restore state machine | backup manager | snapshot (files are copied before the databases and again after them when changed; when a media file that a copied row names is still missing, the databases are copied once more, and one newly missing then ends the backup with 409 `busy`, while one the app itself has lost is only logged; closed DB snapshots checkpoint WAL into single-file databases; manifest v2 rejects sidecars), manifest, staged restore, apply-pending, validation, rollback. A marker that cannot be replaced keeps its former content |
| Chat log positions | chat manager | single allocator for chat rows and image rows |
| Card extension data | extension manager | definitions on cards; per-chat records validated/revisioned; branch/delete hooks |
| Commands/actions | command/action manager | registry/parser; mutate only through owning managers |
| Durable action rows | generation manager | sole writer of `chat_action` (via chat sessions) and `owner_action` (profile tx); terminal records retained by bounded TTL; restart marks non-terminal rows `error` `job_lost` |
| Entity gallery media index | media manager | sole writer of `entity_media`; normalization caps; entity delete cleanup hook; catalog assets through `catalog.AssetPort` |
| Chat images | image manager | sole writer of `chat_image` via held chat sessions and shared allocator helpers; conditional status transitions/revisions |
| Media bytes | media store (`internal/media`), which also holds the [media limit](media-limit.md) | root `<spaceDataDir>/media/`; relative paths `<kind>/<owner>/<name><ext>` (`images/<chatID>/...`, `gallery/<entityKind>/<entityID>/...`, future `audio/<chatID>/...`); containment guard |
| Entity-scope cleanup | owning entity manager | deleting a chat/entity removes scoped rows in the same logical operation |

## Invariants

- A new staged restore is built beside the one already waiting (`.restore-staging`, `.restore-staging-next`); only the pending marker says which is applied, so a failure keeps the former.
- One writer per aggregate; transactions are short; no provider, HTTP, or lock wait inside a write transaction.
- No cross-tier transactions: cross-tier effects are ordered (write tier A, then tier B) and reconciled by idempotent operations.
- Every handle opens with the same pragmas; read-only opens never migrate or checkpoint.
- Fresh baseline plus append-only migrations; retired tables/columns are dropped in a migration, never kept.
- Deleting a chat removes its database files and its profile-scoped rows; failure leaves no silent partial record.

## Failure modes

- A name for a backup or for the replaced data is tried again only when it is taken; any other error of the file system ends the operation before anything is moved.
- A restore rolled back at its very end may have changed its staged files: they are checked again, and if so the user is told to stage from the backup again.
- Lock contention -> busy timeout then typed conflict/timeout error; never an unbounded retry loop.
- Crash mid-migration -> all missing migrations share one transaction, so the database stays at the prior version, or empty when it was new.
- Disk or handle failure -> typed error; manager state stays consistent; callers see failure, not partial success.
- Stale system schema -> startup fails loudly. Profile data from an older version that is no longer read, or from a newer version -> the app says which of the two it is; nothing in it changes. A chat like that -> only that chat cannot be opened (above).
- Interrupted restore -> journaled swap rolls back or blocks startup with a failed marker; no half-restored state is served.
- `POST /admin/backups/pending/apply` applies a staged restore by reloading the server in the same process: the swap replaces every database, so it runs with all of them closed, as at start. When the staged files are refused or the swap is rolled back, a reload continues on the previous data and reports `restore_error` in `GET /admin/status`; a start stops with the error instead.

## Future hooks

- 1.0 release gates: migrations, previous-format import, and operator backup/restore become compatibility contracts; manifest checksums and cross-DB consistency can be added in the backup owner.
- New entities get an owning manager and a migration; profile reset derives its content set from registered owners, not a hard-coded table list.
- Generic UI-state rows and entity-scope cleanup share one scope primitive.
