# Profile Definitions and Defaults Ownership (D-105)

Status: steps 1-3, the starter/reload picker, the universe DB move, the reset
flow, and the media index landed 2026-11-22 (profile prompt snapshot + starter
import API + first-load UI + `universe`/`universe_character` tables with folder
migration + `POST /profile/reset` + profile v14 `media` index with batched
folders). This replaces the earlier "copy every definition file into the
profile" sketch with a DB-authoritative model.

## Landed

- Profile schema v12 adds `profile_defaults`; `space.Open` seeds the shipped
  `defaults.User` snapshot once and passes it to Scroll, chat/party/image
  defaults, guided generation, and the authenticated `GET /defaults`.
  Regex/promptbook presets still seed their own tables.
- `GET /profile/defaults/catalog` lists shipped universes/characters with
  imported state; `POST /profile/defaults/import` takes the selection payload
  (`universes`, `characters`, `mode`) and imports only those entries. `*`
  selects all; `skip|overwrite` are supported (universe copy is allowed).
- `app.sqlite.synchronous` (`full|normal|off`, default `normal`) applies to the
  system, profile, and chat databases.
- The first-load/reload picker (`components/library/defaults-picker.ts`) opens after
  authentication when `user.config.defaults_imported` is absent, selects all
  shipped content by default, supports clear/skip, and marks the profile on
  import. Settings → Profile has **reload defaults** (works in the master shell
  or a popped-out Settings window); reload preselects missing entries and can
  overwrite existing ones, and the catalog scans the template root so imported
  universes stay listed. Character templates are no longer auto-synced at
  space open.
- **Universe DB move (2026-11-22):** profile v13 adds `universe` and
  `universe_character`; `universe.Manager` reads/writes those rows and the
  `<data>/universes/<name>/images` gallery. `defaults/universe` is only the
  shipped catalog (catalog + `InstallTemplate`), bundles project rows through
  `ExportFiles`/`Import`, and `MigrateFolders` imports the pre-DB folders once
  (`user.config.universe_folders_migrated`). Media index/batches are landed
  (below).
- **Reset flow (2026-11-22):** `POST /profile/reset {clear_connections}`
  deletes every chat DB/image folder, universe/character card, promptbook,
  lorebook, quick reply, override, media folder, and the prompt snapshot in
  place, then re-seeds shipped prompts/regex/promptbook presets. APIs,
  connections, secrets, account/sessions, and UI prefs (`ui`/`layout`/
  `history`/`debug`) survive unless connections are explicitly included; the
  starter picker is offered again because `defaults_imported` stays absent.
  Settings → Profile has the confirmed action.
- **Media index (2026-11-22):** profile v14 adds `media` (`kind`,
  `owner_id`, unique `name`, relative `file`, `batch`, MIME/bytes/sha256/
  dimensions, tags/note, `position`). Universe/character galleries store files
  under `<data>/media/<kind>/<owner>/<batch>/` (batch = row index / 1000) via
  `entitymedia`; card/sheet `images` are projections, not stored JSON.
  `media_index_migrated` imports the legacy character/universe image folders
  once; bundles export/import through the index; reset and backups include
  `media/`. Chat images keep their per-chat path/index (the plan's later
  unification).

## Decisions

- **SQLite is the source of truth** for small structured definitions:
  universes, characters, promptbook entries, lorebooks, quick replies, prompt
  text, and their metadata.
- **Files are the boundary, not a second source**: images, import/export
  bundles, and the shipped `defaults/` catalog. There is no live file↔DB cache
  and no watched folder. Imports are explicit actions.
- **No mtime cache.** A DB cache verified by file stats still stats files on
  the read path and creates two owners for the same record. The DB is the
  record; `defaults/` is imported into it.
- **Prompt text is profile-owned.** The shipped `defaults/defines` text is a
  seed snapshot. Resolved prompt text comes from profile rows; per-chat
  overrides remain above it. App-level config is limited to runtime/bootstrap
  settings such as listen address, ports, and SQLite PRAGMAs.
- **First-run starter picker.** A new profile shows one picker for the shipped
  universes/characters (all selected by default, with a clear-all shortcut).
  The same importer backs later reimports.
- **Reset is opt-in about credentials.** Reset clears profile content and
  settings by default but keeps API connections/secrets unless the user
  explicitly includes them.
- **One profile DB for lorebooks.** Most books are tiny; SQLite handles large
  TEXT rows. Split a large book into a separate DB only if measured profile
  DB bloat or write contention appears (rough threshold: a single book over
  2–5 MiB or the user-library total over 20–30 MiB).
- **Images stay files with a SQLite index.** No image BLOBs in the definition
  DBs.

## Current state

| Family | Today |
|---|---|
| Promptbook | `profile.db` table |
| Characters | `profile.db` table; shipped cards scanned from `defaults/character` and synced at space open |
| User lorebooks | `profile.db` tables |
| Chat lorebooks | `Chat_[ID].db` |
| Chat definitions | `Chat_[ID].db` |
| Universe cards | JSON files under `defaults/universe` / `users/<id>/universes` |
| Universe lorebooks | Embedded in the card JSON |
| Prompt text | `defaults/defines` plus `user.config` overrides |
| Images | Files under universe/character folders and `images/<chatID>`; metadata split between JSON and SQLite |

The inconsistency is universes and the shipped template scans. Everything
else already follows the target shape.

## Target layout

```text
users/<id>/
  profile.db          # definitions, prompt snapshot, metadata, media index
  secret.key
  media/
    universe/<id>/<batch>/<image-id>.<ext>
    character/<id>/<batch>/<image-id>.<ext>
    chat/<chat-id>/<image-id>.<ext>
    shared/<batch>/<image-id>.<ext>
  shared/             # existing private file drop (explicit import/export)
```

`defaults/` stays next to the binary as the shipped catalog and seed source:
`defaults/universe`, `defaults/character`, `defaults/defines`,
`defaults/configs`. It is read for imports, not for every profile open.

## Storage shape

Existing tables stay: `promptbook`, `character`, `lorebook_book`, `lorebook`,
`quick_reply`, `secret`, `api`, `connections`, `user`.

Add (profile schema v12):

```sql
-- Imported base prompt snapshot (authoring text, grouping, image textgen,
-- guided prompts, party wrappers). One row per profile.
CREATE TABLE profile_defaults (
  id INTEGER PRIMARY KEY,            -- always 1
  config TEXT NOT NULL,              -- defaults.User-shaped JSON
  origin_version TEXT NOT NULL DEFAULT '',
  imported_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);

-- Universe cards; config is the card JSON without images and characters.
CREATE TABLE universe (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  config TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',   -- '' user | default
  source_key TEXT NOT NULL DEFAULT '',
  origin_version TEXT NOT NULL DEFAULT '',
  edited_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);

-- Universe-local character cards, keyed by the stable card key.
CREATE TABLE universe_character (
  universe_id INTEGER NOT NULL REFERENCES universe(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  config TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (universe_id, key)
);

-- Files stay on disk; this is the lookup/index.
CREATE TABLE media (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,                -- universe | character | chat | shared
  owner_id INTEGER NOT NULL DEFAULT 0,
  file TEXT NOT NULL,
  batch INTEGER NOT NULL DEFAULT 0,
  mime TEXT NOT NULL DEFAULT '',
  bytes INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL DEFAULT '',
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  tags TEXT NOT NULL DEFAULT '[]',
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX media_file ON media(file);
CREATE INDEX media_owner ON media(kind, owner_id, id);
```

Import provenance uses `source`/`source_key`/`origin_version` plus
`edited_at`; a shipped item deleted by the user remains deleted (tombstone or
absence plus the import marker).

Universe lorebooks stay embedded in the universe `config` map for atomic card
updates and one-file exports. Chat lorebooks stay in the chat DB. User
lorebooks stay in `profile.db`. A large-book split is a later migration if
measured.

## Profile creation and starter picker

1. Create `profile.db` and the media/shared directories.
2. Seed the non-optional defaults: prompt snapshot, promptbook presets, regex
   rules, and the SQLite schema.
3. Show the starter picker for shipped universes and characters, all checked
   by default, with **clear all** / **select all**. Importing the selection
   copies the shipped template folder (characters become `source=template`
   rows keyed by folder; universes land as private copies shadowing the
   read-only template).
4. There is no implicit bulk import: a headless client calls
   `POST /profile/defaults/import` with `*` (or explicit names) to accept the
   shipped content. The picker is a UI affordance over that same importer.
5. Reuse the same picker/import service from **Settings → Profile → Reload
   defaults**. Reload preselects only the missing entries and offers
   overwrite; the catalog scans the template root so an already-imported
   universe is still listed (nothing vanishes behind its private copy).

`defaults_seeded` moves from a promptbook-only marker to a profile import
record (version + selected families) so future shipped additions can be
offered without resurrecting deliberate deletions.

## Reset

`POST /profile/reset` with explicit options:

- default: clear chats, universes, characters, promptbook (except re-seeded
  presets), lorebooks, quick replies, prompt overrides, media, and chat
  databases; reimport defaults.
- default: **keep** API connections, secrets, and account/auth data.
- optional: include connections/secrets, and optionally keep selected content
  families.
- restart-applied or transactional where possible; close the space before
  removing databases and reopen from the fresh profile.

The UI presents a confirmation with the kept/cleared sections listed.

## Images

- `media` rows own tags/note/primary selection; the JSON image arrays in
  universe cards and character sheets become export projections only.
- Batch directories hold a bounded number of files. Use a deterministic batch
  (`id / 1000` or an explicit batch counter), never random names; the DB row
  carries the exact path.
- Chat images keep their current per-chat media path and index; the unified
  `media` table can serve them later without changing the API URL shape.
- Backups copy `media/` plus the DB index.

## Import / export and sharing

- Export a universe/character/promptbook/lorebook by reading DB rows and
  projecting the existing JSON/bundle shapes; no folder scan.
- Keep `.json` and `.tar.zst` formats for compatibility.
- D-107's `[prefix]_name_[user].json` naming applies to the sharing repository
  at the export/import boundary, not to internal storage.
- Explicit import only; no filesystem watcher.

## Migration sequence

1. Profile schema v12: `profile_defaults`, `universe`,
   `universe_character`, `media`, import markers.
2. One-time profile-open migration: read `users/<id>/universes/` folders into
   `universe`/`universe_character` rows and image files into `media`; import
   selected shipped defaults if the profile has no marker.
3. Move `universe.Manager` reads/writes to DB rows; keep JSON export/import as
   projections.
4. Move character template sync to the same explicit importer; stop scanning
   `defaults/character` at every open.
5. Seed `profile_defaults` from `defaults.User` and make Scroll/chat/image/
   guided generation read the profile snapshot instead of `m.defaults.User`.
6. Add reload/reset APIs and the starter/reload picker UI.
7. Remove runtime universe/character template scans; keep `defaults/` as the
   shipped catalog.

## SQLite durability

`app.sqlite.synchronous` (`full|normal|off`, default `normal`) is implemented:
`storage.OpenWithOptions`/`OpenSystemWithOptions` apply it to the system,
profile, and chat databases. WAL is still enforced. This is a startup-level
setting from `defaults/configs/app.json` or a deployment override; it is not a
per-profile setting.

## Non-goals for this pass

- No separate lorebook database or per-book DB.
- No image BLOBs in the profile DB.
- No live file cache or watched import folder.
- No change to chat DB isolation or chat bundle semantics.
