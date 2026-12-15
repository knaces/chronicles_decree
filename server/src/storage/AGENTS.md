# storage tripwires

- Only `storage` imports `database/sql`; domain packages use typed repositories.
- One `*sql.DB` per open file; WAL and pragmas ride the DSN, `SetMaxOpenConns(1)`.
- Chat handles open lazily and close after `DefaultIdleTTL`; never duplicate a handle.
- Migrations are append-only; bump the owning tier version; never edit a landed migration.
- Write mutations use `BEGIN IMMEDIATE`; multi-statement reads use `BeginRead`/`BeginChatRead`.
- Cross-tier references are explicit ids; no domain imports and no cross-file joins.
- `chatlog.position`/`image.position` order rows; `id` is identity only; completed turns are the only turn state (no draft tables).
- `chatlog.parent_id` is the authoritative reply target; `parent_ids` is primary-first; copy/branch paths remap both.
- Delete closes the handle before removing the file and its `-wal`/`-shm` sidecars.
- Inspection opens profiles with `OpenProfileReadOnly` (`mode=ro` + `query_only`); never migrate or checkpoint to read.
