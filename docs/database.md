# Database

Full generated schema: [generated/database.md](generated/database.md).

## Tiers

Two isolated SQLite tiers:

| Tier | File | Scope |
|---|---|---|
| App Core | `<data>/App_Core.db` | Global config, secrets, APIs/connections, user profile, promptbook, characters, user lorebooks |
| Chat | `<data>/Chat_<ID>.db` | One per chat: session settings, chatlog, chat lorebook, party, swipes, images |

Both use WAL mode. Every handle uses `SetMaxOpenConns(1)` because the pure-Go
driver and concurrent writes otherwise produce `SQLITE_BUSY`; WAL still allows
readers.

## Lifecycle

- `storage.Open(dataDir)` opens/migrates App_Core.
- `Manager.Chat(ctx, id)` lazily opens a chat DB and applies the chat schema.
- Chat handles are cached with last-used timestamps and swept after five
  minutes idle; `Close` closes everything.
- `Manager.CreateChat` allocates the next `Chat_<ID>.db` and creates the chat
  schema.
- Startup does not open every chat; only the ones requested.

The data directory also holds:

- `secret.key` — 32-byte AES-256-GCM master key, auto-generated (`0600`).
- `images/<chatID>/` — generated image assets.
- SQLite `-wal`/`-shm` sidecar files.

## Migrations

Migrations live in `server/src/storage/migrations.go`.

- Each DB tier has its own `schema_version` table.
- `migrateDatabase` runs each version in one transaction and records the
  version.
- **Version 1 is the clean baseline.** It rebuilds legacy character tables,
  drops/recreates incompatible lorebook tables, adds missing columns, dedupes
  rows before unique indexes, and backfills named user books.
- Migrations are append-only. Never edit a released migration; append a new
  version.
- Legacy dev data may be rebuilt or dropped; there is no deployed data contract
  yet.

## Ownership

| Table | Tier | Owner |
|---|---|---|
| `schema_version` | Both | `storage` |
| `config` | App Core | `storage` (generic config access) |
| `secret` | App Core | `secrets` |
| `api`, `connections` | App Core | `api` |
| `user` | App Core | `user` |
| `promptbook` | App Core | `promptbook` |
| `character` | App Core | `character` |
| `lorebook_book`, `lorebook` | App Core | `lorebookmgr` / `storage` |
| `universe_settings` | Chat | `chat` / `storage` |
| `chatlog` | Chat | `chat` |
| `party` | Chat | `chat` |
| `swipe` | Chat | `chat` |
| `image` | Chat | `chat` / `image` |
| `lorebook` | Chat | `lorebookmgr` / `storage` |

Universe lorebooks are embedded in `universe.json`; they are not database rows.
Universe character cards are files under the universe folder and are imported
into `character` on demand.

## Rules

- `storage` is the only package importing `database/sql`.
- Domain packages own validation and behavior; storage owns handles and typed
  records.
- Never import a domain package from `storage`.
- Keep asset paths under the data directory; validate resolved paths before
  serving.
- Update `schema.go`, the migration, the repository, and the generated schema
  doc together.
