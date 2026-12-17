# Server foundation (W0 server scaffold + W1 core plumbing)

**Status:** complete. Builds the server foundation from the design pages: storage tiers, configuration + defaults + seeding, auth/sessions/spaces/secrets seams, HTTP edge/errors, generic static theme host, minimal server entry, docsgen contract, root verify/docs scripts. Implemented and verified; remaining work lives in the per-track plans and [implementation-roadmap.md](implementation-roadmap.md).

**Scope:** server only, end to end bootable. `ui/default/` W0 scaffold (Vite build, SharedWorker, check scripts) is a separate parallel session; root scripts and CI updated here to verify server now and pick up any UI project verify script when present.

**Non-goals (seams only, no fake owners):** providers/models/secrets encryption (W2), prompting/scroll (W3), chat/party/extensions (W4), jobs/streaming/images/guided (W5), UI-state manager, backup/restore, companion (W6), session list/kick-all/audit (D-117), admin restart/companion controls (D-168). No legacy code or shapes copied; the legacy reference was an authoring-time oracle only and is removed.

## Conventions

- **Timestamps:** `INTEGER` unix milliseconds UTC (`created_at`, `updated_at`). **Revisions:** `INTEGER` starting at 1, incremented on every update. Every durable domain table carries both plus a compare token in real columns; internal tables (`schema_migration`, `seed_provenance`, `seed_marker`, `signing_key`) carry their own timestamps as listed below.
- **CAS:** owners update with `WHERE ... AND revision = ?` and `revision = revision + 1, updated_at = ?`; `RowsAffected == 0` -> load current row and return `apperr.Conflict` with `current`.
- **SQLite:** `modernc.org/sqlite` only (CGo-free); `storage` is the only package importing `database/sql` (or `modernc.org/sqlite`). One connection per open DB (`SetMaxOpenConns(1)`), pragmas in the DSN (`journal_mode(WAL)`, `foreign_keys(1)`, `busy_timeout(5000)`, `synchronous(NORMAL)`). `Write` = `BEGIN IMMEDIATE`; `Read` = read tx with `PRAGMA query_only=ON` restored before returning.
- **Migrations:** each tier owns `schema_migration(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)`. Fresh DB applies baseline = version 1 (idempotent check); later changes are appended `migrations` entries. Opening a DB whose stored version exceeds the binary's max fails with `storage.ErrSchemaTooNew`. Each migration runs in its own immediate transaction.
- **Module:** `chronicles-decree/server`. Do not run `go mod tidy` in this phase (it would strip future pins `tiktoken-go`/`klauspost/compress`); `go build`/`go vet`/`go test` work with the existing `go.mod`.
- **Boundaries:** nothing imports `httpapi`; managers do not import `httpapi`; `httpapi` is the only body decoder and error mapper; `storage` is the only SQL writer; one manager writes each table.

## Package map

| Package (`server/internal/...`) | Owns | Depends on |
|---|---|---|
| `apperr` | typed error code/message/details/cause; no net/http | - |
| `storage` | open/close/checkpoint, DSN pragmas, Tx/Read/Write, CAS-ready primitives, schema + migrations, `ErrBusy`/`ErrNoRows`/`ErrConstraint`/`ErrSchemaTooNew` | apperr (only for constraint mapping? no: keep storage independent, apperr imported by owners) |
| `defaults` | JSONC parsing, strict catalog schema validation, shipped config catalogs + generic defines loader | - |
| `config` | sparse merge/clear, profile-config manager (single writer `profile_config`), system-config manager (`system_config`), application + effective-profile resolver | storage, defaults, apperr |
| `seed` | seed units, catalog hash, `ApplyMissing`, skip marker, reimport, reset, provenance | storage, config, defaults, apperr |
| `auth` | accounts, PBKDF2 passwords, signed tokens, session families/rotation/grace, device binding, invitations, throttle, step-up, admin account rules | storage, apperr |
| `space` | per-account space lifecycle (open/pin/idle close/delete), profile bootstrap (migrate + ApplyMissing), per-space manager stack, notify bus | storage, config, seed, defaults, apperr |
| `statichost` | generic theme-folder static handler | - |
| `httpapi` | router/registration metadata, middleware, strict decode, error envelope, auth/space guard, W1 routes, static integration | apperr, auth, space, config, seed, defaults, statichost |
| `cmd/chronicles` | flags/env/config precedence, wiring, lifecycle, graceful shutdown, version | all |
| `cmd/docsgen` | `docs/generated/*` from route registration, real fresh DB schemas, defaults catalog, packages, tests | storage, defaults, httpapi, cmd wiring metadata |

## Interfaces (frozen for parallel work)

### apperr

```go
type Code string // validation, not_configured, generate_required, unauthorized, forbidden,
// step_up_required, not_found, job_lost, conflict, busy, idempotency_conflict,
// ui_state_conflict, ui_state_too_large, queue_full, throttled, upstream, internal
type Error struct {
    Code    Code
    Message string
    Details map[string]any // flattened into the JSON envelope by httpapi (e.g. "current")
    Cause   error
}
func (e *Error) Error() string; func (e *Error) Unwrap() error
// Constructors: New(code, msg, details), Validation(msg, detail), NotFound(msg), Conflict(msg, current any),
// Unauthorized(msg), Forbidden(msg), StepUpRequired(msg), Throttled(msg, retryAfterSeconds int),
// Busy(msg), NotConfigured(msg), Internal(cause error)
// Helpers: From(err) (*Error, bool) (errors.As wrapper), Is(err, code) bool
```

### storage

```go
type Tier string // "system" | "profile" | "chat"
const (System Tier = "system"; Profile Tier = "profile"; Chat Tier = "chat")
var ErrNoRows error; var ErrBusy error; var ErrConstraint error; var ErrSchemaTooNew error

// Open opens/creates the DB at path, applies pragmas, migrates to the binary's max version.
// Path parent dirs are created. Returns ErrSchemaTooNew if stored version > max.
func Open(ctx context.Context, path string, tier Tier) (*DB, error)
func (db *DB) Path() string
func (db *DB) Tier() Tier
func (db *DB) Close() error      // wal_checkpoint(TRUNCATE) then close
func (db *DB) Checkpoint(ctx context.Context) error
func (db *DB) Write(ctx context.Context, fn func(tx Tx) error) error // BEGIN IMMEDIATE, commit/rollback
func (db *DB) Read(ctx context.Context, fn func(tx Tx) error) error  // query_only tx

type Tx interface {
    Exec(ctx context.Context, query string, args ...any) (Result, error)
    Query(ctx context.Context, query string, args ...any) (Rows, error)
    QueryRow(ctx context.Context, query string, args ...any) Row
}
type Result interface{ RowsAffected() (int64, error) }
type Row interface{ Scan(dest ...any) error } // Scan returns ErrNoRows when empty
type Rows interface{ Next() bool; Scan(dest ...any) error; Err() error; Close() error }

// Exported for docsgen: schema DDL of a tier as descriptive SQL (fresh baseline + migrations).
func SchemaSQL(tier Tier) []string // ordered migration statements per version, index = version-1
```

### defaults

Shipped layout: `server/defaults/configs/{app,profile,scroll}.jsonc` (all config catalogs; `scope` field `application|profile`), `server/defaults/defines/**` (optional at W1; `.jsonc` parsed/validated JSONC, other files raw; prompt/guided definitions arrive with W3/W5).

Catalog file shape: `{ "id": "profile", "version": "1", "scope": "profile", "schema": <schema>, "values": <object> }`.
Schema dialect (strict, unknown keywords/properties fail naming file + dotted key): `{ "type":"object|array|string|number|integer|boolean|null", "properties": {...}, "additionalProperties": false, "items": <schema>, "enum": [...], "minimum": n, "maximum": n }`. Values must validate strictly (`additionalProperties:false`, required = every listed property must be present in `values` unless schema entry has `"optional": true`).

```go
type Catalog struct { ID, Version, Scope string; Source string; Schema Schema; Values map[string]any }
type Manager struct { ... }
func Load(dir string) (*Manager, error) // dir must exist; requires configs/app.jsonc, profile.jsonc, scroll.jsonc
func (m *Manager) Dirs() (defaultsDir string)
func (m *Manager) Catalogs() []Catalog           // deterministic order: app, profile, scroll
func (m *Manager) Catalog(id string) (Catalog, bool)
func (m *Manager) Defines() []Define             // sorted by Path; empty when defines/ absent
func (m *Manager) ProfileUnits() []Unit          // profile-catalog top-level sections + scroll catalog root: {ID, Version, Values map, Schema}
type Unit struct { ID, Version string; Values map[string]any; Schema Schema }
type Define struct { Path string; Format string /* "jsonc" | "text" */; JSON map[string]any; Text string }
// Schema helpers for config validation:
func (s Schema) ValidateValue(v any) error                 // strict validation, dotted path in error
func (s Schema) ValidatePatch(patch map[string]any, clear []string) error // keys + clear paths must exist in schema; values must match leaf types (null = delete allowed)
```

Seed units: profile catalog top-level sections (`generation`, `party`, `image`, `history`, `compression`) each a unit with provenance paths dotted in `user.config` (e.g. `generation.temperature`); scroll catalog values `{"scroll": {...}}` is unit `scroll` with paths under `scroll.*`. Catalog hash = sha256 hex over sorted `unitID+"@"+unitVersion` (one line each). Leaf hash = sha256 hex over normalized JSON of the shipped leaf value (trim trailing spaces / normalize CRLF for strings).

### config

```go
func Merge(base, patch map[string]any) map[string]any // objects recurse; arrays/scalars replace; nil deletes; returns new maps (no aliasing base)
func ApplyClear(base map[string]any, clear []string) map[string]any
func ExpandPatch(patch map[string]any) (map[string]any, error) // dotted keys -> nested objects; nil stays nil; conflicting prefix+leaf -> validation error
func GetPath(m map[string]any, dotted string) (any, bool)
func SetPath(m map[string]any, dotted string, v any) (map[string]any, error)
func DeletePath(m map[string]any, dotted string) (map[string]any, bool)

// ProfileConfig: single writer of profile.profile_config (id=1 row; data_json; revision; timestamps).
type ProfileConfig struct { ... }
func NewProfileConfig(db *storage.DB, clock func() time.Time, schema defaults.Schema) *ProfileConfig
type ConfigSnapshot struct { Values map[string]any; Revision int64; UpdatedAt int64 }
func (p *ProfileConfig) LoadTx(ctx context.Context, tx storage.Tx) (ConfigSnapshot, error) // absent row = empty values rev 0
func (p *ProfileConfig) SaveTx(ctx context.Context, tx storage.Tx, expectedRevision int64, values map[string]any) (ConfigSnapshot, error) // CAS; expectedRevision 0 = create; mismatch -> apperr.Conflict(current snapshot)
func (p *ProfileConfig) Get(ctx context.Context) (ConfigSnapshot, error)
func (p *ProfileConfig) Patch(ctx context.Context, expectedRevision int64, patch map[string]any, clear []string) (ConfigSnapshot, error) // validate against schema, expand, apply, clear wins, SaveTx in one Write

// SystemConfig: single writer of system_config (system DB); keys are validated against app catalog schema.
type SystemConfig struct { ... }
func NewSystemConfig(db *storage.DB, clock func() time.Time, schema defaults.Schema) *SystemConfig
func (s *SystemConfig) GetAll(ctx context.Context) (map[string]any, error)        // nested tree from dotted key rows
func (s *SystemConfig) Revision(ctx context.Context) (int64, error)              // max revision across rows (0 if empty)
func (s *SystemConfig) Patch(ctx context.Context, expectedRevision int64, patch map[string]any, clear []string) (ConfigSnapshot, error) // per-key rows, revision = previous+1, CAS check against expectedRevision (max revision) in same tx
// (system_config rows: key TEXT PK, value_json TEXT, created_at, updated_at, revision)

// Resolver: application = app catalog values <- system config <- overrides (flags/env); profile effective = profile+scroll catalog values <- user.config.
type Resolver struct { ... }
func NewResolver(d *defaults.Manager, sys *SystemConfig, overrides map[string]any) *Resolver
func (r *Resolver) Application(ctx context.Context) (map[string]any, error)
func (r *Resolver) ProfileDefaults() map[string]any // merged values of profile + scroll catalogs
func (r *Resolver) ProfileEffective(ctx context.Context, p *ProfileConfig) (map[string]any, error)
```

Foundation app/config keys (values shipped in `server/defaults/configs/app.jsonc`; system_config may override; flags/env win): `server.listen` (string), `http.max_body_bytes` (integer, 64 MiB), `auth.mode` (`single|multi`), `auth.access_ttl_seconds`, `auth.refresh_ttl_seconds`, `auth.refresh_grace_seconds`, `auth.invite_ttl_seconds`, `auth.password_min_length`, `auth.throttle.max_attempts`, `auth.throttle.window_seconds`, `auth.throttle.lockout_seconds`. Profile/scroll catalog keys are the shipped seed units (minimal real values consistent with design pages; later aspects extend + bump catalog versions).

### seed

```go
type Provenance struct { Unit, Path, Status, SourceVersion, LeafHash string; UpdatedAt int64 } // status: seeded|edited|missing
type Manager struct { ... }
func New(db *storage.DB, p *config.ProfileConfig, d *defaults.Manager, clock func() time.Time) *Manager
func (m *Manager) CatalogHash() string
func (m *Manager) ApplyMissing(ctx context.Context) (applied []string, err error) // one tx per unit; writes only absent leaves; updates provenance (seeded, version, leaf hash); idempotent; never overwrites edited
func (m *Manager) Skip(ctx context.Context, catalogHash string) error // validate == current; writes seed_marker
func (m *Manager) Skipped(ctx context.Context, catalogHash string) (bool, error)
func (m *Manager) Reimport(ctx context.Context, units []string, leaves []string) (applied []string, err error) // validate all ids first (unknown -> apperr.Validation, nothing changed); reset selected leaves to shipped; subtree reset deletes profile-only keys; provenance seeded
func (m *Manager) Provenance(ctx context.Context) ([]Provenance, error) // computed against current profile config
func (m *Manager) ResetProfile(ctx context.Context, keepConnections, keepSecrets bool) error // clears profile_config + provenance + (future) ui_state/connections/secrets unless kept; re-applies missing seeds; per-step tx
```

### auth

```go
type Policy struct { AccessTTL, RefreshTTL, Grace, InviteTTL time.Duration; PasswordMinLength, PBKDF2Iterations int; Throttle ThrottlePolicy }
type ClientInfo struct { IP, UserAgent string; Loopback, Secure bool }
type Account struct { ID, Username string; IsAdmin, Active, HasPassword bool; CreatedAt, UpdatedAt, Revision int64 }
type Session struct { Account Account; AccessToken, RefreshToken, DeviceID string; AccessExpiresAt, RefreshExpiresAt time.Time }
type AuthContext struct { Account Account; FamilyID string }
type Invitation struct { ID, AccountID, Token string; ExpiresAt int64 } // Token raw, returned once
type Manager struct { ... }
func Open(db *storage.DB, policy Policy, clock func() time.Time) (*Manager, error) // ensures an active signing key exists
func (m *Manager) HasAccounts(ctx context.Context) (bool, error)
func (m *Manager) Setup(ctx context.Context, username, password string, ci ClientInfo) (Session, error) // only when no accounts exist; creates admin, single mode flows; edge enforces loopback
func (m *Manager) Login(ctx context.Context, username, password string, ci ClientInfo) (Session, error) // throttled by account+ip
func (m *Manager) Refresh(ctx context.Context, refreshToken, deviceID string, ci ClientInfo) (Session, error)
func (m *Manager) Logout(ctx context.Context, refreshToken string) error
func (m *Manager) Authenticate(ctx context.Context, accessToken, deviceID string, ci ClientInfo) (AuthContext, error)
func (m *Manager) StepUp(ctx context.Context, ac AuthContext, password string, ci ClientInfo) error // throttled; sets step-up + rebinds signals
func (m *Manager) ChangePassword(ctx context.Context, ac AuthContext, current, next string) error // one tx: change + revoke all families of account
func (m *Manager) ListAccounts(ctx context.Context) ([]Account, error)
func (m *Manager) CreateAccount(ctx context.Context, username string, isAdmin bool) (Account, error) // passwordless until invite accepted
func (m *Manager) UpdateAccount(ctx context.Context, actor AuthContext, id string, expectedRevision int64, patch AccountPatch) (Account, error) // nullable Username/IsAdmin/Active/Password; password reset revokes all families; last active admin guard
func (m *Manager) DeleteAccount(ctx context.Context, actor AuthContext, id string, expectedRevision int64) error // last active admin guard
func (m *Manager) CreateInvitation(ctx context.Context, accountID string) (Invitation, error) // only passwordless accounts; replaces prior pending; 72h (policy) TTL; raw token once, store SHA-256 hash
func (m *Manager) AcceptInvitation(ctx context.Context, token, password string, ci ClientInfo) (Session, error) // throttled keyed token-account+ip; atomic password set + consume + session
func (m *Manager) CanSwitchToMulti(ctx context.Context) error // every active/login account has a password
// Errors: unauthorized, forbidden, step_up_required, throttled(retry_after), validation, conflict(current).
```

Token/cookie contract: tokens are deterministic HMAC-SHA256 signed envelopes `v1.<base64url(json)>.<base64url(mac)>`; JSON `{t:"a"|"r", kid, sub, fam, dev, gen, iat, exp}`; refresh token hash stored in `session_family.refresh_hash`; winning refresh token during grace is re-derived from stored family fields (never stored plaintext). Rotation: matching current hash -> new generation + hash + sliding expiry in one tx; old generation `gen == current-1` within grace with matching family/user/device -> return current winning credentials; otherwise (after grace, older generation, hash mismatch, device mismatch/absent on bound family) -> revoke family and 401/403. Access checks: signature/expiry, account active, family not revoked, device cookie must match when device-bound (missing = mismatch); signal (UA/IP-prefix) drift without current step-up -> `403 step_up_required`; `StepUp` rebinds signals. Cookies set by edge: `cd_access`, `cd_refresh`, `cd_device`; HttpOnly, SameSite=Lax, Path=/, Secure when `ci.Secure`. PBKDF2-SHA256 via Go stdlib `crypto/pbkdf2` (salt 16 bytes, 32-byte key, encoded `pbkdf2-sha256$<iter>$<salt_b64>$<hash_b64>`). Throttle: in-memory unified limiter keyed `"<action>|<account>|<ip>"` (injectable clock), 429 with retry-after.

### space

```go
type Space struct { AccountID string; DB *storage.DB; Profile *config.ProfileConfig; Seeds *seed.Manager; Notify *notify.Bus }
func (s *Space) Close() error
type Manager struct { ... }
func NewManager(dataDir string, defaults *defaults.Manager, clock func() time.Time, opts Options) *Manager // opts: IdleTTL, storage open options
func (m *Manager) BeginUse(ctx context.Context, accountID string) (*Space, func(), error) // pins; opens lazily: users/<id>/profile.db, migrate, construct stack, ApplyMissing; sweep idle (not busy) spaces
func (m *Manager) Delete(ctx context.Context, accountID string) error // refuses busy (apperr.Busy/Conflict), closes handle, removes users/<id> directory
func (m *Manager) Close(ctx context.Context) error // closes all spaces
// notify.Bus (inside package space or internal/notify): in-process pub/sub per space, Subscribe(topic) (<-chan Event, func()), Publish(topic, payload) after commit.
```

System DB handle + system config live in `cmd/chronicles` wiring (owned by app). Space directory layout: `<data>/App_Core.db`, `<data>/users/<id>/profile.db`, `<data>/users/<id>/chats/Chat_<chatID>.db` (chat handles owned later by chat manager). `profile.SecretKeyPath(dataDir, accountID)` = `<data>/users/<id>/secret.key` reserved for W2; not created in W1.

### statichost

```go
type Config struct { Root string; Default string; Fallback bool }
type Host struct { ... }
func New(cfg Config) *Host
func (h *Host) ServeHTTP(w http.ResponseWriter, r *http.Request) // GET/HEAD only (else 405); generic theme routing per server/docs/static-host.md
```

Rules implemented: `/` and unmatched normal paths -> default theme; `/<theme>/...` -> that theme when first segment is an existing directory under Root; directory paths -> `index.html`; traversal (`.`, `..`, backslash, NUL, encoded) rejected 400/404; no listings; fallback only for extensionless `Accept: text/html` navigation -> selected theme's root `index.html`; missing asset 404; missing Root/Default -> non-200 (503) text naming the path; cache: `index.html`/unhashed `no-cache`, files under `assets/` whose basename contains `-` or `.` preceded by >=8 hex-ish chars (e.g. `index-AbCd1234.js`, `AbCd1234.js`) -> `public, max-age=31536000, immutable`, else `no-cache`; MIME from extension; HEAD mirrors GET.

### httpapi

- `Registry`: literal path patterns (`/admin/accounts/{id}`), method, access (`public|session|admin`), request/response types, summary. Generic `Register[Req, Res]` stores `reflect.Type` for docsgen. `RegisterRoutes(reg *Registry, deps Deps)` registers all W1 routes (callable with zero Deps by docsgen to collect metadata).
- `Server` builds `http.Handler`: wrap (recover -> JSON 500 if unwritten; `X-Request-ID`; `X-Content-Type-Options: nosniff`; `Referrer-Policy: no-referrer`; `X-Frame-Options: DENY`; access log; client info) -> origin check (unsafe methods with `Origin`/`Referer` present must be same-origin else 403 forbidden) -> router (API route -> 405 JSON + `Allow` for known path/wrong method; unknown path under an API first segment -> JSON 404) -> static host fallback. Cookie rotation transparent at edge. `Session`/`Admin` routes: authenticate -> step-up gate -> for `Session` routes pin space via `SpaceManager.BeginUse` and release after handler.
- Decode: strict JSON only in `httpapi`: `Content-Type` must be `application/json` when present (else 415), size cap from `http.max_body_bytes` (413), `DisallowUnknownFields`, reject trailing data, empty body optional variant for bodyless posts. Errors: `{"error": string, "code": string, ...details}` via one mapper.
- Handler signature: `func(c *Call, req Req) (Res, error)`; `Call` carries `Context`, `Auth` (`AuthContext` + admin), `Space`, `Client`, `RequestID`, `Params map[string]string`, `ResponseWriter`/`Request` for cookie setting where a handler returns session cookies (or `Set-Cookie` through helper on Call).

W1 routes (request/response structs with JSON tags; docsgen emits shapes):

| Method | Path | Access | Request | Response |
|---|---|---|---|---|
| GET | `/healthz` | public | - | `{status}` |
| GET | `/capabilities` | public | - | `{api_version, build_version, features:{streaming, ui_state, ...}}` |
| GET | `/auth/status` | public | - | `{mode, has_accounts, setup_allowed, authenticated, account?}` |
| POST | `/auth/setup` | public | `{username, password}` | `SessionResponse{account, access_expires_at, refresh_expires_at}` (loopback only, no accounts) |
| POST | `/auth/login` | public | `{username, password}` | `SessionResponse` |
| POST | `/auth/refresh` | public | `{}` (cookie) | `SessionResponse` |
| POST | `/auth/logout` | public | `{}` (cookie) | `{}` (clears cookies) |
| POST | `/invitations/accept` | public | `{token, password}` | `SessionResponse` |
| GET | `/account` | session | - | `{account}` |
| POST | `/auth/step-up` | session | `{password}` | `{step_up:true}` |
| POST | `/account/password` | session | `{current_password, new_password}` | `{}` (clears cookies; all families revoked) |
| GET | `/admin/accounts` | admin | - | `{accounts}` |
| POST | `/admin/accounts` | admin | `{username, is_admin}` | `{account}` |
| PATCH | `/admin/accounts/{id}` | admin | `{expected_revision, username?, is_admin?, active?, password?}` | `{account}` |
| DELETE | `/admin/accounts/{id}` | admin | `{expected_revision}` | `{}` (deletes space files then account) |
| POST | `/admin/accounts/{id}/invitations` | admin | `{}` | `{token, expires_at}` |
| GET | `/admin/system-config` | admin | - | `{values, revision}` |
| PATCH | `/admin/system-config` | admin | `{expected_revision, patch?, clear?}` | `{values, revision, restart_required}` (listen change sets restart_required; auth mode switch validates multi readiness and applies immediately) |
| GET | `/profile/effective` | session | - | `{values}` |
| GET | `/defaults` | session | - | `{configs:[{id,version,scope,source,schema,values}], defines:[{path,format}], catalog_hash, skipped, provenance:[...]}` |
| GET | `/profile/config` | session | - | `{values, revision}` |
| PATCH | `/profile/config` | session | `{expected_revision, patch?, clear?}` | `{values, revision}` |
| POST | `/profile/seeds/apply` | session | `{}` | `{applied, catalog_hash}` |
| POST | `/profile/seeds/skip` | session | `{}` | `{skipped, catalog_hash}` |
| POST | `/profile/seeds/reimport` | session | `{units?, leaves?}` | `{applied, values, revision, catalog_hash}` |
| POST | `/profile/reset` | session | `{keep_connections?, keep_secrets?}` | `{values, revision, catalog_hash}` |

Account admin auth mode: `auth.mode` system config key; setup creates first admin in `single`; switching to `multi` requires `CanSwitchToMulti`; login/setup still work in single mode.

### cmd/chronicles

- Flags override env override system config override shipped app defaults: `-data`/`CHRONICLES_DATA` (default `./data`? use `<exe dir>/data` fallback to cwd), `-listen`/`CHRONICLES_LISTEN`, `-defaults`/`CHRONICLES_DEFAULTS` (default: `<exe dir>/defaults`, else `./defaults`), `-themes`/`CHRONICLES_THEMES` (default: `<exe dir>/themes`), `-default-theme`/`CHRONICLES_DEFAULT_THEME` (default `default`), `-static-fallback`/`CHRONICLES_STATIC_FALLBACK` (default true), `-version`. Build version var set via `-ldflags "-X main.version=..."`.
- Startup: load defaults (fail loud) -> ensure data dir -> open `App_Core.db` -> auth.Open + system config + resolver + space manager + statichost + httpapi server -> listen -> graceful shutdown on SIGINT/SIGTERM closing spaces + system DB (WAL checkpoint). Listen change via admin returns restart_required (no hot re-listen).

## Phases and delegation

| Phase | Work | Files (disjoint) |
|---|---|---|
| A1 | apperr + storage (+ tests) | `server/internal/apperr/**`, `server/internal/storage/**` |
| A2 | defaults loader + shipped configs (+ tests) | `server/internal/defaults/**`, `server/defaults/configs/**` |
| A3 | statichost (+ tests) | `server/internal/statichost/**` |
| A4 | root/verify/docs scripts + server/scripts + CI | `scripts/**`, `server/scripts/**`, `.github/workflows/ci.yml` |
| B1 | config + seed (+ tests) | `server/internal/config/**`, `server/internal/seed/**` |
| B2 | auth (+ tests) | `server/internal/auth/**` |
| C1 | space + notify (+ tests) | `server/internal/space/**` |
| C2 | httpapi (+ tests) + cmd/chronicles wiring | `server/internal/httpapi/**`, `server/cmd/chronicles/**` |
| D1 | docsgen + generate docs/generated | `server/cmd/docsgen/**`, `docs/generated/**` |
| D2 | integration tests + server smoke + fixes | scoped to failing packages |

## Verification

- Per package: `go test ./internal/<pkg> -v` (Windows: prepend `C:\Program Files\Go\bin` to PATH).
- Whole server: `go build ./...`, `go vet ./...`, `go test ./...`, `go run ./cmd/docsgen -root .. -check`.
- Smoke: boot compiled server on loopback temp data, `GET /healthz`, `/capabilities`, setup, login, config/seed flow, static theme routing with temp themes dir.

## Landed state

- Packages under `server/internal/`: `apperr`, `storage` (SQLite tiers, migrations, Tx/Read/Write, baseline system/profile/chat schemas), `defaults` (JSONC, strict schema, shipped `server/defaults/configs/{app,profile,scroll}.jsonc`, `ProfileSchema`/`ProfileValues`), `config` (sparse merge/clear, `ProfileConfig`/`SystemConfig` CAS, `Resolver`), `seed` (units, catalog hash, `ApplyMissing`, skip, reimport, reset, provenance), `auth` (PBKDF2-SHA256, signed tokens, session families/rotation/grace, device binding, invitations, unified throttle, step-up, admin rules), `space` (lazy profile space open/bootstrap, pin/idle sweep/delete, notify bus), `statichost` (generic theme host), `httpapi` (registry with route shapes for docsgen, middleware, strict decode, error envelope, 26 W1 routes, auth/space guard). `cmd/chronicles` wires flags/env/system-config/defaults precedence, graceful shutdown, version stamping; `cmd/docsgen` generates `docs/generated/{routes,api-requests,database,defaults,packages,tests}.md` with `-check` and boundary checks.
- Auth seam: `ResolveSession(accessToken, deviceID, ci) (AuthContext, stepUpRequired, error)` lets `/auth/step-up` run under signal drift while other session routes return `step_up_required`; device mismatch on refresh revokes family, on live access forbids without revoke.
- Space opens run migrations + `ApplyMissing`; default idle sweep 30m in `cmd/chronicles`; `Space` owns profile DB/config/seed/notify stack.
- Config ownership boundary (from configuration.md): server (application scope) owns server-operation settings (listen, auth policy, HTTP transport limits, process controls, server compression policy) and shipped app defaults; profile owns user settings and user-facing defaults, including user-owned LLM API/connection concurrency limits (`generation.api_slots`, `connection_slots`, `max_global_jobs`, `max_chat_jobs`), never server operations; chat owns chat-specific overrides.
- Root `scripts/{verify,docs,build}.{ps1,sh}` + `server/scripts/verify.{ps1,sh}` + CI run the server verify ladder including docsgen `-check`; UI project verify runs automatically via `ui/default/scripts/verify.{ps1,sh}`.
- Prompting/scroll/lore detail is restored in design pages (formula-level budget/lore pool rules); archived [w3-prompting-scroll.md](../archive/plans/w3-prompting-scroll.md) is the W3 plan with restored Legacy contracts and resolved decisions.
- UI project status and follow-ups live in archived [web-ui.md](../archive/plans/web-ui.md); server track status lives in [PLAN.md](PLAN.md).
