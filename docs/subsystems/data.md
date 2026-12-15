# Data

## Status

current

## Scope

Three SQLite tiers, handle lifecycle, migrations, snapshots, and staged restore.
Backup and restore procedures live in `scripts/backup.ps1` / `backup.sh`; this page owns their invariants.

## Owners

`storage` (SQL, handles, schema, migrations), `space` (profile lifecycle and idle reaping), `uistate` (per-UI state documents and cleanup), `backup` (snapshots and restore swap), `fsutil` (bounded tree copy).

## Overview

`App_Core.db` is the global system tier; each account owns `users/<id>/profile.db` and its `Chat_<id>.db` files.
`storage` is the only package that imports `database/sql`; domain managers see typed repositories only.
Current table shapes are generated in [../generated/database.md](../generated/database.md).

## Precedence

The data root comes from `-data` / `CHRONICLES_DATA` (default `data`); every tier, backup, and asset path derives from it.
The system tier opens at bootstrap, a profile opens with its space on first request, and chat handles open lazily.
Idle spaces close after `app.spaces.idle_minutes` (0 disables); idle chat handles close after `storage.DefaultIdleTTL` (5m).

## Ownership

| Layer | Owner | Contract |
|---|---|---|
| System tier | `storage.SystemStore` | accounts, auth sessions/tokens, invites, `system_config` |
| Profile tier | `storage.Manager` | APIs/connections/secrets, libraries, universes, characters, media index, `ui_state`, `user.config` |
| Chat tier | `storage.Manager.Chat` | settings, chatlog, lorebook, party, images, favorites, FTS |
| Space lifecycle | `space.Manager` | one `Space` per account; open, reuse, reap, delete |
| Snapshots | `backup.Manager` | `<data>/backups/<timestamp>/` and staged restore |

## Invariants

- One `*sql.DB` per open file; `SetMaxOpenConns(1)` plus WAL and pragmas attached to the DSN.
- `storage` never imports a domain package; cross-tier references are explicit ids, never joins.
- Each tier owns a `schema_version` row and changes only by appending a migration; never edit or reorder a landed migration.
- Profile ledger ends at v22 (`user.updated_at`, `api.updated_at`, `connections.updated_at`, `quick_reply.updated_at_token`, `lorebook_book.updated_at_token`, `lorebook.updated_at_token`, all nullable RFC3339Nano); v23 is reserved for the P6 cutover relabel and is appended last.
- `storage.writeToken` is the only token producer: fresh UTC RFC3339Nano per call, clamped to last+1ns under a mutex so writes inside one clock tick stay strictly increasing.
- Existing integer `created_at`/`updated_at` columns keep seconds semantics; a token column is added beside them, never converted in place (`quick_reply`/lorebook JSON shapes unchanged).
- Tokens cover only the I-27 list; secrets, users/account, chat tables, media, and every other entity carry none. A NULL token is "unknown", so the first write is unconditional.
- Universe JSON adds `updated_at`; character and promptbook add `updated_at_token` beside their existing integer `updated_at` (`omitempty`, unknown-key tolerant, missing = null token).
- Write mutations use `BEGIN IMMEDIATE`; multi-statement reads use `query_only=ON` plus a deferred `BEGIN`.
- `dbtool -verify-ui-state` reads every profile through `storage.OpenProfileReadOnly` (`mode=ro`, `query_only`) and never migrates; `dbtool -relabel-ui-state` uses `RelabelUIState`, the same primitive v23 calls. Neither is an HTTP route.
- A chat id is allocated from the profile `config` counter before its file is created; delete removes its `ui_state` scope rows in a profile write transaction, then closes the handle before removing the file and `-wal`/`-shm` sidecars.
- `user` is a single row at id 1; `UpdateUserTx` runs read, patch, and write in one transaction.
- Chat and image pull windows rely on `idx_chatlog_position` and `idx_image_position`; `chatlog.position` is the ordering scale, not `id`.
- Backups use `VACUUM INTO` per database and copy `session.key`, per-profile `secret.key`, media/shared roots, and deployment defaults; `manifest.json` carries `format`, `version`, `created_at`, and `files`.
- Staged restore validates integrity and schema, journals each rename, and applies before any storage handle opens.

## Interface

- `storage.Open` / `OpenSystem` / `CreateChat` / `Chat` / `DeleteChat` / `ChatIDs` / `BeginRead` / `BeginChatRead`; `storage.OpenProfileReadOnly` opens an existing profile without schema or migrations for inspection, and `Manager.ListUIStateUsage` is the per-ui row/byte summary.
- `backup.Manager` `Create` / `List` / `Get` / `Delete` / `WriteZip` / `StageRestore` / `Pending`; `backup.ApplyPending` runs at startup.
- `storage.CurrentSchemaVersions` reports the system, profile, and chat versions this build supports.

## Failure modes

- Missing chat file -> `storage.ErrChatNotFound`; missing typed row -> `storage.ErrNotFound`; blocked delete -> `storage.ErrInUse`.
- A backup whose schema is newer than `CurrentSchemaVersions` is refused before live data is replaced.
- A failed restore rolls back from the journal; an unrecoverable split writes `restore.failed.json` and refuses startup.
- Broken backup folders are skipped by `List`; path-like names are rejected.
- Idle reaping skips spaces with in-flight requests or active chat jobs.
