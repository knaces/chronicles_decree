# Database

> **Legacy narrative (fold pending).** The canonical page is
> [subsystems/data.md](subsystems/data.md); machine facts are
> [generated/database.md](generated/database.md). Fold this page into `data.md`
> at its verification pass (D-154).

Full generated schema: [generated/database.md](generated/database.md).

## Tiers

| Tier | File | Scope |
|---|---|---|
| System | `<data>/App_Core.db` | Accounts, sessions, invitations, system config (`auth.mode`, listen/port overrides) |
| Profile | `<data>/users/<id>/profile.db` | Profile, APIs/connections, secrets, promptbook, characters, user lorebooks, config |
| Chat | `<data>/users/<id>/Chat_<ID>.db` | Session settings, chatlog, chat lorebook, party, transient groups/drafts, images |

Both profile and chat handles use WAL mode. Every handle uses
`SetMaxOpenConns(1)` because the pure-Go driver and concurrent writes otherwise
produce `SQLITE_BUSY`; WAL still allows readers.

Every handle uses WAL and opens with `_txlock` left at the driver default
(deferred `BEGIN`). Multi-step writes call `beginWrite` (`BEGIN IMMEDIATE`) so
they take the write lock up front; ordinary reads use autocommit SELECTs (or a
deferred read transaction when a consistent snapshot is needed). The project
pragmas ride on the DSN (`_pragma=busy_timeout(...)&_pragma=foreign_keys(1)&...`),
so every pooled connection - including a replacement after a driver-level
discard - gets `foreign_keys=ON`, `busy_timeout` (default 5000 ms),
`cache_size` (default 8 MiB per connection), `temp_store=MEMORY`, `synchronous`,
and a bounded `mmap_size` (default 16 MB; negative disables). These are app
settings under `app.sqlite` in `defaults/configs/app.json`; the System page shows
the effective values and the rough open-DB budget. `universe_character` cascades
on its universe row; other cross-tier references are explicit.

Multi-statement reads use `storage.Manager.BeginRead`/`BeginChatRead`
(`ReadTx`): a deferred `BEGIN` pins one WAL snapshot and `PRAGMA query_only=ON`
enforces read-only semantics until `Commit`/`Rollback` resets the connection.
The driver's `sql.TxOptions{ReadOnly:true}` only changes the BEGIN mode, so the
storage helper adds the write guard.

```go
tx, err := store.BeginRead(ctx)
if err != nil { return err }
defer func() { _ = tx.Rollback() }()
// several SELECTs see one consistent WAL snapshot
if err := tx.Commit(); err != nil { return err }
```

## Lifecycle

- `bootstrap.Prepare` opens/creates the global system DB. If it finds pre-auth
  data, it deletes and recreates the data directory for a clean start only
  while `app.debug.reset_pre_auth` is true (the shipped development default);
  with it false, startup fails with the offending directory named instead of
  deleting anything.
- `space.Manager.Get(userID)` lazily opens a profile space:
  - `profile.db` + chat DBs
  - per-profile `secret.key`
  - `media/` entity galleries (universe covers, character avatars)
  - managers for APIs, secrets, promptbook, characters, lorebooks, chats, scroll
- Spaces are cached while active. An idle reaper closes a profile after
  `app.spaces.idle_minutes` (default 30; 0 disables) when no request is in
  flight and no queued/running job remains. Closing a space stops the
  compressor and chat scheduler, checkpoints every open DB with
  `wal_checkpoint(TRUNCATE)`, and closes the handles; the next request reopens
  it. Idle chat handles also checkpoint and close after 5 minutes.
- Shutdown closes every space (same checkpoint/close path) before the system DB.
- Chat IDs are per-profile: `Chat_1.db` exists independently in each space.
- Startup does not open every profile; only the users who make requests.

The data directory also holds:

- `users/<id>/secret.key` — per-profile AES-256-GCM master key (`0600`).
- `users/<id>/images/<chatID>/` — generated image assets.
- `users/<id>/media/<kind>/<id>/<batch>/` — indexed universe/character galleries.
- `users/<id>/characters/<slug>/` — legacy character gallery images (one-time
  media migration only).
- `users/<id>/universes/<folder>/images/` — legacy universe gallery images
  (one-time media migration only).
- `shared/` — cross-profile bundles and notes.
- SQLite `-wal`/`-shm` sidecar files.

## Migrations

Versioned migrations live in `server/src/storage/migrations.go`. Cross-cutting
version policy (build tags, bundle formats, the pre-1.0 → 1.0 compatibility
boundary) lives in [versioning.md](versioning.md).

| Tier | Current version | Notes |
|---|---|---|
| System | 3 | `users`, `auth_session` (login families + device/UA/IP/risk), `auth_token` (hashed access/refresh, rotation state), `invitations`, `system_config` |
| Profile | 11 | character lorebook fields → sharing metadata → tagged `images` gallery → `quick_reply` snippets → `universe_override` per-profile universe overrides → character `personality`/`example` text → drop legacy `api.type` (type is a connection column) → promptbook `created_by`/`version` metadata → `api.name` column (label moved out of the config blob) → lorebook book `created_by`/`version` metadata |
| Chat | 8 | chatlog/swipe metadata → turn_group + turn_draft → `turn_draft.pending` placeholders → image `variant_of`/`steps`/`cfg` → `chat_search` FTS5 index + sync triggers → drop the retired `chat_state` table and add the `chat_favorite` shortlist |

- Each DB has its own `schema_version`.
- Migrations run one version per transaction.
- **Never edit a released migration**; append a new one.
- Pre-1.0 there is no upgrade path: dev data may be rebuilt when a shape
  changes, but the version still bumps so incompatible data fails loudly.
  Pre-auth `App_Core.db` data is still deleted/recreated at startup while
  `app.debug.reset_pre_auth` is true (development default); a release build
  sets it false and fails closed. The
  1.0 compatibility gate (migrate, import previous formats, backup/restore) is
  recorded in [versioning.md](versioning.md).

## Ownership

| Table | Tier | Owner |
|---|---|---|
| `users`, `auth_session`, `auth_token`, `invitations`, `system_config` | System | `storage` / `auth` |
| `schema_version` | All | `storage` |
| `config` | Profile | `storage` (generic config access) |
| `secret` | Profile | `secrets` |
| `api`, `connections` | Profile | `api` |
| `user` | Profile | `user` |
| `promptbook` | Profile | `promptbook` |
| `quick_reply` | Profile | `quickreplies` |
| `character` | Profile | `character` |
| `lorebook_book`, `lorebook` | Profile | `lorebookmgr` / `storage` |
| `universe_override` | Profile | per-universe generation overrides; no connection IDs in cards |
| `universe_settings` | Chat | `chat` / `storage` |
| `chatlog` | Chat | `chat` |
| `party` | Chat | `chat` |
| `turn_group`, `turn_draft` | Chat | `chat` |
| `image` | Chat | `chat` / `image` |
| `lorebook` | Chat | `lorebookmgr` / `storage` |
| `chat_favorite` | Chat | `chat` / `storage` (starred lorebook references) |

Universe templates live under `defaults/universe`; private universes live under
`users/<id>/universes`. They are files, not database rows.

## Provider rows (`api` and `connections`)

The two tables are one relationship, not two copies of the same settings:

- **`api`** = provider account: `name` (human label), `connection` (base URL),
  `api` (protocol key), `config` (endpoint policy, auth, default headers,
  concurrency). There is deliberately **no `type`** column.
- **`connections`** = one configuration on that account: `type`, `name`,
  `provider` label, `api_id`, `config` (model, tokenizer, generation/image
  params, extra headers, concurrency). There is deliberately **no
  protocol/base URL/auth** column.

`ON DELETE CASCADE` is present in the schema, but `api.Manager.DeleteAPI`
guards first and returns `ErrInUse` while connections still reference the
account. A profile that predates profile v8 keeps its data; migration v8 drops
the legacy `api.type` column (connection types had already been copied onto
`connections`). Migration v9 adds promptbook `created_by`/`version` metadata;
the promptbook manager canonicalizes legacy names and rewrites profile/chat
references at space open (D5). Migration v10 moves the API/provider label from
`api.config` into a dedicated `api.name` column.

## Indexes and pull windows

- `chatlog(position)` and `image(position)` are indexed for newest/older window
  queries.
- `chat_search` is a virtual FTS5 table (`content='chatlog'`,
  `content_rowid='id'`) with insert/update/delete triggers; it indexes committed
  turn text only and is rebuilt by the chat v7 migration.
- Cursors order by `position DESC, id DESC` and then reverse in Go; display order
  is always `position, id`.
- `image(anchor_turn_id)` supports per-turn image lookups.

## Rules

- `storage` is the only package importing `database/sql`.
- Domain packages own validation and behavior; storage owns handles and typed
  records.
- Never import a domain package from `storage`.
- Keep asset paths under the profile/data directory; validate resolved paths.
- Update `schema.go`, the migration, the repository, and generated docs together.

## Universe generation overrides (profile v6)

Connections are profile-scoped and universe cards are shareable, so universe
generation connection choices never live in a card or the shipped defaults.

Profile table (v6):

```
universe_override
  universe    TEXT PRIMARY KEY   -- universe name
  config      TEXT NOT NULL      -- JSON overrides, currently
                                 -- {"universe_generation":{"party":{"connection_id":N}}}
  created_at  INTEGER NOT NULL
  updated_at  INTEGER NOT NULL
```

Resolution for the universe party-response connection:

1. `universe_override.config` row for the chat's universe;
2. profile default `user.config.universe_generation.party.connection_id`;
3. the chat/universe connection.

A different resolved connection identity (base URL + secret account + model)
from the normal universe connection automatically selects the specialized
party-response payload. See `plans/party-generation.md`.

## Backup and integrity

```bash
cd server
go run ./cmd/dbtool -data ../data -check
go run ./cmd/dbtool -data ../data -out ../backups/latest
```

`-check` runs `PRAGMA integrity_check` and reports schema versions for the
system DB, every profile DB, and every chat DB. `-out` uses `VACUUM INTO`,
copies per-profile keys, universes, character galleries, images, and both
shared folders, and writes a manifest.

The admin UI (Settings → Backup) uses the same `storage.BackupData` path:
snapshots live under `<data>/backups`, download as zip, and a restore is staged
under `<data>/.restore-staging` + `restore.pending.json`. Staging checks
integrity and each DB's `schema_version` against this binary's per-tier maximum,
so a snapshot from a newer build is refused before it can replace live data.
`main` applies the staged copy before opening any database handle on the next
start. Stop the server first if you want a guaranteed frozen CLI snapshot; online
backups are transactionally consistent per DB.
