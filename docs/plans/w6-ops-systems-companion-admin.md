# W6 companion, compression, admin, and auth seams: frozen contracts

**Superseded in part:** the heuristic provider and provider selection below are removed; [companion.md](../../server/docs/companion.md) is current.

**Parent:** [w6-ops-systems.md](w6-ops-systems.md). **Design:** [companion.md](../../server/docs/companion.md), [security.md](../../server/docs/security.md), [configuration.md](../../server/docs/configuration.md), [http-api.md](../../server/docs/http-api.md), [../../companion/docs/protocol.md](../../companion/docs/protocol.md).

## 1. Defaults/preferences

`server/defaults/configs/app.jsonc` gains an application-scope `companion` section owned by W6 (bump `app` catalog version; W3 owns `compression` separately and merges/bumps when it lands):

```jsonc
"companion": {
  "autolaunch": true,
  "listen": "127.0.0.1",
  "port": 8099,
  "python": "",
  "venv": "",
  "interval_seconds": 15,
  "health_timeout_seconds": 5,
  "startup_grace_seconds": 120
}
```

- `companion.NewConfig(host string, port int, ...)`: loopback enforcement (empty/`0.0.0.0`/`::` -> `127.0.0.1`; non-loopback allowed only when explicitly configured, logs warning); default port 8099; endpoint `http://host:port`; `/compress` and `/health` URLs.
- W6 compressor reads server compression policy keys owned by W3 (`compression.server.*` per [w3-prompting-scroll.md](../archive/plans/w3-prompting-scroll.md)) through a thin integration adapter; W6 package tests inject `compressor.Config` directly and must not define fallback copies of W3 config defaults. Profile opt-in/rate/keep settings are W3 profile catalog keys; the integration adapter resolves effective profile settings per account.

## 2. `companion` package

```go
type Health struct { Status string `json:"status"`; Ready bool `json:"ready"`; Models []string `json:"models"`; Default string `json:"default"`; Error string `json:"error,omitempty"` }
type Status struct {
    Enabled bool `json:"enabled"`; Managed bool `json:"managed"`; Running bool `json:"running"`
    State string `json:"state"` // disabled | external | starting | running | loading | unready | backoff | stopped | error
    Liveness bool `json:"liveness"`; Ready bool `json:"ready"`
    Endpoint string `json:"endpoint"`; Script string `json:"script"`; Python string `json:"python"`; PythonNote string `json:"python_note,omitempty"`
    Model string `json:"model,omitempty"`; Models []string `json:"models,omitempty"`; DefaultModel string `json:"default_model,omitempty"`
    Error string `json:"error,omitempty"`; LastProbeAt int64 `json:"last_probe_at,omitempty"`; Restarts int `json:"restarts"`; BackoffUntil int64 `json:"backoff_until,omitempty"`
}
type Config struct {
    Enabled bool; Host string; Port int; Script string; Python string; VEnv string
    Interval, HealthTimeout, StartupGrace time.Duration
    DataDir string // for venv/script resolution defaults
}
type Manager struct { ... }
func ResolveScript(dataDir string) string // <exe dir>/companion/compressor_server.py, <dataDir>/companion/..., checkout companion/; empty when missing
func ResolvePython(script string, cfg PythonConfig) PythonInterpreter // explicit python -> configured venv -> companion/.venv -> platform candidates (py -3.12/-3.11/-3.10, python3, python); probe version + llmlingua import with timeout; note explains failures; Store alias/misregistered launcher rejected by version check
func New(cfg Config, clock func() time.Time, logf func(string, ...any)) *Manager
func (m *Manager) Start() // asynchronous; never blocks boot; begins status/probe/launch loop
func (m *Manager) Close(ctx context.Context) error // managed child: POST /shutdown with per-launch token, grace then kill; external: never touched; stop loop
func (m *Manager) Status() Status // single cached status model; all consumers read this (no per-profile caches)
func (m *Manager) Healthy(ctx context.Context) bool // uses Status with short TTL refresh (30s); true only when liveness && ready
func (m *Manager) StartManaged(ctx context.Context) (Status, error) // control: resume/launch managed child; external -> validation/conflict
func (m *Manager) StopManaged(ctx context.Context) (Status, error) // control: graceful shutdown of managed child; pauses autolaunch until start
func (m *Manager) RestartManaged(ctx context.Context) (Status, error)
type Client struct { ... }
func NewClient(endpoint string, timeout time.Duration) *Client
func (c *Client) Probe(ctx context.Context) (Health, error) // GET /health; liveness separate from ready; short body limit
func (c *Client) Compress(ctx context.Context, req CompressRequest) (string, error) // POST /compress {text, rate, model, quantize, force_tokens, drop_consecutive}; 503 not ready/unavailable -> typed error
type CompressRequest struct { Text, Model, Quantize string; Rate float64; ForceTokens []string; DropConsecutive bool }
```

Supervision rules (design `companion.md`):

- Async boot: resolution/probe/launch never blocks listening; missing script/Python/llmlingua -> status `error`/`disabled` with reason; heuristic fallback always available; no server boot failure.
- Probe `/health` on interval; liveness false -> restartable with exponential backoff (2s..30s, slow retry 5m after 5 failures); `ready:false` while alive (loading) -> never kill before startup grace / while ready is legitimately loading; status shows `loading`/`unready` with error. External sidecar (`autolaunch:false` or port held by external process) is probed but never launched/killed/shutdown. Operator `StopManaged` pauses launches until `StartManaged`.
- Managed launch: pass host/port, `--shutdown-token <random>` (random per launch, never logged), script path; resolve interpreter/venv via `ResolvePython`; child stderr logged through logger; Windows child attached to kill-on-close job object (`golang.org/x/sys/windows`, build-tagged; non-Windows no-op). Shutdown sends `POST /shutdown` with `X-Shutdown-Token`; grace then kill; external never shutdown.
- Setup helper: `RunSetup(ctx, script, SetupOptions{CUDA, UseUV, Force, Check, Venv, SkipVerify}, out io.Writer) error` matching `companion/docs/setup.md` (probe interpreters table, uv managed Python optional, create `.venv`, install requirements, verify `import torch, llmlingua`; `Check` prints table and errors when not ready). Exposed by `cmd/chronicles` flags `-companion-setup`, `-companion-setup-check`, `-companion-uv`, `-companion-cuda`, `-companion-force` (no HTTP route required in this phase).
- One status owner: compressor service/admin routes/banner read `Manager.Status()`/`Healthy`; probe cache only inside manager.

## 3. `compressor` package

```go
type Config struct {
    Enabled bool; Rate float64; KeepTurns, MinChars, MaxPerScan int
    Provider string // auto | heuristic | llmlingua2
    Endpoint string; Model, Quantize string; Timeout time.Duration
    ForceTokens []string; DropConsecutive bool
}
type Provider interface { Name() string; Compress(ctx context.Context, text string, rate float64) (string, error) }
type Heuristic struct{}
type LLMLingua struct{ ... }
func NewLLMLingua(endpoint string, opts LLMLinguaOptions) *LLMLingua // client timeout; POST /compress legacy-compatible body {text, rate, model, quantize, force_tokens, drop_consecutive}; sidecar 4xx/503/5xx/empty -> error; never corrupts caller text
func SelectProvider(cfg Config, companionHealthy bool) Provider // forced heuristic -> heuristic; sidecar healthy and provider auto|llmlingua2 -> LLMLingua; otherwise heuristic (companion absent/unready degrades, no boot/chat block)
func KeepForProfile(profile string, rate float64) float64 // light .8, balanced .65, strong .5, custom clamps rate (0..1; default .65), off 0; W3 owns profile semantics; helper is shared pure mapping
type ScanFunc func(ctx context.Context, cfg Config, p Provider) error // implemented by W3 compress repo + W4 chat rows; no duplicate scan policy in W6
type Runner struct { ... }
func NewRunner(cfg func(context.Context) (Config, error), healthy func(context.Context) bool, scan ScanFunc, clock func() time.Time, logf func(string, ...any)) *Runner
func (r *Runner) Start() // periodic background loop; off/disabled -> no-op; skips ticks while previous scan runs; never blocks boot/shutdown
func (r *Runner) Close(ctx context.Context) error // cancel in-flight wait; never deadlocks shutdown
func (r *Runner) Enqueue(accountID string) // optional wake-up signal for chat owner
```

- W3 `compress` owns lease protocol, scan selection (oldest-first, keep_turns/min_chars/leased skip), CAS writes; W4 owns chat row fields/lease table. W6 Runner only selects config/provider (companion health from `Manager.Healthy`), drives scan ticks, surfaces provider errors as logged warnings and fails over to heuristic; no direct chat table access in W6.
- Provider selection tests: heuristic preserves order/punctuation/numbers/stopword drop, rate edge cases; LLMLingua client request body/response/error mapping against `httptest`; SelectProvider matrix; Runner tick disabled/in-flight overlap/close using fake scan; no real Python launch in unit tests.

## 4. `syscontrol` package and runtime restart

```go
type Status struct {
    Version string `json:"version"`; Listen string `json:"listen"`; StartedAt int64 `json:"started_at"`
    RestartRequired bool `json:"restart_required"`; RestartReasons []string `json:"restart_reasons"`
    Companion companion.Status `json:"companion"`; Compression CompressionStatus `json:"compression"`
    PendingRestore any `json:"pending_restore,omitempty"` // backup.PendingRestore passed through by integration; avoids syscontrol->backup import
}
type CompressionStatus struct { Provider string `json:"provider"`; Enabled bool `json:"enabled"`; Ready bool `json:"ready"` } // resolved from worker health/config, no parallel state
type Manager struct { ... }
func New(version, listen string, clock func() time.Time) *Manager
func (m *Manager) SetListen(addr string) // actual bound address after listen
func (m *Manager) MarkRestartRequired(reason string) // idempotent per reason; e.g. "listen", "restore_pending"
func (m *Manager) ClearRestartRequired(reason string)
func (m *Manager) SetCompanionStatus(fn func() companion.Status)
func (m *Manager) SetCompressionStatus(fn func() CompressionStatus)
func (m *Manager) SetPendingRestore(fn func() (any, bool, error))
func (m *Manager) Status(ctx context.Context) Status
func (m *Manager) RequestRestart() // signals clean soft restart; idempotent/coalesced
func (m *Manager) RequestRelisten() // signals clean re-listen/restart path (same loop; distinct reason in logs)
func (m *Manager) RestartRequested() <-chan struct{}
```

- Status owner: W1 admin system-config PATCH calls `MarkRestartRequired("listen")` when effective listen changes (still returns `restart_required`); auth mode applies immediately; backup stage sets `MarkRestartRequired("restore_pending")`; startup clears process-scoped reasons. No second status/config store.
- `cmd/chronicles` soft-restart loop: run stack construction inside a loop; at startup **before** opening system DB call `backup.ApplyPending(ctx, dataDir)` (failure -> exit non-zero; failed restore marker blocks start). Serve until signal, serve error, or `syscontrol.RestartRequested()`; on restart request perform graceful HTTP shutdown, close companion (managed child), close spaces, checkpoint+close system DB, then rebuild stack/rebind listener from current system config (effective listen) and loop. External signal exits loop. Listener bind failure on restart returns error (previous handles already closed). `syscontrol` instance is per stack iteration; domains/handlers hold that iteration's manager.
- `GET /capabilities` feature flags include `ui_state:true`, `companion`/`compression` reflecting availability? Feature flags are static capabilities: `ui_state: true`, `backups: true`, `companion: true`; existing keys preserved.

## 5. Auth extensions (D-117) and system migration v2

Frozen DDL (system tier migration 2):

```sql
CREATE TABLE auth_audit (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL DEFAULT '',
  event TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_auth_audit_created ON auth_audit(created_at);
CREATE INDEX idx_auth_audit_account ON auth_audit(account_id, created_at);
```

Additive methods on existing `auth.Manager` (same tables, no parallel store):

```go
type SessionInfo struct {
    ID, DeviceID, SigningKeyID string; Current bool
    Generation int64; BoundUserAgentHash, BoundIPPrefix string
    IssuedAt, ExpiresAt, GraceUntil, StepUpAt, RevokedAt, CreatedAt, UpdatedAt, Revision int64
}
type AuditEvent struct { ID, AccountID, Event string; Detail map[string]any; CreatedAt int64 }
type SigningKeyInfo struct { ID string; CreatedAt int64; RetiredAt int64 }
func (m *Manager) ListSessions(ctx context.Context, ac AuthContext) ([]SessionInfo, error) // account's families, non-revoked and revoked? list all active (revoked_at=0) plus recent revoked? contract: all families for account sorted created_at desc; Current = ac.FamilyID
func (m *Manager) RevokeSession(ctx context.Context, ac AuthContext, familyID string) (SessionInfo, error) // family must belong to account (else not_found); idempotent if already revoked; CAS revision; audit event
func (m *Manager) RevokeOtherSessions(ctx context.Context, ac AuthContext) (int64, error) // revoke all account families except ac.FamilyID; returns count; audit
func (m *Manager) RevokeAllSessions(ctx context.Context) (int64, error) // admin kick-all: revoke every non-revoked family across accounts; returns count; audit
func (m *Manager) RotateSigningKey(ctx context.Context) (SigningKeyInfo, error) // tx: retire active key (retired_at=now), insert new random 32-byte key id, update in-memory keys/active id; old retired keys keep verifying; new tokens use new kid; audit
func (m *Manager) ListAudit(ctx context.Context, accountID string, limit int) ([]AuditEvent, error) // newest first, limit clamped 1..200 default 50; detail JSON no secrets/tokens/passwords
```

- Audit events recorded (non-exhaustive, no secrets/tokens/hashes): `login`, `login_failed`? (avoid account enumeration; record failure with username hash? keep `login_failed` with IP only/account id empty), `logout`, `setup`, `password_changed`, `invitation_created`, `invitation_accepted`, `step_up`, `session_revoked`, `sessions_kicked`, `key_rotated`, `account_created/updated/deleted`, `config_changed` (admin config patches with changed key paths only, never values containing secrets). Writes happen in the same transaction where applicable or best-effort audit helper inside manager; audit failure never leaks or rolls back the security action except where same tx (document choice in code: audit write in tx where tx exists, else separate write; kept non-fatal? contract: audit writes are best-effort and must not fail the primary auth operation).
- Key rotation atomicity: exactly one active key (`retired_at=0`); verifying an old token uses loaded retired key by kid; after restart keys load all rows (existing code loads every key? verify implementation loads retired keys too).

## 6. Routes

### Account sessions (`httpapi/account_session_routes.go`)

Session access.

| Method / path | Request | Response |
|---|---|---|
| `GET /account/sessions` | `NoRequest` | `{sessions:[SessionInfo], current_family_id}` |
| `DELETE /account/sessions/{id}` | `Empty` | `{revoked:SessionInfo}` (clears cookies if current family) |
| `POST /account/sessions/revoke-others` | `Empty` | `{revoked:int64}` |

### Admin backups (`httpapi/backup_routes.go`; contract in [w6-ops-systems-backup.md](w6-ops-systems-backup.md))

### Admin ops (`httpapi/admin_ops_routes.go`)

Admin access.

| Method / path | Request | Response |
|---|---|---|
| `GET /admin/status` | `NoRequest` | `syscontrol.Status` |
| `POST /admin/restart` | `Empty` | `{accepted:true}` (response flush before shutdown; triggers soft restart) |
| `POST /admin/relisten` | `Empty` | `{accepted:true}` (same clean restart/rebind path) |
| `POST /admin/companion/{action}` | `Empty` | `{status:companion.Status}` (`action` in `start|stop|restart`; invalid -> validation; external sidecar -> validation/conflict) |
| `POST /admin/sessions/kick-all` | `Empty` | `{revoked:int64}` |
| `POST /admin/keys/rotate` | `Empty` | `{key:SigningKeyInfo}` |
| `GET /admin/audit` | `NoRequest` (`?account_id=&limit=`) | `{events:[AuditEvent]}` |

- `POST /admin/restart`/`relisten` handlers signal `syscontrol` then return `{accepted:true}`; HTTP shutdown waits for the response to flush through normal graceful drain.
- Companion controls never touch external sidecars; status is the same model exposed in `/admin/status`.

## 7. Acceptance tests

- Companion: config endpoint loopback normalization/defaults; ResolvePython precedence/notes/version matrix with injected lookPath/run (no real Python), Store alias/misregistered launcher cases; Probe liveness vs ready/error parsing with httptest; supervisor state machine with fake probe/launcher (backoff growth/slow retry, unready never killed during grace, liveness failure restart, external never killed/shutdown, shutdown token random/per-launch, stop/start/restart controls); Close graceful then kill timeout; status caching/Healthy TTL with fake clock.
- Compressor: heuristic cases/rate bounds; LLMLingua request/response/errors (httptest), response size cap, empty text unchanged; SelectProvider matrix (auto/heuristic/llmlingua2 x healthy/unhealthy); KeepForProfile mapping; Runner tick/disabled/overlap/close with fake scan.
- Syscontrol: status aggregation providers, restart/relisten channels coalesced, reasons idempotent/clear, pending restore reflected, companion/compression status wired; no parallel state.
- Auth D-117: ListSessions includes current/revoked metadata correctly; RevokeSession ownership/idempotent/CAS/audit; RevokeOtherSessions keeps current; RevokeAllSessions count/all revoked; RotateSigningKey retires old, new tokens verified, old tokens still verify until expiry, exactly one active, persistence across reopen; ListAudit newest-first/limit/account filter/no secrets in detail; migration v2 on fresh and upgraded system DB.
- Routes (integration): admin access, strict decode, companion action validation, restart/relisten signal accepted response, status shape, account session routes clear cookies for current, docsgen route shapes.
