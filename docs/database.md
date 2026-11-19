# Database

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

## Lifecycle

- `bootstrap.Prepare` opens/creates the global system DB. If it finds pre-auth
  data, it deletes and recreates the data directory for a clean start.
- `space.Manager.Get(userID)` lazily opens a profile space:
  - `profile.db` + chat DBs
  - per-profile `secret.key`
  - private `universes/`
  - managers for APIs, secrets, promptbook, characters, lorebooks, chats, scroll
- Spaces are cached for the process lifetime; shutdown closes every chat
  manager and profile store.
- Chat IDs are per-profile: `Chat_1.db` exists independently in each space.
- Startup does not open every profile; only the users who make requests.

The data directory also holds:

- `users/<id>/secret.key` — per-profile AES-256-GCM master key (`0600`).
- `users/<id>/images/<chatID>/` — generated image assets.
- `users/<id>/characters/<slug>/` — character gallery images.
- `users/<id>/universes/<folder>/images/` — universe gallery images (inside the
  universe folder, so copy and bundles carry them).
- `shared/` — cross-profile bundles and notes.
- SQLite `-wal`/`-shm` sidecar files.

## Migrations

Versioned migrations live in `server/src/storage/migrations.go`.

| Tier | Current version | Notes |
|---|---|---|
| System | 1 | `users`, `sessions`, `invitations`, `system_config` |
| Profile | 7 | character lorebook fields → sharing metadata → tagged `images` gallery → `quick_reply` snippets → `universe_override` per-profile universe overrides → character `personality`/`example` text |
| Chat | 4 | chatlog/swipe metadata → turn_group + turn_draft → `chat_state` notes |

- Each DB has its own `schema_version`.
- Migrations run one version per transaction.
- **Never edit a released migration**; append a new one.
- There is no legacy upgrade path yet. Pre-auth `App_Core.db` data is deleted
  and recreated on startup; this is a clean-start project with no deployed data.

## Ownership

| Table | Tier | Owner |
|---|---|---|
| `users`, `sessions`, `invitations`, `system_config` | System | `storage` / `auth` |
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

Universe templates live under `templates/universe`; private universes live under
`users/<id>/universes`. They are files, not database rows.

## Indexes and pull windows

- `chatlog(position)` and `image(position)` are indexed for newest/older window
  queries.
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

## Universe generation overrides (planned, profile v6)

Connections are profile-scoped and universe cards are shareable, so universe
generation connection choices never live in a card or `defaults.json`.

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
copies per-profile keys/universes/images and `shared/`, and writes a manifest.
Stop the server first if you want a guaranteed frozen snapshot; the online
backup is transactionally consistent per DB.
