# W6 backup and restore: frozen contracts

**Parent:** [w6-ops-systems.md](w6-ops-systems.md). **Design:** [storage.md](../../server/docs/storage.md), [security.md](../../server/docs/security.md), [http-api.md](../../server/docs/http-api.md).

## 1. Storage helpers (seam phase)

Added to `storage` (only package importing `database/sql`):

```go
// SnapshotTo writes a consistent SQLite snapshot of the open DB to destPath
// (checkpoint WAL or equivalent SQLite backup into dest; dest overwritten/created).
func (db *DB) SnapshotTo(ctx context.Context, destPath string) error

// CheckCompatible opens path read-only (no migration, no checkpoint, no sidecars
// beyond SQLite read-only rules), reads schema_migration max version, and fails
// with ErrSchemaTooNew when stored version > this binary's max for tier; missing
// schema_migration is treated as version 0 (compatible only if tier known).
func CheckCompatible(ctx context.Context, path string, tier Tier) error

// SchemaVersion reads the stored schema_migration max version without migrating.
func SchemaVersion(ctx context.Context, path string) (int64, error)
```

- `SnapshotTo` never leaves a live handle referenced elsewhere; it runs through the existing open handle and serializes with the single connection.
- `CheckCompatible` classifies errors as typed: newer schema -> `ErrSchemaTooNew`; corrupt/not-a-database -> a storage error (backup wraps as validation/rejection).

## 2. `backup` package

```go
const (
    Format = "chronicles-decree-backup"
    Version = 1
    backupsDir = "backups"
    manifestName = "manifest.json"
    pendingName = "restore.pending.json"
    stagingName = ".restore-staging"
    oldPrefix = ".restore-old-"
    restoreStateName = "restore.state.json"
    restoreFailedName = "restore.failed.json"
)

type FileEntry struct { Path string `json:"path"`; Size int64 `json:"size"`; SHA256 string `json:"sha256"` }
type Manifest struct { Format string `json:"format"`; Version int `json:"version"`; CreatedAt int64 `json:"created_at"`; AppVersion string `json:"app_version,omitempty"`; Files []FileEntry `json:"files"` }
type Backup struct { Name string `json:"name"`; CreatedAt int64 `json:"created_at"`; Files int `json:"files"`; Bytes int64 `json:"bytes"` }
type PendingRestore struct { Source string `json:"source"`; Staged string `json:"staged"`; CreatedAt int64 `json:"created_at"` }
type ProfileSnapshotter interface {
    SnapshotProfile(ctx context.Context, accountID, destPath string) error
}
type Options struct {
    AppVersion string
    Clock func() time.Time
    ChatSnapshot func(ctx context.Context, accountID, chatPath, destPath string) error // optional; nil copies closed chat files
}
type Manager struct { ... }
func New(dataDir string, systemDB *storage.DB, profiles ProfileSnapshotter, opts Options) *Manager // space.Manager implements ProfileSnapshotter at integration
func (m *Manager) Root() string // <dataDir>/backups
func (m *Manager) Create(ctx context.Context) (Backup, error)
func (m *Manager) List() ([]Backup, error) // valid manifests only, newest first
func (m *Manager) Get(name string) (Backup, Manifest, error) // ErrNotFound / ErrInvalidName
func (m *Manager) Delete(name string) error
func (m *Manager) StageRestore(ctx context.Context, name string) (PendingRestore, error)
func (m *Manager) Pending() (PendingRestore, bool, error)
func ApplyPending(ctx context.Context, dataDir string) error // startup; before any DB handle opens
```

Errors: `ErrNotFound` -> apperr.NotFound, `ErrInvalidName` -> validation, validation failures -> apperr.Validation/Conflict; filesystem failures -> internal. Backup names are directory basenames, no separators/dot prefix.

### Create (snapshot)

- Backup name: UTC timestamp `20060102-150405` with `-2`, `-3`... suffix on collision; created under `<dataDir>/backups/<name>/` (temp dir then atomic rename; remove partial on failure).
- Snapshot contents: recursive copy of live data tree excluding `backups/`, `cache/`, restore artifacts (`restore.pending.json`, `restore.state.json`, `restore.failed.json`, `.restore-staging`, `.restore-old-*`), and temporary files; includes `App_Core.db` (accounts/sessions/system config/signing key), `users/<id>/profile.db` (+ `secret.key`, future chat DBs `users/<id>/chats/*.db`, shared dirs).
- DB files: system DB uses `systemDB.SnapshotTo`; profile DBs: for each account dir under `<dataDir>/users`, if a snapshotter is wired ask `profiles.SnapshotProfile(ctx, accountID, destPath)` (space manager pins/locks and calls `db.SnapshotTo`; tests inject a fake/copy snapshotter); when no snapshotter or profile absent, copy `profile.db` plus matching `-wal/-shm` sidecars if present (cleanly closed handles have no sidecars after WAL checkpoint). Chat DBs: copy `chats/*.db` plus sidecars; `Options.ChatSnapshot` hook reserved for W4 open chat handles (nil copies files). Copy non-DB files (secret keys, shared folders) with containment (no symlink escape).
- `manifest.json`: format/version/created_at/app_version + sorted files with relative slash paths, sizes, `sha256`; exclude manifest itself; written after files. Any copy/snapshot error removes partial backup and fails.
- `List`/`Get` read manifest; corrupt/foreign backup directories are skipped in List and return validation/not_found in Get.

### Stage restore and ApplyPending state machine

- `StageRestore(name)`: validate backup name/manifest/checksums/integrity and compatibility (see below) before staging; copy backup files to `<dataDir>/.restore-staging` (fresh dir; remove previous staging) and write `restore.pending.json` `{source, staged: ".restore-staging", created_at}` atomically. Existing pending restore is replaced (latest wins) or rejected if swap active; marker never overwrites a live swap state. Return PendingRestore; server restart required (response field `restart_required: true`).
- `ApplyPending(ctx, dataDir)` runs at startup **before** opening system/profile DBs:
  1. If `restore.failed.json` exists -> return error naming marker; server refuses to start (operator recovery).
  2. If `restore.state.json` exists: done phase -> finish cleanup; other phases -> rollback exactly the journaled moved entries (`MovedOld` back from old dir, `MovedNew` back from data dir to stage), clear state, return error stating interrupted swap was rolled back and restart is required. If rollback fails -> write failure marker and return error.
  3. If no pending marker -> nil.
  4. Validate staged manifest/checksums/files, remove SQLite sidecars in stage, validate every staged DB file compatibility with this binary (`storage.CheckCompatible` per tier: `App_Core.db` system, `users/*/profile.db` profile, `users/*/chats/*.db` chat; unknown existing DB paths are rejected/handled per manifest rules). Newer schema (stored > binary max) is rejected before any swap; marker left/cleared? Reject stage: clear pending marker/staging (or leave for operator? contract: clear staging and pending, return error, live data untouched).
  5. Journaled swap: create `.restore-old-<unixnano>`; write `restore.state.json` phase `moving_old`; move each live dataDir entry except skipped (`backups`, staging, old dirs, restore state/pending/failed markers, restore artifacts) into old dir, appending `MovedOld` and persisting state after each move; phase `moving_new`; move each staged entry except `manifest.json` into dataDir, appending `MovedNew` and persisting; phase `verifying`: verify moved entries exist and manifest checksums/compatibility hold; phase `done`; cleanup old dir/stage/pending/state. On any error -> rollback; rollback failure -> write `restore.failed.json` `{state, error, at}` and return error blocking startup. No half-restored quiet state.
- Validation before swap: manifest Format/Version exact; file sizes/hashes match; required paths and safety (no absolute/`..`/backslash/NUL, no symlink/special entries); DB compatibility via `storage.CheckCompatible`; manifest cross-DB consistency not required in this phase (future hardening).
- Restore does not modify `<dataDir>/backups` (skipped), so restoring never destroys the backup archives.

## 3. Routes (`httpapi/backup_routes.go`)

Admin access; DTOs in `httpapi/backup_dto.go`; triggers status `restart_required` update via `syscontrol`.

| Method / path | Request | Response |
|---|---|---|
| `GET /admin/backups` | `NoRequest` | `{backups:[Backup]}` |
| `POST /admin/backups` | `Empty` | `{backup:Backup}` |
| `GET /admin/backups/pending` | `NoRequest` | `{pending:bool, restore?:PendingRestore}` |
| `GET /admin/backups/{name}` | `NoRequest` | `{backup:Backup, manifest:Manifest}` |
| `DELETE /admin/backups/{name}` | `Empty` | `Empty` |
| `POST /admin/backups/{name}/restore` | `Empty` | `{pending:PendingRestore, restart_required:true}` |

- Admin restore route stages only; live swap happens on next startup/restart. Status owner records restart-required reason `restore_pending` after staging (cleared on new process start).
- No raw download route in this phase (backup folder is operator-accessible; future route adds streaming download if needed).

## 4. Acceptance tests

- Create/List/Get/Delete: name validation/collision suffix, temp partial cleanup on failure, excludes backups/cache/restore artifacts, includes system/profile/secret.key/shared files, manifest entries sorted with sha256 correct, corrupt backup skipped in list / fails get/delete invalid name.
- Snapshot consistency: open system/profile DB with writes creates snapshot readable by `storage.Open`; closed space copy path; DB with WAL content snapshot includes committed rows.
- Stage/ApplyPending: checksum mismatch rejected before marker/swap; newer schema rejected before swap (live files untouched); pending applied at startup swaps app/users and keeps backups; interrupted swap (state phase moving_old/moving_new) rolls back on next start and returns error; rollback failure writes failed marker and subsequent start refuses; done-phase cleanup completes; skipped entries preserved; sidecars removed in stage; manifest/DB incompatible paths rejected.
- `CheckCompatible`/`SchemaVersion`: read-only no migration, missing schema table version 0, newer -> ErrSchemaTooNew, corrupt file error.
- Routes (integration): admin-only access, strict decode, list/create/get/pending/delete/stage shapes, status restart_required set after stage, error mapping.
