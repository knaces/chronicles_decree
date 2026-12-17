# W6 UI-state datastore: frozen contracts

**Parent:** [w6-ops-systems.md](w6-ops-systems.md). **Design:** [ui-datastore.md](../../server/docs/ui-datastore.md), [storage.md](../../server/docs/storage.md), [configuration.md](../../server/docs/configuration.md).

## 1. Profile migration v2 tables (UI-state share)

Frozen DDL (appended to profile tier migration 2 together with W2 tables):

```sql
CREATE TABLE ui_state (
  ui TEXT NOT NULL,
  namespace TEXT NOT NULL,
  key TEXT NOT NULL,
  scope TEXT NOT NULL,
  value_json TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (ui, namespace, key, scope)
);
CREATE INDEX idx_ui_state_scope ON ui_state(scope);
CREATE INDEX idx_ui_state_ui ON ui_state(ui);

CREATE TABLE ui_state_event (
  seq INTEGER PRIMARY KEY,
  op TEXT NOT NULL CHECK (op IN ('put', 'delete', 'scope_removed', 'reset')),
  ui TEXT NOT NULL DEFAULT '',
  namespace TEXT NOT NULL DEFAULT '',
  key TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE ui_state_feed (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  next_seq INTEGER NOT NULL
);
```

- Owner: `uistate` manager writes all three tables; one write transaction commits row change + feed sequence/event together. Server-originated cleanup/reset events use the same feed.
- Timestamps are unix milliseconds UTC. Revisions start at 1 and increment on every update; `revision` 0 means absent in API requests.

## 2. Address grammar and limits

```go
type Limits struct { RowsPerUI int64 `json:"rows_per_ui"`; BytesPerUI int64 `json:"bytes_per_ui"`; BytesPerProfile int64 `json:"bytes_per_profile"`; RowBytes int64 `json:"row_bytes"` }
var DefaultLimits = Limits{RowsPerUI: 65536, BytesPerUI: 8 << 20, BytesPerProfile: 64 << 20, RowBytes: 1 << 20}
const FeedRetention = 2048 // retained feed events per profile; future config hook
const MaxScopesPerRead = 8
```

- `ui`: `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` (opaque client owner id; server never derives/routes by it; equality byte-exact).
- `namespace`: `^[a-z][a-z0-9._-]{0,47}$`.
- `key`: `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`.
- `scope`: `"ui"` (default when query/field omitted) or `^[a-z][a-z0-9]{0,15}:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` (`<kind>:<id>`).
- Any invalid address element -> `apperr.Validation` before any read/write. Caps are constants in this phase; future config hook may override limits through manager options without changing the DDL.

## 3. Manager API

```go
type Row struct {
    Namespace string `json:"namespace"`; Key string `json:"key"`; Scope string `json:"scope"`
    Revision int64 `json:"revision"`; SchemaVersion int64 `json:"schema_version"`
    UpdatedAt int64 `json:"updated_at"`; Bytes int64 `json:"bytes"`; Value json.RawMessage `json:"value"`
}
type ReadRequest struct { Scopes []string `json:"scopes"`; Select map[string][]string `json:"select"` }
type ReadResult struct { UI string `json:"ui"`; Limits Limits `json:"limits"`; Rows []Row `json:"rows"` }
type PutRequest struct {
    Scope string; Revision int64; SchemaVersion int64; Overwrite bool
    Value *json.RawMessage; Patch *json.RawMessage // exactly one present
}
type Event struct { Seq int64; Op string; UI, Namespace, Key, Scope string; Revision int64; CreatedAt int64 }

type Manager struct { ... }
func New(db *storage.DB, notify *notify.Bus, clock func() time.Time, opts Options) *Manager // Options zero -> DefaultLimits, FeedRetention
func (m *Manager) Limits() Limits
func (m *Manager) Read(ctx context.Context, ui string, req ReadRequest) (ReadResult, error)
func (m *Manager) Get(ctx context.Context, ui, namespace, key, scope string) (Row, error)
func (m *Manager) Put(ctx context.Context, ui, namespace, key string, req PutRequest) (Row, error)
func (m *Manager) Delete(ctx context.Context, ui, namespace, key, scope string) error
func (m *Manager) DeleteNamespace(ctx context.Context, ui, namespace, scope string) (int64, error)
func (m *Manager) DeleteScope(ctx context.Context, scope string) (int64, error)
func (m *Manager) ResetTx(ctx context.Context, tx storage.Tx) error // reset hook: clears rows, appends reset event, bumps seq, retains feed coherently
// Feed:
func (m *Manager) Feed(ctx context.Context, after int64, emit func(Event) error) error // replays then streams until ctx done; reset event on stale/future cursor
```

- **Read:** pure (never creates rows); `Scopes` empty defaults to `["ui"]`; max 8 distinct scopes; `Select` required non-empty map namespace -> keys (empty key list = every key in that scope/namespace); selectors validated; returns rows sorted by namespace, key, scope plus `limits`; no values interpreted; missing rows simply absent.
- **Get:** missing -> `apperr.NotFound`.
- **Put:** executes in one `Write` tx:
  1. Validate address + one of Value/Patch present (both/neither -> validation); decode/validate JSON (Value any valid JSON; Patch must be JSON object and existing row must be absent? patch on absent row -> validation; existing value must decode as JSON object -> validation object guard).
  2. Load current row inside tx. Compare: `Overwrite` bypasses; `Revision == 0` requires absent (exists -> conflict); `Revision > 0` requires present with matching revision (mismatch/absent -> conflict). Conflict -> `apperr.New(CodeUIStateConflict, ..., {"current": Row|null})` 409.
  3. `Patch`: apply RFC 7396 merge patch to existing object (objects recurse; null deletes key; arrays/scalars replace; result object), commit compact JSON. `Value`: compact JSON bytes. `SchemaVersion` stored as client-owned value, never enforced.
  4. Cap checks inside tx with rollback: row bytes > `RowBytes` -> `apperr` code `ui_state_too_large` details `{"bytes": n, "cap": RowBytes}` 413; UI rows/bytes over caps -> code `ui_state_too_large` details `{"limit":"rows_per_ui"|"bytes_per_ui", "cap", "current"}` 413; profile bytes over cap -> `{"limit":"bytes_per_profile","cap","current"}` 413. Use projected totals after the change.
  5. Upsert row with new revision (create revision 1; update revision+1, updated_at now, created_at preserved), append feed event `put` with address/revision, advance `ui_state_feed.next_seq`, prune events older than retention (`seq <= next_seq-1-FeedRetention`), then notify bus topic `uistate.changed` after commit.
- **Delete:** one tx; missing -> `apperr.NotFound`; delete row, append `delete` event, notify after commit.
- **DeleteNamespace:** one tx; deletes every row for `(ui, namespace, scope)`; appends one `delete` event per deleted row (ordered key) or no event when count 0? Contract: appends delete events for deleted rows; returns count; notify after commit.
- **DeleteScope:** one tx; deletes every row with `scope`; appends one `scope_removed` event (address fields empty except scope) and advances seq even when zero rows were removed (cleanup observable); returns count; notify after commit. Atomicity with an owning chat/entity deletion is the caller's logical operation ordering (no cross-tier tx).
- **Feed/retention:** `after` cursor semantics: if `after < 0` -> validation; if `after > lastSeq` or `after < oldestRetained-1` (where oldest retained = lastSeq - retainedCount + 1; empty feed lastSeq = next_seq-1) -> emit `reset` event with `seq = lastSeq` then continue streaming future events (client must batch-read). Otherwise replay retained events with `seq > after` in order, then subscribe to notify bus for new events, re-querying from cursor after each wakeup (no loss between replay and subscribe; dedupe by seq). `reset` on profile reset: reset tx clears rows, appends `reset` event at next seq, retains/prunes events, so connected clients see reset and reconnecting old cursors see stale -> reset.
- **Notify bus:** publish `uistate.changed` (payload minimal/seq) on `m.notify` after commit; nil bus tolerated (tests).

## 4. Routes (`httpapi/uistate_routes.go`)

Session access; strict JSON decode; `scope` query defaults to `ui`; DTOs use snake_case JSON.

| Method / path | Request | Response |
|---|---|---|
| `POST /ui-state/read` | `{ui, scopes?, select}` | `{ui, limits, rows:[Row]}` |
| `GET /ui-state/{ui}/{namespace}/{key}` | `NoRequest` (`?scope=`) | `Row` (404 missing) |
| `PUT /ui-state/{ui}/{namespace}/{key}` | `{revision, schema_version?, value?, patch?, overwrite?}` (`?scope=`) | `Row` (409 `ui_state_conflict` with `current`, 413 `ui_state_too_large`) |
| `DELETE /ui-state/{ui}/{namespace}/{key}` | `Empty` (`?scope=`) | `Empty` |
| `DELETE /ui-state/{ui}/{namespace}` | `Empty` (`?scope=`) | `{deleted:int64}` |
| `GET /ui-state/events` | `NoRequest` (`?after=`) | SSE stream of `Event` via stream route (Content-Type `text/event-stream`, `id: <seq>`, `data: <json>`) |

- SSE handler: parse `after` (default 0, invalid -> 400 before headers), set headers, write/flush each event; keepalive comment periodically optional; stop on request context; errors before headers use normal error envelope; manager `Feed` owns replay/stream semantics. Route summary notes SSE; docsgen records response shape `Event`.

## 5. Reset hook

- `uistate.Manager.ResetTx(ctx, tx)` runs inside `seed.Manager.ResetProfile` via `seed.RegisterResetHook("uistate", ...)`: delete `ui_state`, delete `ui_state_event`, set `ui_state_feed.next_seq` to last seq+1 or insert reset event with new seq; simplest coherent form: delete rows, prune all events, compute seq = (max existing seq / next_seq-1)+1, insert one `reset` event at seq, set next_seq = seq+1. Connected clients receive reset via notify (originator integration publishes after reset commit; hook can notify after? `ResetTx` cannot notify inside seed tx; integration publishes `uistate.changed` or Feed polling timer catches; define `ResetProfile` integration calls `Space.UIState.PublishReset` after commit or hook stores pending; keep contract: seed reset hook clears tables and appends reset event; integration publishes notify after reset commit).
- Profile reset clears UI-state rows regardless of keep connection/secret flags (see configuration/defaults-seed).

## 6. Acceptance tests

- Address grammar: valid/invalid ui/namespace/key/scope cases; default scope `ui`; read scopes default; >MaxScopesPerRead rejected; pure read never creates rows.
- Put/patch: create revision 0, update match, mismatch 409 with current row, create on existing 409, update missing 409 with null current, overwrite bypass; patch object guard (scalar/array target/patch rejected), RFC 7396 recursive/null delete; Value null/any JSON; schema_version stored not interpreted; created_at preserved/updated_at bumps.
- Caps: row bytes cap, rows per UI, bytes per UI, bytes per profile; rollback leaves state/feeds unchanged; conflict/too-large typed errors with details.
- Delete/namespace/scope: 404 missing, counts, cascade entries, scope_removed event even zero rows, events ordering and revisions.
- Feed: monotonic seq across restart (reopen DB), replay after cursor, live event delivered after commit, stale cursor -> reset, future cursor -> reset, retention pruning boundary, truncation/retention keeps contiguous window, reset hook leaves coherent feed, nil notify bus works.
- SSE route (integration): headers, event framing/id/data, invalid after 400, disconnect cleans up subscription, docsgen route shape.
