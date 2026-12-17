# W4 extensions phase spec

**Parent:** [w4-chat-party-extensions.md](w4-chat-party-extensions.md). **Design:** [extensions.md](../../../server/docs/extensions.md), [actions.md](../../../server/docs/actions.md), [prompting.md](../../../server/docs/prompting.md), [prompting-cache.md](../../../server/docs/prompting-cache.md), [http-api.md](../../../server/docs/http-api.md), [storage.md](../../../server/docs/storage.md), [libraries-sharing.md](../../../server/docs/libraries-sharing.md). Chat specs: [w4-chat-party-extensions-chat.md](w4-chat-party-extensions-chat.md).

Freezes the extension definition envelope, extension-store DDL (appended to chat tier migration 2), manager/reader/CAS/caps contracts, `/store` command target, extension route/DTO names, branch/init/raw-fallback behavior, and phase E acceptance. Definitions stay owned as content by the W2 universe manager; W4 validates and consumes them.

## 1. Frozen DDL (chat tier migration 2, extension table)

```sql
CREATE TABLE extension_store (
  ext_uid TEXT NOT NULL,
  namespace TEXT NOT NULL,
  entry TEXT NOT NULL,
  value_json TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (ext_uid, namespace, entry)
);
```

- One generic table; no per-extension physical tables/runtime DDL. `bytes = len(value_json)` stored for in-transaction cap checks; `revision` is per-record CAS; `created_at`/`updated_at` unix ms.
- Extension manager is the only SQL writer of `extension_store`; it executes inside caller-supplied `storage.Tx` (chat session transaction) and never writes chat rows, config, entities, or secrets. Branch/init/delete are the only bulk writers; row edits/history rewrites never touch extension records; card edits preserve records by `ext_uid`.
- Chat creation seeds `init` records through `InitTx`; chat branch copies all records through `Clone` (source untouched, no re-init); chat delete removes the chat DB file (records included). No second handle/DB opens.

## 2. Frozen definition envelope (universe card `data.extensions[]`)

W2 universe stores raw definition objects with `ext_uid` envelope validation. W4 adds strict validation (`extensions.ValidateDefinition` / `ValidateDefinitions`) wired through a universe validation hook (`universe.Hooks`, set in `space/entity_hooks.go`); card writes reject invalid definitions. Definitions are declarative content, never executable; unknown fields anywhere in the typed envelope reject.

```json
{
  "ext_uid": "demo.stats",
  "name": "Demo Stats",
  "title": "Demo Stats",
  "description": "Tracked party stats",
  "namespaces": [
    {
      "name": "stats",
      "label": "Stats",
      "description": "Current party stats",
      "section": "party",
      "fields": [
        {"name": "hp", "type": "number", "label": "HP", "description": "Hit points", "default": 10}
      ],
      "schema": {
        "type": "object",
        "properties": {"hp": {"type": "number"}, "mood": {"type": "string"}},
        "required": ["hp"]
      },
      "columns": ["hp", "mood"],
      "display": {"table": true, "title_field": "mood"}
    }
  ],
  "commands": [
    {"name": "store", "target": "stats", "description": "Store records", "args_schema": {"type": "object"}}
  ],
  "init": {"stats": {"hero": {"hp": 10, "mood": "calm"}}},
  "display": {"table": true},
  "surfaces": ["user", "universe"],
  "prompt": {"enabled": true, "order": 10, "section": "volatile_tail"}
}
```

- `ext_uid`: required stable id within the card, `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`, unique within card; `name`/`title`/`description` optional strings.
- `namespaces`: optional array in render/display order; each `name` required unique `^[a-z][a-z0-9._-]{0,63}$`; `label`/`description`/`section` optional strings; `fields` array of `{name, type?, label?, description?, default?}` (`name` unique within namespace, `type` in `string|number|integer|boolean|array|object`); `columns` array of field names; `display` optional freeform JSON object; `schema` optional JSON-Schema-subset object validating that namespace's record values.
- Supported schema subset (strict; unknown schema keywords reject at definition validation): `type` (`object|array|string|number|integer|boolean|null` or array of those), `properties`, `required`, `additionalProperties` (bool or schema), `items`, `enum`, `minimum`, `maximum`, `minLength`, `maxLength`, `minItems`, `maxItems`, `default`, `description`, `title`. If `schema` is absent, any valid JSON value is accepted (display fields are metadata only); if present it validates the stored value.
- `commands`: optional array `{name, target?, description?, args_schema?}`; `name` non-blank, `target` must name a declared namespace when non-empty; `args_schema` must be a JSON object (opaque metadata for declarative command hints).
- `init`: optional object mapping declared namespace -> entry id -> JSON value; values validate against the namespace schema and obey store caps at definition validation/materialization. Unknown namespaces/empty entry ids reject.
- `display`: optional freeform JSON object (display hints consumed by trusted UI; server never executes definitions).
- `surfaces`: optional `promptscope` surface list (empty/absent = every surface); validated through `promptscope.NormalizeStrings`; `prompt`: optional `{enabled *bool, order int, section string}` with `enabled` default true when absent.
- Mapping to `scroll.ExtensionDefinition`: `ExtUID`, `Name` = `name` (fallback `title`, then `ext_uid`), `Namespaces` ordered with `{Namespace: name, Label: label, Fields: field names}`, `SectionLabels` namespace -> non-empty label fallback, `Surfaces` normalized set, `Scope` empty, `BudgetPriority` = `prompt.order` (0 absent), `Enabled` = `prompt.enabled` (default true).
- Malformed stored definitions are skipped by readers (never break prompt assembly/listing); records under them remain preserved and readable raw.

## 3. Manager, CAPS, and CAS contracts

```go
type Caps struct {
    RowBytes int // 65536
    ExtRows  int // 512
    ExtBytes int // 1048576
    ChatRows int // 4096
    ChatBytes int // 4194304
}
func DefaultCaps() Caps

type Manager struct { /* clock, caps */ }
func NewManager(clock func() time.Time) *Manager

type Record struct {
    ExtUID, Namespace, Entry string
    ValueJSON                string // canonical stored JSON
    Revision                 int64
    CreatedAt, UpdatedAt     int64
}

func ValidateDefinition(raw json.RawMessage) (Definition, error)
func ValidateDefinitions(raws []json.RawMessage) ([]Definition, error)
func (m *Manager) InitTx(ctx context.Context, tx storage.Tx, defs []Definition) error
func (m *Manager) Clone(ctx context.Context, srcTx, dstTx storage.Tx) error
func (m *Manager) ListRecords(ctx context.Context, tx storage.Tx) ([]Record, error)
func (m *Manager) Get(ctx context.Context, tx storage.Tx, extUID, namespace, entry string) (Record, error)
func (m *Manager) Set(ctx context.Context, tx storage.Tx, defs []Definition, extUID, namespace, entry string, value json.RawMessage, expectedRevision int64) (Record, error)
func (m *Manager) Delete(ctx context.Context, tx storage.Tx, extUID, namespace, entry string, expectedRevision int64) (Record, error)
func (m *Manager) ReadSnapshot(ctx context.Context, tx storage.Tx, defs []Definition) (*scroll.ExtensionSnapshot, error)
```

- Frozen caps: row value bytes <= 65536; rows per `ext_uid` per chat <= 512; value bytes per `ext_uid` per chat <= 1 MiB; rows per chat <= 4096; value bytes per chat <= 4 MiB. All checks run inside the write transaction before/around SQL; rollback on failure (no partial write). Cap exceed -> `apperr` code `extension_too_large` mapped to HTTP 413 in E (extend `apperr`/`httpapi/errors.go` mapping and error envelope detail `{limit, cap}`; update status docs if needed).
- Validation: unknown extension/namespace (not in active valid `defs`) and missing record -> `apperr.NotFound` (typed; nothing written); malformed JSON or schema-invalid value -> `apperr.Validation` (400; nothing written); CAS mismatch -> `apperr.Conflict("extension record revision conflict", currentRecord)` (409 with `current`).
- CAS semantics: `expectedRevision > 0` requires the current row revision to equal it; `expectedRevision == 0` creates only (existing row -> 409 with current); `expectedRevision < 0` is the command upsert path: within the current write transaction reads current revision and writes `current+1` (or 1 when absent) — still single-writer/transactional. `Set` stores canonical JSON bytes, `bytes = len(value_json)`, timestamps from the manager clock; create sets revision 1. `Delete` with `expectedRevision > 0` requires a matching revision; `expectedRevision == 0` or `< 0` deletes the latest revision unconditionally; missing -> `NotFound`; returns the deleted record. Revision mismatch on either mutation -> `Conflict` with current record.
- `ReadSnapshot`: builds `*scroll.ExtensionSnapshot` with ordered valid definitions (from `defs`, skipping disabled? — include definitions with `Enabled` flag; scroll contributor skips disabled/absent matching surfaces) and current records ordered by `(ext_uid, namespace, entry)`; records for missing/unknown definitions are returned so callers can preserve/raw-display but absent definitions never render (scroll iterates definitions only). Reader is read-only/side-effect free; errors are typed.
- `InitTx`: for each definition in card order, for each `init` entry (ordered namespace, entry), insert record revision 1 with schema-validated value/caps only when the key is absent (idempotent); no records for empty init; called only on chat creation.
- `Clone`: reads all source records ordered by PK from `srcTx` and inserts them into `dstTx` with identical value/revision/timestamps (destination chat DB is empty); source untouched; no re-init; used inside chat branch's destination write transaction.

## 4. `/store` command and extension route/DTO freeze

### 4.1 `/store` command seam (W3 commands registry)

- E adds a `StoreExecutor` seam to `commands` (`SetStoreExecutor(executor StoreExecutor)`, method `ExecuteStore(ctx, args string, inv Invocation) (Result, error)`) and registers the built-in `/store` command in `commands.NewRegistry()` (contexts composer|generated|rule; reserved; unset executor -> `apperr.NotConfigured("/store requires a store executor")`); adds `store` to `commands.Reserved` so quick replies cannot take it; W2 quick-reply validation uses the shared reserved list. Extension manager implements the executor in E and the per-space registry/executor wiring lands in I.
- Grammar (single parser in commands package, whitespace-normalized/capped by existing command text rules): `/store <ext_uid> <namespace> <entry> get|delete` or `/store <ext_uid> <namespace> <entry> set [--rev <n>] <json...>`; delete accepts optional `--rev <n>` after the verb. `--rev` omitted means manager expectedRevision `-1` (unconditional latest); `--rev 0` create; `--rev N` CAS match. `set` value is the remaining argument text parsed as one strict JSON value (trailing data rejected); schema/cap errors are typed command errors. `get` returns record data in `Result.Data` and a toast message; `set`/`delete` return the record/deleted revision in `Data` and a toast message (`Result.Kind = toast`); errors never create rows and a generated-command failure never fails a committed reply.
- Extension manager executor resolves chat target from `Invocation.Meta.ChatID`/space wiring, opens chat session/transaction, loads active card definitions (active `universe_id` through W2 universe manager), and calls `Get`/`Set`/`Delete` inside that transaction. Unknown definition/namespace/record -> typed error; nothing written.

### 4.2 Routes/DTO names (`RegisterExtensionRoutes`)

All `AccessSession`; handler files `httpapi/extension_routes.go`, `extension_dto.go`, `extension_handlers.go`; mutations are command-only (no direct record write route).

| Method / path | Request | Response |
|---|---|---|
| `GET /chats/{id}/extensions` | `NoRequest` | `ChatExtensionsResponse{Definitions []json.RawMessage; Records []ExtensionRecordView}` |

- `ExtensionRecordView{ExtUID, Namespace, Entry string; Value json.RawMessage; Revision int64; CreatedAt, UpdatedAt int64}`.
- `Definitions`: active card's valid definitions in card order (malformed skipped; disabled definitions still returned for display metadata) as raw JSON envelopes; `Records`: all stored records for the chat sorted `(ext_uid, namespace, entry)`, including records whose definition is missing/removed (raw fallback display; not injected). Handler resolves active card via chat settings `universe_id` and W2 universe manager; read-only, side-effect free; never injects/executes card code.

## 5. E phase acceptance

- Definition validation: envelope/namespace/field/command/init strict unknown-field rejection; `ext_uid`/namespace regex + uniqueness; promptscope surface normalization (unknown rejects), schema subset validation (unknown keywords reject, type/properties/required/additionalProperties/items/enum/bounds checks), init namespace/entry/value validation, command target namespace check; universe hook wiring rejects invalid card writes; malformed stored definition skipped by reader.
- Store/CAS/caps: create (`expectedRevision 0`) + duplicate conflict with `current`; update match/mismatch conflict; unconditional upsert (`-1`) revision increment; delete match/unconditional/missing; schema-invalid/unknown namespace/malformed JSON no write; row/ext-row/ext-bytes/chat-row/chat-bytes caps rejected with 413 code and rollback leaving prior state intact; canonical value bytes; timestamps/revision; `Get`/`ListRecords` ordering; `ReadSnapshot` definition ordering + missing-definition raw records preserved/not rendered; disabled/surface-filtered behavior via scroll fixture.
- Lifecycle: `InitTx` seeds init records once/idempotent; `Clone` copies records/revisions/timestamps source untouched and no re-init; chat branch invokes extension clone within destination branch transaction; card edit preserves records by `ext_uid`; missing definition raw fallback via GET route; reader absent/nil snapshot omits contributor (W3 behavior).
- Commands: `/store` reserved (quick-reply validation rejects), parser grammar get/set/delete/`--rev`/strict JSON/caps/unknown target errors, result shapes/data, executor not_configured when unset, command execution after commit semantics owned by W5; route registration metadata + strict decode + docsgen metadata builds.
