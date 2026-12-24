# W6 ops systems: UI-state datastore, backup/restore, companion, admin

**Superseded in part:** the heuristic provider described below is removed; [companion.md](../../server/docs/companion.md) is current.
**Status:** complete. Design pages own behavior; this plan owns W6 workstreams, shared-seam ownership, and phase boundaries.

**Design pages:** [ui-datastore.md](../../server/docs/ui-datastore.md), [companion.md](../../server/docs/companion.md), [security.md](../../server/docs/security.md), [configuration.md](../../server/docs/configuration.md), [storage.md](../../server/docs/storage.md), [http-api.md](../../server/docs/http-api.md). W1 contracts: [server-foundation.md](server-foundation.md). Roadmap: [implementation-roadmap.md](implementation-roadmap.md).

## 1. Scope

- **Generic UI-state datastore:** one profile-tier `ui_state` table keyed `(ui, namespace, key, scope)`, revisions/CAS, RFC 7396 patches with object guard, caps, scope cleanup, durable ordered change feed and SSE endpoint; profile reset hook.
- **Backup and restore:** backup manager (snapshot, manifest/checksums, list/get/delete, staged restore, apply-pending at startup, validation, journaled swap/rollback, failure marker), admin routes, storage snapshot/compat helpers.
- **Companion supervision and compression service:** async supervisor (process resolution/launch/probe/restart/backoff/job object/shutdown token, external sidecar detection), single status/health model, LLMLingua HTTP provider, pure-Go heuristic, provider selection, compression worker loop over the W3 `compress` scan port.
- **Admin/control and security seams (D-117/D-168):** single runtime status/control owner (`syscontrol`), admin status/restart/re-listen/kick-all/companion controls, clean soft-restart loop in `cmd/chronicles` applying pending restore; auth session/device listing/revocation, signing key rotation, audit events.
- **Defaults/config:** W6 owns the `companion` section of `server/defaults/configs/app.jsonc`; compression policy keys remain W3-owned (`compression` app section / profile section).

### Non-goals

- No chat schema/turns/queue/jobs/streams (W4/W5); no lease table or `compressed_text` writer implementation beyond the worker port (W3 `compress` + W4 rows land the adapter).
- No provider protocols or entity CRUD (W2), no prompting (W3), no UI implementation (UI tracks).
- No legacy multi-UI control plane/relabel, no per-UI tables, no ad hoc backup SQLite handle, no duplicate health caches.

## 2. Package map (`server/internal/`)

| Package | Owns | Depends on |
|---|---|---|
| `uistate` | Address grammar, batch read, single get/put/patch/delete/namespace delete, caps, RFC 7396 patch with object guard, change feed sequence/retention/SSE subscription, scope cleanup, reset hook | storage, apperr |
| `backup` | Backup directory under `<data>/backups`, snapshot orchestration over system DB + profile snapshotter/chat files, manifest/checksums, staged restore/pending marker, `ApplyPending` journaled swap/rollback/failure marker, compatibility validation | storage, apperr (profile snapshotter injected by integration) |
| `companion` | Interpreter/script resolution, process launch/supervision/backoff, Windows job object, shutdown token, health probe, `/compress` client, one cached status/health model, start/stop/restart controls, optional setup helper | stdlib + apperr (no space/config imports) |
| `compressor` | Compression `Config`/policy structs, `Provider` interface, `Heuristic`, `LLMLingua` client, provider selection (companion status -> heuristic fallback), worker loop/enqueue over injected `ScanFunc`; no chat storage access | companion status interface, apperr |
| `syscontrol` | Runtime status snapshot (version, running listen, restart-required reasons, companion/compression/pending-restore status providers), restart/relisten request channels; no parallel config state | apperr, clock |
| `auth` extensions (D-117) | Session list/revoke/revoke-others, admin revoke-all, signing-key rotation, audit table writes/listing | existing auth tables + system migration v2 |
| `httpapi/{uistate_routes,backup_routes,admin_ops_routes,account_session_routes}.go` (+ DTO files) | W6 route registration, SSE feed handler, admin/status/control/session/audit routes | httpapi edge, space, deps |

## 3. Shared seams (one writer each)

| Seam | Owner | Rule |
|---|---|---|
| `storage/schema.go` profile migration v2 `ui_state`/`ui_state_event`/`ui_state_feed` tables + system migration v2 `auth_audit`; `storage` snapshot/compat helpers | W2/W6 seam phase | DDL frozen in [w6-ops-systems-datastore.md](w6-ops-systems-datastore.md) / [w6-ops-systems-companion-admin.md](w6-ops-systems-companion-admin.md); W6 packages never edit `storage` afterward |
| `server/defaults/configs/app.jsonc` `companion` section (application) | W6 | W3 owns `compression`; W6 does not add or copy compression server policy keys |
| `httpapi` W1 files (`server.go`, `registry.go`, `routes.go`, `dto.go`) | Seam/integration phase | adds route-module registration + stream route support; W6 adds only its own route/DTO files and exports `RegisterUIStateRoutes`, `RegisterBackupRoutes`, `RegisterAdminOpsRoutes`, `RegisterAccountSessionRoutes` |
| `seed` reset hooks | Seam phase | `RegisterResetHook` additive API; W6 uistate registers its reset hook at space stack construction |
| `space.Space`/manager, `cmd/chronicles`, `cmd/docsgen`, HTTP harness | Integration phase | wires `Space.UIState`, backup manager, companion/compressor/syscontrol managers, route modules, soft restart loop, startup `ApplyPending` |
| `defaults` reset hook (`seed.ResetProfile`) | Integration | seed runs all hooks in its reset tx; `ResetOptions{KeepConnections,KeepSecrets}` passed through |

## 4. Phases and delegation

| Phase | Work | Files (disjoint) |
|---|---|---|
| **S Seams** | Storage migrations + snapshot/compat helpers; httpapi route modules + stream routes; seed reset hooks; app catalog `companion` section | `server/internal/storage/**`, `server/internal/httpapi/{registry.go,server.go,routes.go}`, `server/internal/seed/seed.go`, `server/defaults/configs/app.jsonc` |
| **U UI-state** | `uistate` manager + feed + tests; routes/DTO/SSE handler | `server/internal/uistate/**`, `server/internal/httpapi/uistate_*.go` |
| **B Backup** | `backup` manager + journaled restore + ApplyPending + tests; admin backup routes/DTO | `server/internal/backup/**`, `server/internal/httpapi/backup_*.go` |
| **C Companion/compression** | `companion` supervisor/client/status + setup helper; `compressor` heuristic/LLMLingua/provider selection/worker; tests | `server/internal/companion/**`, `server/internal/compressor/**` |
| **A Admin/auth** | `syscontrol` manager; auth D-117 session/revoke/key rotation/audit; admin ops + account session routes/DTO/tests | `server/internal/syscontrol/**`, `server/internal/auth/**` (additive files), `server/internal/httpapi/{admin_ops_*,account_session_*}.go` |
| **I Integration** | Space stack/reset hooks, httpapi Deps/modules, cmd/chronicles soft restart + ApplyPending + companion/compressor/syscontrol wiring, docsgen, harness tests, docsgen regenerate | `server/internal/space/**`, `server/internal/httpapi/harness_test.go` + route tests, `server/cmd/chronicles/**`, `server/cmd/docsgen/**`, `docs/generated/**` |

Detailed contracts: [w6-ops-systems-datastore.md](w6-ops-systems-datastore.md), [w6-ops-systems-backup.md](w6-ops-systems-backup.md), [w6-ops-systems-companion-admin.md](w6-ops-systems-companion-admin.md).

## 5. Verification

- Static: `go build ./...`, `go vet ./...` from `server/` (Windows prepend `C:\Program Files\Go\bin`).
- Scoped tests: `go test ./internal/{uistate,backup,companion,compressor,syscontrol,auth,storage,space} -v`; `go test ./internal/httpapi -run 'UIState|Backup|Admin|Session' -v`.
- Catalog: `go test ./internal/defaults ./internal/seed ./internal/config`.
- Docs gate: `go run ./cmd/docsgen -root .. -check`.
- Fixtures: temp dirs, injected clocks/TTLs, `httptest` for companion probes/compress; no real process launches except explicitly injected fake command paths or a short opt-in test.

## 6. Landed state

- Packages implemented under `server/internal/`: `uistate` (rows/CAS/patches/caps/feed, reset hook), `backup` (snapshot/manifest/staged restore/journaled `ApplyPending`/rollback/failure marker), `companion` (async supervisor, python/probe resolution, job object, shutdown token, health/status owner, setup helper), `compressor` (heuristic, LLMLingua client, policy/provider selection, worker runner over injected scan), `syscontrol` (status aggregation + restart/relisten signals), and additive `auth` D-117 (session list/revoke/revoke-others/revoke-all, signing-key rotation, audit events/listing). Shared notify bus extracted to `internal/notify` with `space.NotifyBus` aliases preserving the single-bus contract.
- Storage: profile migration 2 UI-state tables and system migration 2 `auth_audit`; `storage` snapshot/compat helpers (`SnapshotTo`, `SchemaVersion`, `CheckCompatible`). `server/defaults/configs/app.jsonc` app version 3 adds the `companion` section (W3 `compression` section preserved).
- Integration: `Space.UIState` created per profile with reset hook; `httpapi.Deps` carries `Backup`/`SysControl`/`Companion`; route modules `RegisterUIStateRoutes`, `RegisterBackupRoutes`, `RegisterAdminOpsRoutes`, `RegisterAccountSessionRoutes`; `/admin/system-config` listen changes mark restart-required on the status owner; profile reset publishes feed reset. `cmd/chronicles` applies pending restore before opening DBs, runs the soft-restart loop (rebuilds stack from current system config, clean handle/WAL close), starts/stops companion asynchronously, exposes `-companion-setup*` flags, and wires backup/syscontrol/modelinfo.
- Cross-track seam open: W6 `compressor.Runner` awaits the W4 chat-row adapter/composition wiring (W3 `compress` scan/lease/CAS is landed); chat DB snapshot hook (`backup.Options.ChatSnapshot`) awaits W4 open chat handles; W2/W6 completion is backed by full `go build ./...`, `go vet ./...`, `go test ./...`, and docsgen `-check`.
