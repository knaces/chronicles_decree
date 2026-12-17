# W2 libraries and content: frozen contracts

**Parent:** [w2-providers-content.md](w2-providers-content.md). **Design:** [libraries-sharing.md](../../server/docs/libraries-sharing.md), [defaults-seed.md](../../server/docs/defaults-seed.md), [prompting-lore.md](../../server/docs/prompting-lore.md).

## 1. Profile migration v2 tables (library share)

Frozen DDL (appended to profile tier migration 2 together with provider and UI-state tables):

```sql
CREATE TABLE universe (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  version TEXT NOT NULL DEFAULT '1.0',
  tags_json TEXT NOT NULL DEFAULT '[]',
  data_json TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE character_sheet (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  version TEXT NOT NULL DEFAULT '1.0',
  tags_json TEXT NOT NULL DEFAULT '[]',
  persona INTEGER NOT NULL DEFAULT 0 CHECK (persona IN (0, 1)),
  data_json TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE lorebook (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  home TEXT NOT NULL DEFAULT 'user' CHECK (home = 'user'),
  created_by TEXT NOT NULL DEFAULT '',
  version TEXT NOT NULL DEFAULT '1.0',
  tags_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE lorebook_entry (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES lorebook(id) ON DELETE CASCADE,
  entry_key TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  spec_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  UNIQUE (book_id, entry_key)
);
CREATE INDEX idx_lorebook_entry_book ON lorebook_entry(book_id, position);

CREATE TABLE promptbook_entry (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  placement TEXT NOT NULL,
  text TEXT NOT NULL,
  scope_json TEXT NOT NULL DEFAULT '[]',
  created_by TEXT NOT NULL DEFAULT '',
  version TEXT NOT NULL DEFAULT '1.0',
  tags_json TEXT NOT NULL DEFAULT '[]',
  fingerprint TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE quick_reply (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  shortcut TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  position REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX idx_quick_reply_shortcut ON quick_reply(lower(shortcut)) WHERE shortcut <> '';
```

- Home mapping: universe card embedded lorebook entries = `G2`; character sheet entries = `G5`; profile `lorebook` rows = `G4`; chat books = `G1` owned by W4. Each entity manager is sole writer of its table(s); `lorebook` writes `lorebook` + `lorebook_entry` (cascade delete).
- Universe/character card content (instructions, scenarios/greetings, cast rows, regex, extension definitions, embedded lorebook entries, character entries) lives in validated typed structs serialized into `data_json`; fingerprint is `identity.Fingerprint` of canonical content without volatile fields (timestamps/revision/id/display-only metadata). `name` is canonical identity name; `display_name` is the stripped display name.

## 2. `identity` package (single name/version owner)

Restore behavior from the legacy reference `identity.go` and `identity_test.go` with `apperr` errors; no legacy `ErrValidation` wrapper.

```go
func DateCode(t time.Time) string // base36((YY*366)+dayOfYear) UTC, width 3
func Prefix(t time.Time) string
func Canonical(code, display string) string // "<code>_<display>", empty code -> display
func EnsureCanonical(now time.Time, name string) (canonical, display string)
func KeepCode(code string, now time.Time) string
func HasPrefix(name string) bool // ^[0-9@A-Z]{3,4}_
func PrefixOf(name string) string; func CodeOf(name string) string; func DisplayName(name string) string
func CreatedAt(name string) (time.Time, bool)
func ValidateDisplay(name string) error // non-empty, not prefix-like -> apperr.Validation
func Allocate(code, display string, taken func(string) bool) (string, error) // code, then code+slot over "0123456789@ABCDEFGHIJKLMNOPQRSTUVWXYZ"; exhausted -> apperr.Conflict
func CompareVersions(a, b string) (cmp int, ok bool) // dotted numeric, optional leading v/V
func CanUpgrade(incomingCreator, incomingVersion, existingCreator, existingVersion string) bool // same non-empty trimmed creator and strict numeric increase
func NextVersion(version string) (string, bool)
func Fingerprint(v any) (string, error); func Same(a, b any) (bool, error)
```

- Create stamps today's `Prefix(now)` on a display name; update keeps the stored code and validates the incoming display name; copies/imports allocate per contract; promptbook/lorebook names use `library.Unique(base, exists)` = `"base (2)"`, `"base (3)"`, ...; universes/characters use `identity.Allocate`.
- Version required non-empty dotted numeric or `""` normalized to `"1.0"`; `CanUpgrade` requires creator match and strictly higher version; unknown/unparsable incoming version never upgrades.

## 3. `library` primitives and `catalog` orchestration

```go
// library (pure primitives; no entity imports)
type Mode string // skip | overwrite | copy
type Action string // added | updated | overwritten | renamed | skipped | duplicate
type Decision struct { Action Action; Name string }
func ParseMode(raw string) (Mode, error)
func Resolve(exists, same, upgrade bool, mode Mode, copyCandidate func() (string, error)) (Decision, error)
type Tally struct { Added, Updated, Overwritten, Renamed, Skipped, Duplicate int }
func (t *Tally) Add(a Action); func (t Tally) Imported() int
func Unique(base string, exists func(string) bool) string
```

Decision order (one contract for every kind/importer): missing -> `added`; identical fingerprint -> `duplicate`; same creator + newer version -> `updated` (even in skip mode); else `skip` -> `skipped`, `copy` -> `renamed` via candidate allocator, `overwrite` -> `overwritten`.

- **`catalog.Service` (per-profile orchestration):** wraps the profile entity managers plus template catalog; owns cross-entity import decision orchestration, template list/import, JSON bundle and tar.zst export/import. All items in one request are decoded/validated before any write; writes run in one storage transaction per request (all-or-nothing); a runtime failure rolls back and reports no items applied. Importers produce entity shapes and delegate decision + write to the owning manager inside the shared tx. Results include unresolved references reported (e.g., referenced extensions/lorebook names) without silent defaults.
- **Template catalogs:** `server/defaults/universes/*.json` and `server/defaults/characters/*.json` (optional directories; absent = empty catalog). Each file is one entity object with unknown fields rejected and validated using the same entity input validator. Loader validates every present file at startup and fails naming file/key; template kinds are `universe` and `character`. Template list reports canonical name/display/kind/imported state against the profile managers; import uses the decision contract. Initial shipped cards (15 universes, 8 characters) are converted from the legacy default cards into this strict shape (flat fields -> `data`, `first_messages` -> `greetings`, legacy regex sections -> request/response, lorebook map -> entry array, character `keyword`/flat entries -> `keywords`/`data`); legacy template placeholders and raw legacy shapes are not loaded.

### Validation ports for W3 helpers

W2 must not duplicate W3 rule tables/defaults. Envelope fields decode strictly (unknown JSON fields rejected). Semantic wire formats validate through injectable hooks in W2 managers, set at integration when W3 packages land:

```go
// universe: InstructionSet/Scenario scope via promptscope.Set; card regex rules via regex.ValidateRuleSet
// character/lorebook: lore entry spec via lore.ValidateSpec/Normalize (stores normalized JSON when available)
// promptbook: scope set via promptscope; placement validated against W3 placement vocabulary
// quickreply: commands.ValidateShortcut / Reserved
```

Until wired, hooks default to structural validation only: JSON object/array shape, required strings non-blank, unique names within card, known enum-free fields; no invented local copies of W3 default values. Integration replaces the hooks with W3 helpers without changing stored shapes. W2 exports read models (below) so W3 consumes entities without reaching tables.

## 4. Entity managers and read interfaces

Common CRUD contract for every entity manager: strict envelope validation, canonical identity allocation on create, CAS revision on update/delete, notify publish `library.changed` with kind/id after commit (via `space.Notify`), list sorted by canonical name; missing -> `apperr.NotFound`; stale revision -> `apperr.Conflict` with current entity.

```go
// universe
type Manager struct { ... }
func New(db *storage.DB, clock func() time.Time, hooks Hooks) *Manager
type Card struct { ID, Name, DisplayName, CreatedBy, Version string; Tags []string; Data CardData; Fingerprint string; CreatedAt, UpdatedAt, Revision int64 }
type CardData struct {
    Note, Example, PartyExample string
    Instructions []InstructionSet; PostInstructions []InstructionSet
    Scenarios []Scenario
    Lorebook []LoreEntry           // embedded entries, home G2
    Regex json.RawMessage          // rule set JSON (W3 validates)
    Cast []CastRow                 // universe-local character rows: key, name, note, created_by, version, tags, personality, example, description, notes, entries, config
    Extensions []ExtensionDefinition // declarative JSON definitions (W4 consumes)
}
type InstructionSet struct { Name, Note, Instructions string; DefaultToggle, Required bool; Scope []string }
type Scenario struct { Name, Note, Instruction, PostInstruction, ImageStyle string; Scope []string; Greetings []string }
type LoreEntry struct { Key string; Position int; Spec json.RawMessage }
func (m *Manager) Create(ctx, in CardInput) (Card, error)
func (m *Manager) Get(ctx, id string) (Card, error)
func (m *Manager) GetByName(ctx, name string) (Card, error)
func (m *Manager) List(ctx) ([]Card, error)
func (m *Manager) Update(ctx, id string, expectedRevision int64, in CardInput) (Card, error)
func (m *Manager) Delete(ctx, id string, expectedRevision int64) error
func (m *Manager) CardLoreEntries(ctx, id string) ([]LoreEntryView, error) // home G2, ordered position then key, stable numeric IDs

// character
type Sheet struct { ID, Name, DisplayName, CreatedBy, Version string; Tags []string; Persona bool; Data SheetData; Fingerprint string; CreatedAt, UpdatedAt, Revision int64 }
type SheetData struct { Description Entry; Notes Entry; Entries []LoreEntry; Personality, Example string; Config map[string]any }
type Entry struct { Content string; Keywords []string; ... } // content + trigger shape passed to W3 lore normalizer; W2 stores JSON per W3 hook
func (m *Manager) Create/Get/GetByName/List/Update/Delete(...)
func (m *Manager) SheetLoreEntries(ctx, id string) ([]LoreEntryView, error) // home G5

// lorebook
type Book struct { ID, Name, Home string; CreatedBy, Version string; Tags []string; CreatedAt, UpdatedAt, Revision int64 }
type EntryRecord struct { ID, BookID, Key string; Position int; Spec json.RawMessage; CreatedAt, UpdatedAt, Revision int64 }
func (m *Manager) CreateBook/GetBook/ListBooks/UpdateBook/DeleteBook(...)
func (m *Manager) ListEntries(ctx, bookID string) ([]EntryRecord, error)
func (m *Manager) CreateEntry/UpdateEntry/DeleteEntry(...)
func (m *Manager) ReorderEntries(ctx, bookID string, ids []string, expectedRevision int64) ([]EntryRecord, error)

// promptbook
type Entry struct { ID, Name, Placement, Text, CreatedBy, Version string; Scope []string; Tags []string; Fingerprint string; CreatedAt, UpdatedAt, Revision int64 }
func (m *Manager) Create/Get/List/Update/Delete(...)
func (m *Manager) Resolve(ctx, ids []string) ([]Entry, error) // preserves requested order, skips missing? returns error for missing per caller; used by W3 refs

// quickreply
type QuickReply struct { ID, Name, Shortcut, Text, Category string; Position float64; CreatedAt, UpdatedAt, Revision int64 }
func (m *Manager) List(ctx) ([]QuickReply, error) // position, name
func (m *Manager) Create/Get/Update/Delete(...)
func (m *Manager) Reorder(ctx, ids []string) ([]QuickReply, error) // listed ids first in order, unlisted keep relative order after
```

Shared lore entry read view for W3 (book/homes):
```go
type LoreEntryView struct { ID int64; Home string /* G1..G5 */; BookID, BookName, Key string; Position int; Spec json.RawMessage }
```
Universe/character/lorebook managers each expose `LoreEntries(ctx) ([]LoreEntryView, error)` for their homes; W4 exposes chat `G1` later; W3 combines per precedence `G1 -> G2 -> G4 -> G5`.

- Universe card content can never embed promptbook refs (no promptbook field in `CardData`; unknown field rejected).
- Deleting an entity deletes owned scoped rows and media/assets in one owning operation; media assets are W5 seam (entity-media manager), so W2 delete calls an optional `AssetCleaner` hook when wired.

## 5. `bundle` and `sharing`

```go
// bundle (JSON envelope)
type JSONBundle struct { Format string `json:"format"`; Version int `json:"version"`; Kind string `json:"kind"`; Items []json.RawMessage `json:"items"` }
const JSONFormat = "chronicles-decree"; const JSONVersion = 1 // kinds: universe|character|promptbook|lorebook
func EncodeJSON(kind string, items []json.RawMessage) (JSONBundle, error)
func DecodeJSON(raw []byte, expectKind string) (JSONBundle, error) // strict, validates kind/version/items and inner unknown fields via entity validators before write

// tar.zst archive (oracle: legacy bundle.go + tests)
type Manifest struct { Format string; Version int; Kind, Name, ExportedAt, AppVersion string; Files []ManifestFile }
type ManifestFile struct { Path string; Size int64; SHA256 string }
type File struct { Path string; Data []byte; Mode os.FileMode }
type Limits struct { MaxEntries int; MaxTotalBytes, MaxFileBytes int64; MaxPathLen int }
func DefaultLimits() Limits // 4096 entries, 256 MiB total, 64 MiB/file, 300 path, matching legacy oracle
func Write(w io.Writer, manifest Manifest, files []File) error // deterministic sorted entries, sha256 manifest, manifest "bundle.json", version 3
func Read(r io.Reader, limits Limits) (Manifest, []File, error) // rejects traversal/absolute/duplicates/symlink/special/oversize/mismatched checksum
```

- Bundles never include secrets/credentials or API rows; export encodes entity JSON + references only. Tar.zst supports `universe|character` with one root folder per entity; asset files are passed through an optional media port (W5 entity-media manager) and never written to a second store. Without media wiring, asset-bearing archives fail explicit `not_configured` while JSON-only entity archives work.
- Shared folders: `sharing.Manager` roots at `<data>/shared` (read-only exchange listing for all accounts) and `<data>/users/<id>/shared` (profile); lists/reads only regular files with allowed extensions `.json`, `.md`, `.txt`, `.zst`, size cap (e.g. 64 MiB), no symlinks/traversal, no watcher/auto-import/export.

## 6. Routes (`httpapi/library_routes.go`)

All session access; strict decode; IDs are opaque server ids; delete bodies carry `expected_revision`.

| Method / path | Request | Response |
|---|---|---|
| `GET /library/templates` | `NoRequest` | `{universes:[{name,display_name,imported}], characters:[{name,display_name,imported}], warnings:[]string}` |
| `POST /library/templates/import` | `{universes:[], characters:[], mode}` | `{tally:Tally, unresolved:[]string, warnings:[]string}` |
| `GET /universes`, `POST /universes` | `NoRequest` / `CardInput` | `{universes:[Card]}` / `{universe:Card}` |
| `GET/PUT/DELETE /universes/{id}` | `NoRequest` / `{expected_revision, ...CardInput}` / `{expected_revision}` | `{universe:Card}` / `{universe:Card}` / `Empty` |
| `GET /characters`, `POST /characters` | `NoRequest` / `SheetInput` | `{characters:[Sheet]}` / `{character:Sheet}` |
| `GET/PUT/DELETE /characters/{id}` | same pattern | same pattern |
| `GET /lorebooks`, `POST /lorebooks` | `NoRequest` / `{name, created_by?, version?, tags?}` | `{lorebooks:[Book]}` / `{lorebook:Book}` |
| `GET/PUT/DELETE /lorebooks/{id}` | `NoRequest` / `{expected_revision, ...}` / `{expected_revision}` | `{lorebook:Book, entries:[EntryRecord]}` / `{lorebook:Book}` / `Empty` |
| `GET/POST /lorebooks/{id}/entries` | `NoRequest` / `{key, position?, spec}` | `{entries:[EntryRecord]}` / `{entry:EntryRecord}` |
| `PUT/DELETE /lorebooks/{id}/entries/{entryId}` | `{expected_revision, key?, position?, spec?}` / `{expected_revision}` | `{entry:EntryRecord}` / `Empty` |
| `GET /promptbook`, `POST /promptbook` | `NoRequest` / `{name, placement, text, scope?, created_by?, version?, tags?}` | `{entries:[Entry]}` / `{entry:Entry}` |
| `GET/PUT/DELETE /promptbook/{id}` | `NoRequest` / `{expected_revision, ...}` / `{expected_revision}` | `{entry:Entry}` / `{entry:Entry}` / `Empty` |
| `GET /quick-replies`, `POST /quick-replies` | `NoRequest` / `{name, text, shortcut?, category?}` | `{entries:[QuickReply]}` / `{entry:QuickReply}` |
| `PUT/DELETE /quick-replies/{id}` | `{expected_revision, ...}` / `{expected_revision}` | `{entry:QuickReply}` / `Empty` |
| `POST /quick-replies/reorder` | `{ids:[]string}` | `{entries:[QuickReply]}` |
| `GET /bundles/export/{kind}/{id}` | `NoRequest` | JSON bundle (application/json body via handler) |
| `GET /bundles/archive/{kind}/{id}` | `NoRequest` | tar.zst raw bytes (stream route; universe/character only) |
| `POST /bundles/import` | `{mode, bundle:JSONBundle}` | `{tally:Tally, results:[{index,action,name,id?,error?}], unresolved:[]string}` |
| `POST /bundles/import-archive` | raw tar.zst body (`?mode=`) | same result |
| `GET /shared-files` | `NoRequest` (`?root=public|profile`) | `{files:[{name,size,modified_at}]}` |
| `GET /shared-files/{name}` | `NoRequest` (`?root=`) | raw bytes (stream route) |

- Route handlers call `library.Manager`/entity managers only; no storage access. Raw bundle/archive routes are documented http-api exceptions using `Call.Request` body capped by `http.max_body_bytes` and explicit content/mode checks.
- Quick reply reserved-shortcut validation uses W3 `commands` hook at integration; shortcut unique case-insensitively enforced in tx and unique index; empty shortcut allowed on many replies.

## 7. Acceptance tests

- Identity: datecode pinned vectors (UTC/local boundary), canonical/display/strip validation, slot allocation exhaustion/order, version compare/next/upgrade matrix (creator mismatch, non-numeric, strict increase), fingerprint canonical map order/no volatile fields.
- Import decision: all modes/action precedence, duplicate never copied, newer same-creator upgrades even in skip, atomic rollback on failing item (nothing applied), unknown fields rejected before write, prompts/unknown kind errors.
- Entities: CRUD CAS conflict returns current; name uniqueness collision; create stamps code/update keeps code; promptbook has no card ref and universe rejects promptbook field; lorebooks cascade entry delete and reject duplicate entry_key; quick reply shortcut uniqueness case-insensitive and reorder keeps unlisted relative order; list deterministic; fingerprint equals duplicate import detection.
- Bundles: JSON strict decode/roundtrip; tar.zst deterministic bytes, manifest sha256/size verification, traversal/absolute/duplicate/symlink/oversize/checksum-mismatch rejected before extraction; JSON-only universe/character/promptbook/lorebook export/import via decision contract; asset archive without media wiring returns explicit not_configured.
- Sharing: extension allowlist, size cap, traversal/symlink rejected, roots isolated.
- Templates: absent dirs empty; malformed file fails startup naming file/key; list imported state; import decision contract.
- Routes (integration): strict body decode, 404/409 envelopes, docsgen route shapes.
