# Per-UI state store (D-172)

**Status:** APPROVED (integration lock 2026-12-11; see [ui-integration-lock.md](ui-integration-lock.md) I-17..I-21). No source, migration, dependency, or data change is authorized by this page until the gate in section 20 is signed.

**Session:** rework of P1 of [ui-refactor-roadmap.md](ui-refactor-roadmap.md) after the P1 review. **Supersedes:** [ui-host.md](ui-host.md) section 8 (whole section), its section 12.1-12.4, and the `uistate` file lists in its section 13; [ui-foundation.md](ui-foundation.md) R-1/R-2 (and R-3/R-4/R-5, section 5.1, F-18/F-18a, 6.1, 7.2, 14); [ui-editor-shell.md](ui-editor-shell.md) 5.5 (row address and conflict token only); [ui-remaining-surfaces.md](ui-remaining-surfaces.md) D-15/D-16, 8.4/8.5, R-2/R-14/R-22/R-23; [ui-design-spec.md](ui-design-spec.md) 0.3's state block, 0.4 `PerUIStateClient`, 5.1 `PerUIState`.

**Owns:** the durable per-profile per-UI UX-state store: identity, address, schema, catalog, write/read paths, caps, retention, client contract, migration, cutover relabel.

**Does not own:** how a UI folder is served (P1 6), the internal router (P1 7), popout windows (P1 9), version handshake (P1 10), which components write which row (P2/P3/P4/P5), delivery and cutover execution (P6).

---

## 1. Why this is a redesign, not a port

The first P1 draft collapsed two dimensions into one column and then paid for it everywhere else.

| Defect in the superseded design | Cause | Fix here |
|---|---|---|
| `namespace` meant "which UI folder" and also "which concern" | one column, two meanings | `ui_id` is the UI folder; `namespace` is the concern group (S-02) |
| Chat cleanup needed key parsing | the chat id was embedded in `entry_key` (`chat.<id>.scroll`) | `scope` column, `DeleteScope` across every UI (S-05) |
| A one-field change rewrote a whole JSON blob | per-entry `value` PUT only | merge patch applied by `json_patch` in the write transaction (S-08) |
| A bulk write endpoint had no consumer | speculative import path | no bulk write; batch read only (S-09) |
| An invented "200 per turn" retention cap | a paging default was reused as policy | no time- or count-based retention at all (S-11) |
| Client shape was unspecified (merged vs per-row, hydration, mirror, retry) | left to P2 | one `zustand` store per row, `skipHydration` + explicit rehydrate, per-row mirror and retry (S-14..S-17) |
| `user.config.ui` / `user.config.layout` migration and Lit compatibility undefined per row | migration described as prose | exact row mapping and a one-time marker (S-18) |
| The `react -> default` folder rename orphaned rows | rename treated as a folder operation only | `Relabel` primitive + a P6 cutover migration that calls it (S-19) |
| Caps were a per-namespace matrix plus `maxNamespaces` | caps mirrored the old column layout | one row cap and one byte cap per UI, plus the profile total (S-10) |

## 2. Decisions (the gate)

| ID | Decision |
|---|---|
| S-01 | **Identity.** `ui_id` is the static host's theme segment and nothing else: validated with the single theme grammar (`themeid.Valid` / `themeid.Reserved`) that `httpapi/static.go` also uses. No store-specific regex, no second reserved list, no folder-existence check. |
| S-02 | **Address.** Primary key `(ui_id, namespace, key, scope)`. `ui_id` = UI folder; `namespace` = concern group; `key` = the specific record; `scope` = `ui` or `<kind>:<id>`. Two UIs may use the same `namespace`/`key` without collision. |
| S-03 | **Profile isolation is the file.** `users/<id>/profile.db` is the boundary; no profile column, no account id in the address. |
| S-04 | **Schema.** Typed envelope columns (`revision`, `schema_version`, `updated_at`, `bytes`) plus an opaque JSON `value TEXT CHECK (json_valid(value))`. No typed columns per namespace. `WITHOUT ROWID`, two secondary indexes, one v21 migration. The migration proves JSON1 (`json_valid`) and one `json_patch` write test on the actual `modernc.org/sqlite v1.62.0` build runs before any phase relies on merge patches (I-21). |
| S-05 | **Scope is the cleanup key.** `DeleteScope('chat:<id>')` deletes every UI's rows for that entity in one profile write transaction opened by the chat-deletion path; the delete runs before the chat file is removed (section 11). Keys can never encode an entity id: the key grammar excludes `:`. |
| S-06 | **Catalog is documentation plus client code.** A first-party catalog is specified here; third-party UIs are free-form inside the key syntax and caps. The server has no list of concern names. |
| S-07 | **Reads are pure.** No `GET` creates a row. Missing row = `404` on the single route, omitted from batch/index; the UI supplies defaults. |
| S-08 | **Write path.** `PUT` one row with a `revision` compare token: `0` = expect absent, match = write at `revision+1`, mismatch = `409 ui_state_conflict` with `current`. `overwrite` bypasses the compare. Optional RFC 7396 merge patch (`json_patch`) applies inside the same statement, so one changed field is one scalar update. |
| S-09 | **Bulk endpoints.** Batch read is kept for boot and chat switch. Bulk write is deleted (no consumer). Row, namespace and UI delete are kept; no cross-row transaction route. |
| S-10 | **Caps.** `rowsPerUI = 65536`, `bytesPerUI = 8 MiB`, `bytesPerProfile = 64 MiB`. No per-namespace matrix, no `maxUis`. Checked after the mutation inside the write transaction; a rejected write rolls back. Advertised as `limits` on every read. |
| S-11 | **Retention.** Entity-scope deletion only. No time-based and no count-based expiry. UI folder removal retains rows (re-adoption); reset is explicit (`DELETE /ui-state/{ui}`); profile deletion is file deletion. |
| S-12 | **Client contract.** Transport (`UIStateClient`) is framework-free; state is one `zustand/vanilla` store per row, `persist` over a one-row adapter with `skipHydration` and an explicit `rehydrate()` before first paint. No merged store, no third-party sync middleware on durable rows. |
| S-13 | **Sync.** Per-UI `BroadcastChannel` `chronicles-decree.<ui>`, message `UI_STATE_CHANGED {uiId, namespace, key, scope, revision, sourceId}`; the receiver re-reads that one row and never trusts the body. |
| S-14 | **Conflicts.** Per-row single-flight write, 300 ms debounce, deep-equal skip, flush on unload/route/popout close. `409` on a patch re-reads, re-applies and retries up to 3 times; `409` on a full value surfaces to the user with reload/overwrite; a retry-exhausted patch keeps the local value and marks the row stale. |
| S-15 | **Offline mirror.** One localStorage key per row, stamped with `profileName`, `revision` and `pending`; synchronous read before paint; a pending row wins at boot until its write resolves; a non-matching profile stamp drops the key. Mirror failure (quota) is non-fatal. |
| S-16 | **No cross-UI access from a client.** `ui_id` is bound once from the document's first path segment; the transport takes it from that binding and no component may pass one. This is an isolation contract, not a security boundary (same profile, same trust). |
| S-17 | **Folder rename = new `ui_id`.** Rename is never implicit and never aliased. `Relabel(from, to, overwrite)` is the one primitive that moves rows. |
| S-18 | **Versioning.** Per-row `schema_version`, client-owned, `>= 1`; the server stores and returns it, never interprets it. Profile `v21` is rewritten in place (nothing has shipped). Rollback is "delete the table"; v21 does not touch `user.config` (v23 deletes it at cutover, I-19). |
| S-19 | **Cutover.** P6 appends profile `v23`, **after** `v22` (editor `updated_at`), which calls the same `Relabel` primitive: `default -> classic`, then `react -> default`, then deletes `user.config.ui`/`layout`. No manual step, no orphaned state, no alias. |
| S-20 | **Owner chain.** `storage` writes SQL; `uistate.Manager` owns syntax, revision, caps, and cleanup; `httpapi` decodes; `space` wires. Nothing imports `httpapi`; `uistate` never imports `httpapi` either. |

## 3. Identity (`ui_id`)

- The value is the folder segment the static host serves: `/<ui_id>/...`. It is the only identifier the store has and the only one a UI may claim.
- Grammar: one owner, `server/src/themeid` (new leaf package). `httpapi/static.go` and `uistate` both call it. The P1 draft put the regex and the reserved list inside `static.go`; that file does not exist yet, so this plan introduces the package and [ui-host.md](ui-host.md) 6.1 imports it instead of restating the rule.
- `themeid.Valid(string) bool` enforces `^[a-z0-9][a-z0-9_-]{0,31}$`; `themeid.Reserved(string) bool` consults the one `reservedSegments` set; `themeid.ReservedSegments() []string` returns a copy for the docsgen test that every registered route starts with a reserved segment.
- The store **does** reject ids in `themeid.Reserved` (the route-name set: `healthz`, `ui-state`, ...), because such a folder could never be served, and **does not** check folder existence.
- `default` and `classic` are project-reserved names, not invalid ids: both are fully servable and both may own rows. `reservedSegments` is about route names only; [ui-host.md](ui-host.md) 11's "reserved ids" row says so.
- The 32-character theme bound applies **only** to `ui_id`. Namespace, key and scope have their own rules in section 4 and are not shortened to fit a theme id.
- With no uninstall path, a row may exist for a folder that is absent. That is intentional: dropping the folder back in re-adopts its state. `DELETE /ui-state/{ui}` is the explicit reset.

## 4. Address and syntax

```text
(ui_id, namespace, key, scope)
```

| Part | Grammar | Notes |
|---|---|---|
| `ui_id` | `themeid.Valid`, `!themeid.Reserved` | 1-32 chars, the static host segment |
| `namespace` | `^[a-z][a-z0-9_-]{0,47}$` | concern group; 48 chars; no dot (keeps it an unambiguous URL segment) |
| `key` | `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` | the record under the namespace; 64 chars; dots allowed for grouping; mixed case allowed; **no `:`** so an entity id cannot hide in a key |
| `scope` | `ui` or `^[a-z][a-z0-9]{0,15}:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` | `ui` = profile-wide row; `kind:id` = entity-scoped row (`chat:12`); 96 chars total |

- The rules live in `uistate.ValidateUIID/ValidateNamespace/ValidateKey/ValidateScope`. Each is a compiled regexp, table-tested, and the only place the store knows syntax.
- `:` is banned from namespace and key on purpose: entity ownership must be a column, never a naming convention. The old plan's `chat.<id>.scroll` key cannot be expressed here, which is the point.
- Case: `ui_id` and `namespace` are lowercase (folder/URL identifiers); `key` is case-sensitive and may be mixed-case because it is a DB composite-key component, not a filename; equality stays byte-exact.
- `ui` is the only scope the server understands semantically (it means "not entity-scoped"). `kind` is opaque: the server indexes and deletes scope strings, it never enumerates kinds.
- Address equality is byte equality; no normalization, no Unicode folding.

## 5. Schema (`profile.db`, migration v21)

```sql
CREATE TABLE IF NOT EXISTS ui_state (
  ui_id          TEXT    NOT NULL,
  namespace      TEXT    NOT NULL,
  key            TEXT    NOT NULL,
  scope          TEXT    NOT NULL,
  revision       INTEGER NOT NULL,
  schema_version INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  bytes          INTEGER NOT NULL,
  value          TEXT    NOT NULL CHECK (json_valid(value)),
  PRIMARY KEY (ui_id, namespace, key, scope)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_ui_state_scope    ON ui_state (scope);
CREATE INDEX IF NOT EXISTS idx_ui_state_ui_scope ON ui_state (ui_id, scope);
```

- **Typed columns vs JSON.** The envelope is typed because the server enforces it: `revision` is the compare token, `bytes` is the cap counter, `updated_at` is display-only, `schema_version` is client-owned bookkeeping. The `value` is JSON because every UI defines its own shape; typing it per namespace would put concern names and UI schemas in Go and make a third-party UI impossible. JSON1 is used where it earns it: `json_valid` on write, `json_patch` for merges, `json_type` for the object guard. No `json_extract` queries exist because nothing reads inside a value.
- **Address order.** `(ui_id, namespace, key, scope)` clusters a UI's rows contiguously, so a boot read, an index, and a UI reset are prefix scans. `WITHOUT ROWID` removes the redundant rowid copy for a table whose only access path is the address.
- **Two indexes, two jobs.** `idx_ui_state_scope` serves cross-UI `DeleteScope` (scope is the leading column, `ui_id` is not known in advance). `idx_ui_state_ui_scope` serves the scoped boot read and the per-UI index without scanning every other chat's rows.
- **No `CHECK` on syntax.** Regexes in DDL would be a second grammar; Go validates before the transaction and the DDL stays about data integrity.
- **`bytes`** is computed in SQL as `length(CAST(? AS BLOB))`, never trusted from the client, so a UTF-8 value cannot under-report.
- **`updated_at`** is Unix seconds, matching the rest of the profile tier; it is never a compare token.
- **Why not `WITHOUT ROWID` + a separate `body` table:** a two-table shape buys nothing; rows are small apart from `theme` and SQLite already stores overflow pages.
- **Fresh profiles** get the table from the same migration, not from `profileStatements`: one DDL site, exactly like `quick_reply` (`storage/migrations.go` pattern).

Migration body: the DDL above plus a `SELECT json_valid('{}')` probe. A driver built without JSON1 fails the migration loudly at open time instead of failing the first merge write. Because RFC 7396 merges are applied by `json_patch` inside the `UPDATE`, one write test executes a `json_patch` against the real `modernc.org/sqlite v1.62.0` build before any phase relies on the patch path; a failure there sends the patch design back for rework instead of being discovered at runtime (I-21).

## 6. Catalog (first-party, documented not enforced)

Addresses, not shapes, are contractual here. Value shapes are owned by the consumer plans; this table fixes who writes each row and what cleans it up.

| `namespace` | `key` | `scope` | Value (consumer-owned) | Writer | Boot read | Cleanup |
|---|---|---|---|---|---|---|
| `theme` | `active` | `ui` | `{activeId, themes:[{id,name,config,updatedAt}]}`: at most 12 items, `activeId` names one of them, `config` is a full `UiConfig`, `updatedAt` display-only ([ui-editor-shell.md](ui-editor-shell.md) A-11) | Appearance save | boot batch (mirror first, pre-paint) | UI reset |
| `layout` | `shell` | `ui` | `{lastClass, xl?, wide?, laptop?, compact?, overlay?}`, each class `{left,right,lastExpanded?}` ([ui-foundation.md](ui-foundation.md) 7.2) | layout store | boot batch | UI reset |
| `tabs` | `rails` | `ui` | rail order, active tab, pinned ids | `TabRegistry` | boot batch | UI reset |
| `windows` | `registry` | `ui` | open set and host per surface (no z-order) | `WindowManager` | boot batch | UI reset |
| `windows` | `<surfaceKey>` | `ui` | in-app geometry and collapsed flag | that window | boot batch for open surfaces, else on mount | row delete when the surface leaves the catalog |
| `windows` | `popouts` | `ui` | browser-window geometry by popout key | popout manager (master only) | lazy, on popout open | UI reset |
| `surfaces` | `<surfaceKey>` | `chat:<id>` or `ui` | selection, filters, search text, list/detail position, named-section collapse ([ui-remaining-surfaces.md](ui-remaining-surfaces.md) D-16) | the single live host | boot batch for the active scopes, else on mount | chat delete (`DeleteScope`) |
| `prefs` | `safeMode`, `dockCollapsed`, `imagesCollapsed`, `lastChatId`, `migration` | `ui` | scalar or small object (`migration` is preview-only; it leaves the catalog at cutover, I-18) | the owning module | boot batch | UI reset |

- **One writer per row.** If two independent surfaces would write one row often, they get two keys. The old `windows.<surfaceKey>` dotted keys are now `namespace=windows, key=<surfaceKey>`; there is no dotted-key convention left to argue about.
- **`prefs` holds UI preferences only.** Nothing that has a `user.config` owner is duplicated here; `confirm-before-stop`, compression fields, and chat/history settings stay in their domains.
- **Hot fields stay at the top level of the row object.** A merge patch replaces the value at each key it names, so a row like `{byClass:{wide:{left,right}}}` would need the whole `byClass` resent for one number. `layout/shell` therefore keys classes directly (`{wide:{left,right}}`), and every first-party row is shaped so a one-field change is a one-key patch. Consumer plans obey this when they define a shape.
- **Third-party UIs** choose any namespaces and keys inside the syntax and caps. Nothing in Go, SQL, or the routes names `theme`, `layout`, or `surfaces`; the store's tests use invented names too (`ns_alpha`, `k.1`) so a regression that hardcodes a concern name fails.
- **`prefs/migration`** is bookkeeping, not a preference: `{from:"user.config", at}` marks the one-time client migration in section 15. It lives in `prefs` because adding a seventh namespace for a single marker is worse.
- **`theme/active` is the named-theme envelope (I-03, [ui-editor-shell.md](ui-editor-shell.md) A-11).** `activeId` must name an item in `themes`; a dangling id falls back to the first item and then to the shipped defaults (named, not silent). Consumers read `themes[activeId].config`; a flat legacy `UiConfig` migrates to one item named "Default"; deleting the last or the active item is refused (P4A). The 12-item cap and the 20 KiB custom-CSS policy are UI-enforced per item, and the row `revision` stays the only compare token.

## 7. Write path

`PUT /ui-state/{ui}/{namespace}/{key}?scope=<scope>`

```json
{ "revision": 3, "schemaVersion": 1, "value": { "lastClass": "wide" } }
{ "revision": 3, "patch":  { "wide": { "left": 260, "right": 300 } } }
{ "revision": 0, "value": { ... } }
{ "overwrite": true, "value": { ... } }
```

- Exactly one of `value` / `patch`. `revision` is required unless `overwrite` is true. On a `value` write `schemaVersion` defaults to `1`; on a `patch` it defaults to the stored value (a patch never silently resets the shape version); an explicit value must be `>= 1`.
- **Compare token.** `revision: 0` means "expect absent": a matching row -> `409`; else insert at `revision = 1` -> `201`. `revision == stored` -> write at `revision + 1` -> `200`. Any other value, without `overwrite` -> `409 ui_state_conflict` carrying `{current: <row|null>}` so the client can merge without a second read. `overwrite` -> upsert, `revision + 1` (or `1` on insert), never a compare.
- **Value.** Any valid JSON (object, array, scalar). The server does not interpret it.
- **Patch.** RFC 7396 merge patch against the current value, which must be a JSON object; the patch must be an object. `json_patch(value, ?)` runs inside the `UPDATE`, so a one-field change never round-trips the document through Go. `null` in the patch deletes the key (RFC 7396), which is the only removal primitive a row offers. Arrays and scalars replace wholesale: a row holding an array is a full-value row, and the catalog keeps hot fields top-level so this rarely matters.
- **Object guard.** `json_patch` replaces the target when either side is not an object, so the manager asserts `json_type(value) = 'object'` and rejects a non-object patch or current value with `400`. Without that guard a merge could silently replace a row.
- **Atomicity and caps.** One `beginWrite` transaction: mutate, recompute `bytes`, then `COUNT(*)`/`SUM(bytes)` for `ui_id` and the profile. Over a cap -> `409 ui_state_limit {limit, cap, current}` and the transaction rolls back, so a rejected write changes nothing. A single row value that can never fit under `bytesPerUI` -> `413 ui_state_too_large {bytes, cap}`.
- **Body bound.** The PUT route wraps the body in `http.MaxBytesReader` sized `bytesPerUI + 4096`, so an oversized upload is `413` before JSON decoding instead of after.
- **No whole-namespace write.** There is no route that writes more than one row. Multi-row intent (reset) is a delete.
- **Responses.** `201`/`200` with the stored row (`value` included, `bytes` included). `400` for syntax, `404` for a patch against an absent row (`ui_state_missing`; a creator uses `value` with `revision: 0`).
- **Delete-then-create restarts `revision` at 1.** An in-flight writer holding `1` could match a re-created row. Accepted: deletes are explicit user actions that broadcast, and the window is milliseconds. No tombstone rows, because tombstones are retention by another name.

## 8. Read path

`POST /ui-state/read` (batch, the only value read for more than one row)

```json
{ "ui": "default",
  "scopes": ["ui", "chat:12"],
  "select": { "theme": [], "layout": [], "tabs": [], "windows": [], "surfaces": [], "prefs": [] } }
```

```json
{ "ui": "default",
  "limits": { "rowsPerUI": 65536, "bytesPerUI": 8388608, "bytesPerProfile": 67108864 },
  "rows": [
    { "namespace": "theme", "key": "active", "scope": "ui",
      "revision": 3, "schemaVersion": 1, "updatedAt": 1765000000, "bytes": 1840, "value": { } }
  ] }
```

- `select` maps namespace -> keys; `[]` means every key in that namespace for the given scopes. Omitted namespace = read nothing from it. `scopes` is required and bounded to 8 (`maxScopesPerRead`): boot sends `["ui", "chat:<id>"]`, a pinned window may add its own chat.
- Response is one flat `rows` array, not nested by namespace: one row in the array is exactly one client store, and `scope` disambiguates `surfaces/media` for two chats.
- Only present rows appear. An absent namespace or row is omitted, never an error. `limits` appears once per response.
- One SQL statement, one transaction-free read on the single connection; no N+1 and no per-namespace route.

`GET /ui-state/{ui}/{namespace}/{key}?scope=<scope>` is the hot single-row read: conflict re-read, `UI_STATE_CHANGED` follow-up, and a surface opening one row. `200` with the row, `404 ui_state_missing` when absent. This is one row by primary key, not a fan-out, so it does not reintroduce N+1.

`GET /ui-state/{ui}` is the index: metadata only, no values, optional `?scope=` and `?namespace=`, plus `usage: {rows, bytes}`. Consumer: export, storage display, and reset confirmation. It returns `404` never; an empty UI returns `rows: []`.

**Reads never write.** A new UI folder boots against zero rows and renders its defaults. Nothing is seeded server-side.

## 9. Endpoints (all in `MountApp`, literal patterns)

| Method | Pattern | Purpose | Consumer |
|---|---|---|---|
| `POST` | `/ui-state/read` | batch values for one UI and a bounded scope set | boot, chat switch |
| `GET` | `/ui-state/{ui}` | index + usage + limits | export, reset confirm, diagnostics |
| `GET` | `/ui-state/{ui}/{ns}/{key}` | one row | 409 re-read, `UI_STATE_CHANGED`, lazy surface |
| `PUT` | `/ui-state/{ui}/{ns}/{key}` | conditional write or merge patch | every writer |
| `DELETE` | `/ui-state/{ui}/{ns}/{key}` | one row | surface removed from the catalog |
| `DELETE` | `/ui-state/{ui}/{ns}` | namespace reset in one scope | "Restore shipped" for layout/theme |
| `DELETE` | `/ui-state/{ui}` | every row of one UI, all scopes | UI reset, uninstall |

- No bulk write, no scope-delete route, no relabel route. `DeleteScope` and `Relabel` are server-internal primitives called by chat deletion and the P6 migration; exposing them would let any UI rewrite another UI's rows for no consumer's benefit.
- `DELETE` routes are unsafe methods, so the existing same-origin guard applies. All routes register with literal patterns and typed request structs so docsgen picks them up.
- `scope` is a query parameter (not a path segment) so `chat:12` never has to survive path escaping and every route addresses a row the same way.
- 404 body code is `ui_state_missing`; 409 codes are `ui_state_conflict` and `ui_state_limit`; 413 is `ui_state_too_large`; syntax failures are ordinary `400` validation errors.

## 10. Caps

| Cap | Value | Why this value | Not borrowed from |
|---|---|---|---|
| `rowsPerUI` | 65,536 | the sanctioned growth is one row per surface per chat (13 surfaces x ~5,000 chats) plus a handful of UI rows; beyond that a UI is storing per-message records, which belong to the server domain that owns them | no paging `limit`, no `maxEntries` |
| `bytesPerUI` | 8 MiB | about 65,536 small rows or ~270 maximum-size theme rows; catches a UI that base64-encodes media into UX state | not a request-body cap, not a localStorage figure |
| `bytesPerProfile` | 64 MiB | exactly 8 UIs at their per-UI cap, then they share the pool, which answers "how many UIs" without a `maxUis` | not a tier size, not a backup limit |

- Caps are Go constants (`uistate.DefaultLimits`) advertised as `limits` on every read and index response. The client never hardcodes one; it also never needs a cap the server does not advertise.
- No per-namespace matrix and no per-entry cap. A single row is implicitly bounded by `bytesPerUI`; a separate "max entry bytes" would only decide where a failure lands, and the old design's 256 KiB figure was borrowed from a design-spec envelope, not measured.
- Why not application config: three abuse guards do not need runtime tuning, the build is pre-1.0, and the UI reads `limits` so a change is transparent. Removing the config keys also removes a strict-defaults edit and a startup wiring path for no capability the product needs.
- The counters are real: `rows` is a `COUNT(*)`, `bytes` is `SUM(bytes)` over `WHERE ui_id = ?`, run inside the write transaction.

## 11. Retention and cleanup

| Event | Action | Owner |
|---|---|---|
| Chat deleted | `DeleteScope("chat:<id>")` -> `DELETE FROM ui_state WHERE scope = ?` across every UI, in a **new** profile write transaction opened by the chat-deletion path before the chat file is removed (ordering and retry below) | `storage` (chat deletion path) |
| Character or other entity deleted | same primitive with `character:<id>`; wired only when a consumer stores that scope, no speculative call site today | `storage` |
| UI folder removed from the build | nothing; rows stay for re-adoption | none |
| User resets one UI | `DELETE /ui-state/{ui}` | `httpapi` -> `uistate` |
| User resets one namespace | `DELETE /ui-state/{ui}/{ns}?scope=` | `httpapi` -> `uistate` |
| Surface leaves the catalog | `DELETE` one row | the UI, once, on upgrade |
| Profile deleted | the profile folder is deleted; no row work exists | `space` |
| Time passes | nothing expires | none |

- **No transaction spans the two files.** `DeleteChat` (`storage/manager.go:163`) has no profile transaction today: it closes the chat handle and removes `Chat_<id>.db` plus its `-wal`/`-shm` under the manager lock. The scope delete is a separate `beginWrite` transaction on `profile.db`, not a join to an existing one (I-20).
- **Order.** (1) open the profile write transaction and delete `scope='chat:<id>'` rows; (2) commit; (3) close the chat handle; (4) remove the chat file and both sidecars. Rows go before the file because a chat file that outlives its rows is recoverable by retrying the deletion, while rows that outlive the file are orphans no path would ever delete.
- **Retry.** Every step is idempotent. A failed profile transaction aborts before the file is touched, so the next attempt re-runs both steps. A failed file removal after the commit leaves the rows already deleted; the retry re-runs the no-op scope delete and the removal. No branch may delete rows after the file is gone, and no branch may create a row keyed to an entity that no longer exists.
- **Test.** Delete one chat, then assert its `chat:<id>` rows are gone in two different `ui_id`s while another chat's rows are untouched.
- **No time-based and no count-based retention.** Per-turn and per-message state is session UI state in memory ([ui-remaining-surfaces.md](ui-remaining-surfaces.md) D-16); persisting it would need a retention rule with no natural basis (the retracted 200-row "cap" was exactly that).
- **No orphan GC and no re-adoption policy.** A row whose `ui_id` no folder serves is dead weight bounded by `bytesPerProfile`; it revives if the folder returns. The explicit reset is the only cleanup, which is honest about being a user action.
- **Scope cleanup is never key parsing.** Nothing reads a key to learn ownership; `scope` is the only ownership column.
- When the uninstall path ships (URL import plus delete-except-default), deleting the folder deletes its rows in the same transaction. That route does not exist today; this plan does not invent it.

## 12. Two-window write safety

- **One writer per row** is the invariant; the router splits rows rather than widening a conflict window (S-06). `windows/registry` is written by the window manager alone; `windows/<surfaceKey>` by that window alone; `surfaces/<surfaceKey>` by the single live host.
- **Local edit.** Component action -> `store.setState` (instant, reactive) -> registry marks the row dirty -> 300 ms per-row debounce -> `PUT` with the last known `revision`.
- **Single flight per row.** A newer edit supersedes a queued one; only one request per row is in flight. Flush on `pagehide`, `visibilitychange -> hidden`, route change, popout close, and UI switch (the P1 dirty guard runs first).
- **Remote edit.** `UI_STATE_CHANGED` -> the receiving window issues one `GET` for that row -> `setState`; a `404` resets the row to defaults and clears the mirror. Messages never carry values.
- **Concurrent edit of different fields.** Window B has a stale `revision`, so its patch `409`s; it re-reads, re-applies its patch to the fresh value, and writes at the new revision. Both edits survive because the patch names only the fields B changed. This is the guarantee the old whole-row PUT could not make.
- **Concurrent edit of the same field.** Same retry; the later write wins that field. Up to 3 attempts, then the local value stays, the row is marked stale, and the surface shows the marker (no toast). A full-value row (array or scalar) surfaces a conflict dialog instead of retrying, because re-applying a stale document would lose the other window's work.
- **`overwrite`** exists only behind an explicit user action ("replace what is there") and is never used by a debounce retry.
- **Z-order and focus are never persisted.** They are the two highest-frequency, lowest-value values in the app and would dominate the write log.

## 13. Client contract

### 13.1 Layers

| Layer | Module | What it is |
|---|---|---|
| Transport | `webui/app-react/src/host/ui-state-client.ts` | `read`, `get`, `put`, `patch`, `remove`, `resetNamespace`, `resetUI`, `index`; revision/409/debounce/retry; no React, no cache |
| Row store | `webui/app-react/src/host/ui-state-row.ts` | `createRowStore({uiId, namespace, key, scope})` -> a `zustand/vanilla` store + `persist` over the one-row mirror adapter, `skipHydration: true` |
| Mirror | `webui/app-react/src/host/ui-state-mirror.ts` | `createRowAdapter` -> `getItem/setItem/removeItem`, envelope `{profileName, revision, pending, savedAt}`, quota-safe |
| Catalog | `webui/app-react/src/host/ui-state-catalog.ts` | first-party addresses, `defaultsFor(namespace, key, scope)`, per-row `mergeRemote` |
| Boot | `webui/app-react/src/host/host-boot.ts` | hydration order, batch read, migration, sync wiring |

```ts
class UIStateClient {
  constructor(opts: { uiId: string; fetch?: typeof fetch });
  read(req: { scopes: string[]; select: Record<string, string[]> }): Promise<ReadResult>;
  get(namespace: string, key: string, scope?: string): Promise<Row | undefined>;
  put(namespace: string, key: string, row: PutRequest, scope?: string): Promise<Row>;
  remove(namespace: string, key: string, scope?: string): Promise<void>;
  resetNamespace(namespace: string, scope?: string): Promise<void>;
  resetUI(): Promise<void>;
  index(opts?: { scope?: string; namespace?: string }): Promise<IndexResult>;
}
```

- `uiId` is a constructor argument with one producer: `resolveUiId(location.pathname)` in `bootstrapHost`. No component, hook, or screen passes a UI id. That is how "a UI boots only its own rows" is enforced on the client.
- `put` implements the debounce/flush/retry state machine; its request carries either a full `value` or a `patch`, and screens never build a URL.

### 13.2 One store per row

- A row store is created lazily by the catalog on first use and kept for the document's lifetime. `theme/active` and `layout/shell` exist before first paint; `surfaces/<key>` is created when that surface first mounts.
- Why not one merged store: the row is the revision and conflict unit. A merged store would need a splitter adapter, would rewrite every row on a partial re-read, and would lose the per-row retry that section 12 depends on. A merged store was the first P1 draft's client shape and is rejected here.
- Why not one store per namespace: `windows` holds geometry rows with completely different write frequencies; a namespace store would re-serialize all of them for one drag.
- Components subscribe with `useRow(store, selector)`; no component calls `useState` with a copy of a persisted value.

### 13.3 Boot and hydration order

1. `GET /user` (profile name, plus the legacy `ui`/`layout` domains during the preview; v23 deletes them) in parallel with the `ui.json` metadata read.
2. `clearMirrorIfProfileChanged(profileName)`: one scan of `chronicles.ui-state.` keys; a mismatched `profileName` drops the key. Prevents custom CSS or layout leaking between accounts on one browser.
3. Create row stores for the boot catalog; `persist` is configured with `skipHydration`, so nothing has been read yet.
4. `rehydrate()` each store synchronously (localStorage is synchronous). Theme and layout values are in memory.
5. Apply the theme tokens from `theme/active` (or defaults) and set the document color scheme.
6. `createRoot().render()` and mount the router.
7. `POST /ui-state/read` resolves; per row: server value wins unless the mirror row is `pending`; `setState`; re-apply tokens if the theme row changed.
8. If `prefs/migration` is absent and this is a preview build (`/react/`), run the one-time migration (section 15). Post-cutover builds have no migration path.
9. Subscribe to the channel; publish `sourceId`.

- Hydration is explicit and ordered so no component renders a shipped default and then jumps to the stored value, which is the flash the `skipHydration` + `rehydrate` pair exists to prevent.
- A failed boot read keeps the mirror and marks rows `stale`; nothing blocks the mount, because a network failure must not turn a working offline UI into a broken one.

### 13.4 Mirror

- Key: `chronicles.ui-state.<uiId>.<namespace>.<key>.<scope>`; value `{profileName, revision, pending, savedAt, value}`. One key per row, because a single-blob mirror would need a read-modify-write of every row on every persist and would lose concurrent store updates.
- `pending: true` means the last write did not land. At boot a pending row keeps its local value and retries its write (with its own `revision`) before the next read merges.
- A server row newer than the mirror replaces it unless `pending`. A server `404` for a row the mirror holds at `revision > 0` means the row was reset server-side: the mirror is dropped and the store returns to defaults, unless `pending`.
- `QuotaExceededError` (or any storage failure) removes that key, logs once, and degrades the row to memory-only. Local storage is an offline convenience; the server is the source.
- The mirror is not a sync mechanism: no `storage` event listener, no cross-tab mirror watching. Cross-window changes arrive on the channel (section 14).

## 14. Cross-window sync

- Channel `chronicles-decree.<uiId>`; Lit keeps `chronicles-decree` untouched until P6, so the two never cross.
- `UI_STATE_CHANGED { uiId, namespace, key, scope, revision, sourceId }`; receiver filters its own `sourceId`, ignores scopes for chats it is not showing, and re-reads exactly that row.
- The body never carries a value: a message is a hint, the row is the truth. This is what keeps a merge patch, a reset, and an external edit indistinguishable from each other at the receiver, which is correct.
- Other P1 messages (`POPOUT_OPENED`, `POPOUT_CLOSED`, `POPOUT_CLOSE_REQUEST`, `APP_INTENT`, `DATA_CHANGED`) are unchanged and out of scope here.
- Forbidden: `zustand-sync-tabs`/`shared-zustand` on a durable row, a `storage` event bus, or a poll. An ephemeral, non-persisted slice may use a sync addon after a spike, as P5 allows; durable rows use the channel plus a re-read.

## 15. Migration from `user.config` (one-time, client-side, preview-only)

Runs only while React is served at `/react/` during the preview. The cutover removes it (section 16.3).

The server cannot do this mapping: it needs the shell class from the current window width and the shipped theme presets.

| Target row | Source | Mapping |
|---|---|---|
| `theme/active` | `user.config.ui` (`UiConfig` wire shape) | `{activeId: "default", themes: [{id: "default", name: "Default", config: <mapped UiConfig>, updatedAt}]}`: exactly one item (well under the 12-item cap); palettes seeded per [ui-foundation.md](ui-foundation.md) 6.1; `customCss` kept and re-capped at 20 KiB |
| `layout/shell` | `user.config.layout` | `partyWidth -> <first-run class>.left`, `activityWidth -> <class>.right`, clamped to the class bounds; `promptHeight` dropped ([ui-foundation.md](ui-foundation.md) 7.2) |
| `prefs/imagesCollapsed` | `user.config.layout.imagesCollapsed` | boolean |
| `prefs/lastChatId` | legacy `localStorage` key `chronicles.lastChat` | number, if parsable |
| `prefs/migration` | none | `{from: "user.config", at}`, written last |

- Each write uses `revision: 0`, so a retry after a partial failure is a `409` read-back, not a duplicate. The marker is written last, so a crash mid-migration simply re-runs it next boot.
- Idempotent by construction: an existing target row is never overwritten by the migration.
- **Preview-only.** The migration code, the `prefs/migration` row, and the `user.config.ui`/`layout` sources are all removed by the cutover migration (v23, section 16.3). Profiles that never ran the React preview start from the shipped defaults; there is no server-side backfill and no post-cutover mapping path (I-18, I-19).
- **Lit compatibility during the preview is row-level non-interference.** Lit never reads or writes `ui_state`; it keeps `user.config.ui` and `user.config.layout` until the cutover migration deletes them. The migration copies, it does not move or delete. Divergence between the two UIs during the preview is accepted and documented.
- An operator who deletes `prefs/migration` during the preview re-runs a no-op migration (every target row already exists), so the marker is a convenience, not the only guard.

## 16. Versioning, rollback, cutover relabel

### 16.1 Schema

- Profile `v21` is **rewritten in place**: nothing has shipped, so there is no v21 to preserve. It creates the table, the two indexes, and proves JSON1.
- One DDL site (the migration), like `quick_reply`; `profileStatements` is untouched.
- Bump `CurrentSchemaVersions` implicitly (last migration) and update the pinned version in `storage/migrations_test.go` (currently pins 20).
- **Ledger:** v21 `ui_state` (this plan); v22 editor `updated_at` columns (P4A, [ui-editor-shell.md](ui-editor-shell.md)); v23 cutover relabel plus config deletion (section 16.3). v23 is appended **last**; if another profile migration lands before cutover it is renumbered and the cutover tests re-run (I-43).
- **Rollback** is `DROP TABLE ui_state` plus restoring the profile version, or a rebuild; pre-1.0 policy allows a rebuild and the version bump makes stale data fail loudly. Before cutover `user.config` is untouched, so dropping the table restores the pre-P1 behaviour with no data loss; after v23 the cutover is one-way and recovery is a rebuild (I-41).
- **`schema_version` is per row.** A row can migrate without touching its neighbours, which the old per-namespace shape could not express. The client reads `schema_version`, migrates the value locally, and writes it back with a normal conditional `PUT` at `revision + 1`; the server stores the new number and never looks inside.

### 16.2 Relabel

```go
// storage (Tx form used by migrations, public form used by the manager/tests)
relabelUIStateTx(ctx, tx, from, to string, overwrite bool) (int64, error)
RelabelUIState(ctx, from, to string, overwrite bool) (int64, error)
```

- One transaction: if `overwrite` is false and the target has rows for any colliding address -> `ErrRelabelConflict`; if `overwrite` is true -> delete the target's rows; then `UPDATE ui_state SET ui_id = ? WHERE ui_id = ?`. Counts and bytes move with the rows, so caps cannot be exceeded by a relabel.
- No alias, no implicit rename, no merge by default. A folder rename is a new `ui_id`, full stop (S-17).

### 16.3 Cutover (P6)

Profile `v23`, appended **last** at cutover (after `v22`, the editor `updated_at` columns), calls the same primitive in this order inside the migration transaction:

1. `relabelUIStateTx("default", "classic", false)` - preserves any row written under `default` before the folder was renamed (an operator preview build). A conflict means both ids already hold rows; it is skipped, not merged, because the newer `classic` rows are the deliberate ones.
2. `relabelUIStateTx("react", "default", true)` - React's pre-cutover state becomes the `default` UI's state. `default` is empty after step 1 in the normal case; `overwrite` covers the preview-build edge.
3. Delete `user.config.ui` and `user.config.layout` (with their server owners, I-19) and stop reading the preview client migration; the `prefs/migration` marker leaves the catalog, so no post-cutover build writes or consumes it.

- Order matters: step 1 must run first or React's live state would be overwritten by the preview rows.
- The cutover commit also deletes the client migration code in section 15, so no post-cutover build carries a `user.config` mapping path.
- No manual step: the migration runs on the next profile open after the build changes folders.

### 16.4 Design-spec amendment (replaces P1 A-1..A-3)

| ID | Spec text (0.3) | Amendment |
|---|---|---|
| A-1 | "generic, opaque state blob per user profile" | Rows addressed `(ui_id, namespace, key, scope)`; values still opaque and UI-owned. O-04 direction (generic, server-scoped, no schema knowledge) is unchanged. |
| A-2 | "create with defaults on first `GET` if absent" | Reads are pure; a row is created by its first write at `revision: 0`; defaults live in the UI. "Created on first run" holds because the first run's first user action creates the row, and a UI that never writes is fully supported. |
| A-3 | "size cap (default 256 KB; custom CSS is a small field inside)"; `GET/PUT /ui-state/{uiId}` | Three caps (section 10) advertised as `limits`; seven routes (section 9); one row per concern record. |
| A-4 | "Conflict: `updatedAt` + `schemaVersion`" | Conflict token is the row `revision`; `schemaVersion` is client-owned shape bookkeeping and never a compare token. |

- These replace [ui-host.md](ui-host.md) 17 A-1..A-3, whose text described the superseded namespace model.

## 17. Phases

### Phase 1 - Base: grammar, schema, storage, manager, cleanup

**Status:** COMPLETE (2026-12-12). Landed: `themeid`; profile v21 `ui_state` (typed envelope, JSON `value`, two scope indexes, JSON1 `json_valid` probe); `storage/uistate.go`; `uistate.Manager`; `space.Space.UIState`; chat-deletion `DeleteScope` rows removed in a profile write transaction before the handle closes and the file is removed; `json_patch` write test on the real driver.

**Files.**

- `server/src/themeid/themeid.go` (new): `MaxLen = 32`, `Valid`, `Reserved`, `ReservedSegments`, the one regexp, the one `reservedSegments` set. `themeid_test.go` table-tests boundaries, reserved names, uppercase, empty, 33 chars.
- `server/src/storage/migrations.go`: append `{version: 21, name: "per-ui state rows", apply: profileUIStateMigration}`; the migration creates the table and both indexes and probes `json_valid`, failing at open when JSON1 is absent.
- `server/src/storage/uistate.go` (new): `UIStateRow`, `UIStateRequest`, `uiStateColumns`, `GetUIState`, `ReadUIState` (scopes + select), `IndexUIState`, `PutUIState` (value/patch/overwrite in one transaction with cap checks), `DeleteUIStateRow`, `DeleteUIStateNamespace`, `DeleteUIStateUI`, `DeleteUIStateScope`, `deleteUIStateScopeTx`, `RelabelUIState`, `relabelUIStateTx`, `UIStateUsage`. Every write uses `beginWrite`; every read uses the profile handle; errors wrap `storage.ErrNotFound`.
- `server/src/storage/manager.go` (chat deletion path): open one profile write transaction on `profile.db` and call `deleteUIStateScopeTx(ctx, tx, "chat:"+strconv.FormatInt(id, 10))` **before** closing the chat handle and removing the chat file. There is no existing profile transaction to join (section 11).
- `server/src/uistate/uistate.go` (new): `Entry`, `Limits`, `DefaultLimits`, `ReadRequest`, `PutRequest`, `Manager` with `New(store *storage.Manager)`, `Get/Read/Index/Put/Delete/DeleteNamespace/DeleteUI/DeleteScope/Relabel/Limits`, `ValidateUIID/Namespace/Key/Scope`, `ErrMissing/ErrConflict/ErrLimit/ErrTooLarge/ErrRelabelConflict`, `maxScopesPerRead`.
- `server/src/space/space.go`: `Space.UIState *uistate.Manager`, built next to the other profile managers in `open`.
- Tests: `uistate_test.go` (syntax matrix, revision/409, patch semantics, `json_patch` write on the real `modernc.org/sqlite v1.62.0` driver, and the object guard, cap rollback, cross-UI scope delete, relabel collision, third-party names), `storage/uistate_test.go` (DDL, `EXPLAIN QUERY PLAN` for the scoped read and the scope delete, bytes accounting, migration on a v20 profile and on a fresh profile), `migrations_test.go` (pin 20 -> 21), plus a chat-deletion test asserting scope rows are removed before the file and that a second chat's rows survive.

**Invariants.**

- No concern name (`theme`, `layout`, `surfaces`, ...) appears in `storage/`, `uistate/`, or `themeid/`; tests use invented names.
- `uistate` does not import `httpapi`; `httpapi` imports `uistate`.
- A `DeleteScope` deletes every UI's rows for one entity and nothing else; the chat-deletion path opens one profile write transaction for it, and only then closes and removes the chat file.
- Reading an empty UI writes no row; a failed cap check leaves the row untouched.

**Exit.** `go test ./src/themeid/... ./src/uistate/... ./src/storage/...` green; deleting a chat removes its scoped rows for two different `ui_id`s in the profile transaction before the chat file is removed and leaves other chats intact; `Relabel` moves rows and refuses a collision without `overwrite`; `EXPLAIN QUERY PLAN` shows `idx_ui_state_ui_scope` for the scoped read and `idx_ui_state_scope` for the scope delete.

### Phase 2 - Thin specializations: HTTP surface and client transport

**Status:** COMPLETE (2026-12-12). Landed: `server/src/httpapi/uistate_routes.go` (the seven routes, typed request/response structs, `scope` query default `ui`, `http.MaxBytesReader` at `bytesPerUI+4096` through `decodeJSONBodyLimit`), `Deps.UIState` wired from `sp.UIState`, and the five `uistate` error mappings in `writeError` before the generic `storage.ErrNotFound` case (`404 ui_state_missing`, `409 ui_state_conflict` with `current`, `409 ui_state_limit`, `413 ui_state_too_large`, `400` validation). Client: `webui/app-react/src/host/ui-state-{client,row,mirror,catalog}.ts` (one zustand/vanilla store per row with `skipHydration` + explicit rehydrate, per-row mirror with `profileName`/`revision`/`pending`, single-flight + 300 ms debounce + deep-equal skip + 3 patch retries, no caller-supplied ui id). Verification: 244 scoped Go tests, `docsgen` sees the seven routes, `build:react` + 80 host tests, boot read writes nothing.
Deviation recorded: the `PUT` handler is hand-written for `201`/`200` (documented `route.go` exception), so `api-requests.md` lists the batch-read body only. Phase 3 keeps the state/edge matrix.

**Files.**

- `server/src/httpapi/uistate_routes.go` (new): `readUIState`, `indexUIState`, `getUIStateRow`, `putUIStateRow`, `deleteUIStateRow`, `deleteUIStateNamespace`, `deleteUIStateUI`; typed request structs; `http.MaxBytesReader` on PUT.
- `server/src/httpapi/httpapi.go`: `MountApp` registers the seven literal patterns; `Deps.UIState *uistate.Manager`; `DepsFromSpace` wires `sp.UIState`.
- `server/src/httpapi/static.go` (P1 Phase 1): consumes `themeid` instead of a local regex and reserved list.
- `webui/app-react/src/host/ui-state-client.ts` (new): transport, debounce/flush/single-flight/retry, `UiStateConflictError`/`UiStateLimitError`/`UiStateTooLargeError`.
- `webui/app-react/src/host/ui-state-row.ts` (new): `createRowStore`, `persist` config, `rehydrate`, `applyRemote`.
- `webui/app-react/src/host/ui-state-mirror.ts` (new): adapter, `clearMirrorIfProfileChanged`.
- `webui/app-react/src/host/ui-state-catalog.ts` (new): the eight first-party addresses, `defaultsFor`, `mergeRemote` per row.
- Tests next to each module.

**Invariants.**

- Routes register only in `MountApp` with literal patterns; docsgen sees them.
- The client transport has no React import and no cache; it never accepts a `ui`/`uiId` argument from a caller other than the constructor.
- A row store is created once per `(namespace, key, scope)`; the catalog is the only place addresses are written as strings.
- With no rows, boot writes nothing and renders defaults.

**Exit.** `go run ./cmd/docsgen -check` sees the seven routes; a scratch UI can `read` an empty UI, `put` at `revision: 0`, hit `409` on a repeat, `patch` one field without resending the rest, and boot with zero writes; the client transport tests pass under the P2 scaffold runner.

### Phase 3 - States and edges

- **Server.** `409` conflict body with `current`; cap errors for row count, per-UI bytes, profile bytes; `413` body bound; `400` for every syntax part; patch on absent row; non-object patch; patch `null` deletion; delete-then-recreate revision restart; index filters; usage counters after a patch; scope delete with zero rows; relabel no-op and collision; the docsgen route list is exactly the seven routes in section 9 (no bulk write, no relabel, no scope delete).
- **Client.** empty UI; missing row `404`; pending mirror wins then resolves; profile stamp mismatch drops the mirror; quota failure degrades to memory; `409` patch retry preserving a concurrent field edit; retry exhaustion marks stale only that row; full-value `409` surfaces the dialog; `404` on channel re-read resets to defaults; chat switch reads the new `chat:<id>` scope and leaves the old rows alone; reset then defaults; migration present/absent/marker-only/partial failure; three-window (master, window, popout) same-row edit; reload during a pending write.
- **Escalation paths.** `UiStateTooLargeError` names the row and the cap so Appearance can trim `customCss`; `UiStateLimitError` names which cap so a reset is offered.

**Exit.** Every row above is a named test or a Phase 4 manual matrix line; no silent fallback.

### Phase 4 - Verification and docs

```powershell
$env:Path = "C:\Program Files\Go\bin;" + $env:Path
cd server
go build ./...
go vet ./...
go test ./src/themeid/... ./src/uistate/... ./src/storage/... ./src/httpapi/... -v
go test ./src/... -coverprofile=C:\temp\cov-ui-state.txt
go run ./cmd/covercheck -list
go run ./cmd/covercheck -profile C:\temp\cov-ui-state.txt
go run ./cmd/docsgen
go run ./cmd/docsgen -check
cd ..\webui
cmd /c npm run build          # Lit unchanged
cmd /c npm test -- ui-state   # React host tests
git status --porcelain webui/app   # empty: Lit guard untouched
```

- Add `covercheck` floors for `themeid` and `uistate` if `-list` reports them unlisted.
- **Docs (same change):** `docs/subsystems/http.md` route family; `docs/subsystems/ui.md` owner rows for the transport/row store/mirror; `docs/ARCHITECTURE.md` profile-tier line gains per-UI state; `docs/generated/database.md`, `routes.md`, `api-requests.md` regenerate (never hand-edit). No `ui-styling.md` change: custom CSS still lives inside the theme value.
- **Manual matrix.** Empty UI boots with defaults and zero writes; two UIs share `theme/active` without collision; delete a chat -> both UIs' `chat:<id>` rows gone; reset one UI -> other UI untouched; drag one window while a theme save is pending -> no 409 on either; two windows edit different `layout` fields -> both survive; offline edit -> reconnect merges; `GET /ui-state/<ui>` after a reset -> `rows: []`; 33-char ui id -> `400`; reserved id -> `400`; key with `:` -> `400`.

## 18. State coverage

| Surface | States |
|---|---|
| Identity | valid / reserved / uppercase / 33 chars / folder absent / folder added back |
| Address | valid / bad namespace / bad key (`:`, 65 chars, leading `.`/`_`/`-`) / bad scope / `ui` scope / `chat:<id>` / `character:<id>` |
| Read | empty UI / absent row `404` / batch with absent namespace / whole namespace / two scopes / scope cap exceeded / index filters / index empty |
| Write | create `revision 0` / create race `409` / update / mismatch `409` with `current` / `overwrite` / patch one key / patch `null` delete / patch on absent row / non-object patch / non-object current / value of every JSON type |
| Caps | under / at / over rows / at / over per-UI bytes / at / over profile bytes / single value above per-UI cap / rejected write leaves no change |
| Retention | chat delete across two UIs / scope with zero rows / namespace reset / UI reset / folder removed (rows kept) / re-adoption |
| Version | `schema_version` 1 / higher value stored and returned / local migration write-back / invalid (`0`) rejected |
| Relabel | move / no-op / collision without overwrite / collision with overwrite / target empty / cutover order |
| Client | fresh / mirrored / pending / offline / conflict retry / retry exhausted / stale marker / `404` reset / profile switched / quota failure / migration / two stores same namespace |

## 19. Risks

| Risk | Mitigation |
|---|---|
| The driver's SQLite lacks JSON1 | the v21 migration probes `json_valid` and fails at open with a clear error; one `json_patch` write test on `modernc.org/sqlite v1.62.0` runs before the patch path is relied on; no silent per-write failure |
| `json_patch` replaces a nested object when a client meant to merge one leaf | the catalog keeps hot fields top-level, the manager rejects non-object sides, and a test pins the merge semantics; consumers get the rule in section 6 |
| A merge patch applied by two windows loses a field | per-row revision + patch retry re-applies only the named keys; test with two stores and disjoint fields |
| LocalStorage quota is smaller than `bytesPerUI` | mirror failure is non-fatal: the key is dropped and the row goes memory-only; the server stays authoritative |
| 300 ms debounce against one SQLite connection | one in-flight write per row, deep-equal skip, flush on unload; profile WAL already on |
| Delete-then-create revision restart | accepted and documented; deletes are explicit actions that broadcast a re-read |
| A third-party UI accidentally hardcodes a first-party namespace | harmless by design; the store has no concern names, so the worst case is an empty row set |
| Someone adds a scope-delete or relabel HTTP route later for convenience | the plan states the reason it is internal; the route would let any UI rewrite another's rows |
| Cutover migration runs with both `react` and `default` populated | ordered relabel, step 1 skips on conflict, step 2 overwrites; a profile-level test covers both |
| `ui_state` rows survive an operator uninstall and count against the profile | bounded by `bytesPerProfile`; the reset route is the documented answer until the uninstall path ships |

## 20. Review gate

Approve when every item below is decided and no phase has started:

- **Identity:** `ui_id` is the static host segment, validated by the one `themeid` grammar and reserved set; no store regex; no folder-existence check.
- **Address:** PK `(ui_id, namespace, key, scope)`, store-owned syntax, `:` banned in keys, scope index for cleanup.
- **Caps:** one row cap and one byte cap per UI plus one profile total, advertised as `limits`, enforced transactionally, no per-namespace matrix and no `maxUis`.
- **Catalog:** the first-party address table above; third-party UIs free-form; the server enforces syntax and caps only.
- **Write:** per-row `PUT` with `revision`, optional RFC 7396 patch applied in the same statement, `409` with `current`, no whole-namespace write.
- **Read:** one batch route for boot and chat switch, one single-row route for sync and conflict, one index route; reads never create.
- **Retention:** entity-scope deletion only; folder removal keeps rows; reset is explicit; no time or count expiry.
- **Client:** one store per row, `skipHydration` + explicit rehydrate before paint, one-row mirror with `profileName`/`pending`, channel re-read, no third-party sync middleware, no merged store.
- **Migration:** client-side `user.config` mapping with a last-written marker, **preview-only** (removed by v23); `v21` rewritten in place; per-row `schema_version`; rollback = drop the table.
- **Cutover relabel:** one `Relabel` primitive, internal only, called by P6's `v23` (after `v22` editor timestamps) in the order `default -> classic`, `react -> default`, then the `user.config.ui`/`layout` deletion; rename is always a new `ui_id`; no alias.

**Next session:** P2 re-reads [ui-foundation.md](ui-foundation.md) 2, 5.1, 6.1, 7.2, 14 against this page (as corrected by the pointer edits), then continues with the shell and primitives. P6 records the `v23` relabel as a cutover gate in [ui-cutover.md](ui-cutover.md).
