# UI host, internal router, per-UI state, popout (D-167 / P1)

**Status:** APPROVED (integration lock 2026-12-11; see [ui-integration-lock.md](ui-integration-lock.md) I-12..I-16). Implementation is gated on the P1/store gate in [ui-state-store.md](ui-state-store.md) 20; this page authorizes no source, TSX, CSS, or migration by itself.

**Session:** P1 of [ui-refactor-roadmap.md](ui-refactor-roadmap.md). **Design contract:** [ui-design-spec.md](ui-design-spec.md) 0.3, 0.5, 4.5, 5.6, 7. **Produced file:** this page.

**Owns:** how a UI folder is served, what URL grammar a UI owns, where per-profile per-UI UX state lives, how a popout browser window is opened and synced, the optional version handshake, and the folder names used during migration and cutover.

**Does not own:** design tokens and Mantine mapping (P2, O-03), shell/rails/tabs/windows (P2), window kind list and per-kind default sizes (P5), chat/turn behavior (P3), editor save/dirty UX (P4A), parity/cutover execution (P6).

---

## 1. Goal

One **build-only** static root serves N self-contained UI folders. The server maps `/<ui-id>/<path>` to a file and never parses a UI route. The root contains built output only: the server never serves `webui/app*`, `node_modules`, `coverage`, or source files. Each UI owns its router, its design system, and a namespace of UX-state entries per profile. A UI can be added by dropping a folder; a UI switch is a full document load; a surface can pop out to a real browser window that survives reload and reloads from the same URL.

**Third-party UI is the design target, not our React app.** Nothing in the server contract may assume a specific entry key, entry count, route, or component set. A UI folder with no metadata, no state, and a different design system must work on first load.

**Exit criteria.**

- A theme folder with only `index.html` + `assets/` (no metadata) is fully usable by direct URL and by deep link.
- The served root is build output only: no source folder, `node_modules`, or `coverage` path is reachable in dev, in E2E, or in a package (H-16).
- No server code names a UI-specific file, route, or state key.
- Per-UI state is a set of independently versioned rows addressed by `(ui_id, namespace, key, scope)` ([ui-state-store.md](ui-state-store.md)); a missing row is normal and produces local defaults, never an error or a server-side write.
- Two windows cannot silently overwrite each other on the same entry, and independent surfaces do not contend at all.
- A popout URL is refreshable, single-instance, geometry-restoring, and does not disturb the master view.
- Lit remains the shipped default until the D-169 server changes land; afterward it is a source reference only, not served, tested, or promised runnable.

## 2. Verified current state (anchors)

| Fact | Anchor |
|---|---|
| Static is one `http.FileServer(http.Dir(d.StaticRoot))`; API wins by `ServeMux` specificity | `server/src/httpapi/dispatch.go:69`, `:82`, `:116` |
| Dispatch is a manual probe: `appMatcher.Handler(r)` empty -> static | `dispatch.go:74-75`, `:105-118`; `httpapi.go:112-296` |
| Global routes: `/healthz`, `/defaults`, auth, account, admin, then `/` | `dispatch.go:67-83` |
| `GlobalDeps` already carries `StaticRoot`, `Version` | `dispatch.go:38-49`; `main.go:218-223` |
| No SPA fallback, no allowlist, no cache policy, directory listings enabled | `dispatch.go:116`; no `Cache-Control` on the static path |
| `/` redirect is a client meta refresh, not a server 302 | `webui/index.html:7` |
| Build base and out dir are hardcoded to `/default/` | `webui/vite.config.ts:3-10` |
| Profile config is one `map[string]any` blob on a single-row `user` table | `server/src/user/user.go:31-41`; `storage/user.go:13-18`; `storage/schema.go:52-57` |
| Profile migrations are Go functions appended to `profileMigrations` (v1-v20) | `storage/migrations.go:20-41`; `schema.go:337-340` |
| `decodeJSONBody`: strict content type, 64 MiB cap, no trailing JSON, unknown fields rejected | `httpapi.go:332`, `:347-370` |
| App-route handlers get no account id in context; scoping is the per-space `Deps` | `dispatch.go:130-145`; `httpapi.go:299` |
| Router is query-based; kinds are a compile-time union; sizes are one table | `webui/app/src/router.ts:7-21`, `:121-138`, `:140-151`, `:154-173` |
| Child windows are per-event handlers, not a registry | `components/app-shell.ts:330-335`, `:783-911`; `components/app-shell-windows.ts:15-72` |
| Sync channel is `chronicles-decree` with a closed message union, no source id | `state/sync.ts:5-8` |
| Layout lives in `user.config.layout`; custom CSS capped at 20 KB, isolated by shadow DOM | `docs/subsystems/ui.md:39`; `ui-styling.md:41-42` |

## 3. Non-goals

- No React component, theme, shell, or route table content. The React app's screens are P2-P5.
- No per-feature server schema: the state store validates JSON/size/scope only.
- No change to `user.config` shape, `ConfigDomains`, or the Lit `ui`/`layout` fields before cutover.
- No Connect-Go, no RPC transport, no auth change, no second auth path.
- No drag-to-dock, no cross-monitor popout orchestration beyond geometry restore.
- No mobile bundle, no service worker, no third-party static server or router.

## 4. Reused primitives and libraries

| Need | Reuse | Not allowed |
|---|---|---|
| File serving | `net/http` `ServeFileFS` + `fs.FS` (Go 1.22 already in use) | `http.FileServer` as the final handler (no allowlist, no listing control) |
| JSON decode | `decodeJSONBody` (`httpapi.go:347`) | A second strict-decode helper |
| Routes | `MountGlobal` / `MountApp` literal patterns; docsgen scans this package | Registering in a different package, or a non-literal pattern |
| Profile scoping | `spaces.Get` + `DepsFromSpace` (`dispatch.go:130`; `httpapi.go:299`) | Reading the account id from app-route context |
| Migrations | Append `{version, name, apply}` to `profileMigrations` | File-based migration runner |
| Merge | `sparse.MergeDeep` for any config-shaped merge | Ad-hoc map merging |
| Errors | `writeError` + `apperr` sentinels | Inline status writes |
| Cross-window | `BroadcastChannel`, one channel per UI folder | `window.opener` object sharing, polling REST |
| Client mirror | `createPreferenceStore` key/boot convention | A second localStorage wrapper |
| Server-state cache (React) | TanStack Query for domain data; UI state is client state, not a Query cache | Query owning layout/theme writes, `persistQueryClient` for UI state |
| Routing (React) | TanStack Router `basepath` (D-167 locked) | React Router, hand-rolled history |

No new dependency is introduced by this plan.

## 5. Decisions owned by P1

| ID | Decision | Rationale |
|---|---|---|
| H-01 | `/` and `/index.html` are a server **302** to `/<ui-default>/`, preserving the query string; the meta-refresh document is deleted | One owner for root routing; a hash is never sent to a server, so hash preservation belongs to the switcher |
| H-02 | `-ui-default` flag (default `default`) selects the redirect target; validated at boot, logged fallback | No new config tier; a bad value cannot brick boot |
| H-03 | Static handler resolves a theme by `fs.Stat` (segment is a dir containing `index.html`), not a bare `FileServer` | Disables listings; two stats, no directory scan. The served root is a build-only directory (H-16), so the handler never sees a source tree to leak |
| H-04 | One generic index fallback: extension-less navigation under a valid theme serves that theme's `index.html`; extension-bearing misses 404 | Satisfies O-01 without per-route registration |
| H-05 | Cache: `index.html`/`ui.json`/`/uis` -> `no-cache`; hashed `assets/**` -> `immutable`; everything else -> `no-cache` | Content-hash safety without a manifest |
| H-06 | O-02 resolved: `/uis` lists **every** served theme folder (authenticated); `ui.json` fields appear when present (`hasMetadata`) | Direct access already works; hiding metadata-less folders only degrades the switcher |
| H-07 | Per-UI state is a **namespace of independently versioned entries** in a profile-tier table, not one blob and not `user.config` | Natural write boundaries (theme, layout, each window) never share a revision; no whole-config rewrite on a layout debounce |
| H-08 | Concurrency is per entry: integer `revision` compare token; `revision: 0` means "expect absent, create"; mismatch -> 409; explicit `overwrite` bypasses | Timestamps and cross-window skew cannot be a compare token; one revision per entry removes cross-surface conflicts |
| H-09 | **Reads are pure.** `GET` never creates rows; a missing entry is `404` on single read and omitted from lists. Defaults are supplied by the UI | A new UI folder must render with zero state; probing keys must not write garbage rows |
| H-10 | Reads use one selective route, `POST /ui-state/read`, with a `{ "<namespace>": ["<entry>", ...] }` map where `[]` means the whole namespace; writes stay path-based with per-entry revisions | One route covers every value read and any number of namespaces, no query-string key lists, and missing entries are absent rather than errors. Writes need per-entry status codes, so they stay separate |
| H-11 | React UI uses **path routing** under `/<ui-id>/`; legacy `?chat=` / `?landing=1` are normalized once at boot | Popout URLs become refreshable and shareable; the generic fallback (H-04) is built and tested anyway |
| H-12 | Every in-app surface has exactly one host: page, rail tab, floating window, or popout. Host transfer moves identity, never clones | Single model behind the spec's surface-transfer rule |
| H-13 | Popouts keep their `opener` and the returned `Window` handle; `noopener` is not used | `window.open(..., noopener)` returns `null`, which kills single-instance `focus()` and `closed` detection. The UI never touches the child document |
| H-14 | Broadcast channel is **per UI folder** (`chronicles-decree.<uiId>`) | Lit keeps `chronicles-decree` untouched; a UI never receives another UI's messages |
| H-15 | Version handshake triggers only when `ui.json.apiVersion` exists; equality against `httpapi.APIVersion`; mismatch blocks mount | Optional metadata stays optional; a schema-incompatible build must not half-run |
| H-16 | The static root is a **build-only directory**: `<ui-id>/index.html` + `<ui-id>/assets/` per served UI, never the repo `webui/`. Dev and E2E assemble `webui/.serve/` with `default/` and `react/` copied from build output (gitignored) and start the server against that | One clean root is the primary fix; the server never serves `webui/app*`, `node_modules`, `coverage`, or source files (I-13) |
| H-17 | `themeid.Reserved` also rejects build/source directory names: `app`, `app-react`, `src`, `node_modules`, `coverage`, `scripts`, `classic-dev` | Defense in depth: a mis-pointed root cannot expose a source tree under a valid-looking segment (I-15) |

**H-07 to H-10 are superseded** by [ui-state-store.md](ui-state-store.md): the address is `(ui_id, namespace, key, scope)`, not a namespace per folder, and the read/write paths, revision token, caps, catalog, and migration are owned there. H-01 to H-06 and H-11 to H-17 stand; H-14's per-UI channel is unchanged.

## 6. Contract A - static delivery

### 6.1 Request flow

```text
GET /<seg>/<rest>
  -> outer ServeMux: /healthz | /ui-version | /defaults | auth | account | admin   (exact patterns win)
  -> "/" catch-all: appMatcher probe                                     (app routes win)
  -> staticHandler
       seg = first segment
       "/" or "/index.html"           -> 302 /<ui-default>/ + RawQuery
       seg invalid / reserved         -> 404
       fs.Stat(seg) missing or file   -> 404
       not a dir with index.html      -> 404
       rel path is a dir, no slash    -> 301 add slash
       rel path exists as file        -> ServeFileFS + cache headers
       rel path missing, no extension, navigation -> <seg>/index.html (200)
       otherwise                      -> 404
```

- Theme id: `themeid.Valid` (`^[a-z0-9][a-z0-9_-]{0,31}$`) and not `themeid.Reserved`. The regex and the reserved set live once in `server/src/themeid`, consumed here and by `uistate`; this file defines neither.
- `themeid.ReservedSegments()` is seeded with `healthz, defaults, ui-version, uis, ui-state, auth, account, admin, user, apis, connections, secrets, chats, universes, characters, promptbook`. A test asserts every pattern registered by `MountGlobal`/`MountApp` starts with a reserved segment.
- The same set also holds the build/source directory names `app, app-react, src, node_modules, coverage, scripts, classic-dev` (H-17), so a mis-pointed root cannot serve a source tree under a valid-looking segment.
- `StaticRoot` is a build-only directory (H-16). Dev and E2E point at the assembled `webui/.serve/`; a test asserts no source folder, `node_modules`, or `coverage` exists under the served root.
- Listing is never rendered. A directory without `index.html` is 404. A sub-directory request only ever resolves to its own `index.html`.
- `HEAD` works; non-`GET`/`HEAD` under static is 405.
- Missing `StaticRoot` returns the 404 page whose copy names the build step; it does not panic.
- No file or route name appears in Go code beyond this handler.

### 6.2 Cache and headers

| Path shape | `Cache-Control` |
|---|---|
| `/<seg>/index.html`, `/<seg>/ui.json`, `/uis` | `no-cache` (revalidate via `Last-Modified`) |
| `/<seg>/assets/**` where the file stem matches `-[A-Za-z0-9_-]{8,}\.` | `public, max-age=31536000, immutable` |
| `/` redirect | `no-store` |
| anything else | `no-cache` |

No ETag is generated; `ServeFileFS` supplies `Last-Modified` and conditional GET. `Wrap` already sets `nosniff`, `Referrer-Policy`, `X-Frame-Options` (`middleware.go:17-50`); do not duplicate them.

### 6.3 Discovery (`GET /uis`, app route)

```json
[{ "id": "default", "name": "Chronicles Decree", "version": "0.9.3", "apiVersion": 1,
   "entry": "index.html", "hasMetadata": true }]
```

- Mounted in `MountApp`, so it inherits auth and profile scoping; the switcher is a post-auth surface.
- Sorted with `default` first, then id.
- `ui.json` is read leniently: unknown keys ignored, wrong-typed known keys ignored, a parse failure logged and the folder reported with `hasMetadata: false`. A broken metadata file never breaks serving.
- Reserved ids and folders without `index.html` are excluded.
- `ui.json` schema: `{ name?, version?, apiVersion?, entry?, description? }`. `entry` is informational only; serving always uses `index.html`.
- The switcher's "remembered UI" is **client-side** (`localStorage` key `chronicles.ui.current`); `/` always uses the server default. No server-side per-profile UI selection in P1.

### 6.4 What is deliberately absent

- No per-theme route registration, no manifest gate, no allowlist file, no rewrite table.
- No serving of the repo tree: the root is build output only (H-16), so no source folder, `node_modules`, or `coverage` path is addressable even by direct URL.
- No service worker, no SSR, no streaming HTML.
- No second HTML template beyond the 404 page.

## 7. Contract B - internal router (React UI)

- Router: TanStack Router, `basepath` from `import.meta.env.BASE_URL` with the trailing slash removed (`/react`), browser history.
- URL grammar (P1 fixes the grammar; P5 fills `kind`/`tab` values):

| URL | Surface |
|---|---|
| `/<ui>/` | landing |
| `/<ui>/chat/<chatId>` | master chat |
| `/<ui>/window/<kind>` | popout host (`?chat=`, `?tab=`, `?turn=`) |
| `/<ui>/settings/<tab>` | settings page |
| `/<ui>/library/<kind>` | library page |

- Only the master window writes history. `canWriteHistory` = the resolved route is not `/window/*`. Popouts never call `pushState`/`replaceState`.
- Legacy normalization runs once in `bootstrapHost`, before the router mounts, via `history.replaceState`:
  - `?chat=<id>` -> `/<ui>/chat/<id>` on the master surfaces only (`/<ui>/` and `/<ui>/chat/<id>`); `window`, `settings`, and `library` paths are returned byte-identical so a popout keeps its `?chat=`/`?tab=`/`?turn=` host params; the rewrite is idempotent and survives a cross-UI switch
  - `?landing=1` -> `/<ui>/`
  - `?window=<kind>` -> the surface registry's vocabulary, because the old kind vocabulary does not map 1:1. **Landed (R2.1, 2026-12-13):** `host/url.ts` `legacyWindowTarget` holds the 13-value table; a mapped value wins over `?chat=` (which rides into the window query), and an unknown value is dropped after `chat` is preserved.
- UI switch preserves `chat` only: `location.assign('/<target>/' + (chat ? '?chat=' + chat : ''))`; `window`, `tab`, `turn`, and `landing` are dropped because the target UI's kind vocabulary is its own. The target normalizes `?chat=` into its own route.
- The Lit UI keeps its query router verbatim. `router.ts` (Lit) and `host/url.ts` (React) are separate owners; neither imports the other.
- Fallback if TanStack `basepath` fights Vite dev or the trailing slash: keep H-04 and switch this UI to query routing (`?window=`/`?chat=`), which the fallback still supports. Decision point at Phase 2 exit, recorded in this page.

## 8. Contract C - per-profile, per-UI state (SUPERSEDED)

**Superseded by [ui-state-store.md](ui-state-store.md).** That page is the authoritative contract for identity, address, schema, catalog, write/read paths, caps, retention, client shape, migration, and the cutover relabel. The text below is the historical draft; do not build from it. Only two rules survive: the per-UI channel in 8.9 (H-14, with the message payload owned by the store plan's section 14) and 8.10's "UI state is client state, never a Query mutation target" policy (carried forward as P2 F-19).

A namespace is one UI folder; an entry is one independently versioned JSON value. Files, settings, and entities keep their owners; this namespace holds UX state only.

- A UI may add, split, rename, or delete entries at will: no server change, no migration, no server-side schema.
- Entry keys are dotted by convention (`windows.<surfaceKey>`) so a hot writer gets its own revision instead of contending on a shared entry.
- Every reader must accept a missing entry. The server never creates entries on read (H-09).

### 8.1 Storage

New profile-tier table, migration v21 appended to `profileMigrations` (`storage/migrations.go:20-41`):

```sql
CREATE TABLE IF NOT EXISTS ui_state (
  namespace      TEXT NOT NULL,
  entry_key      TEXT NOT NULL,
  revision       INTEGER NOT NULL,
  schema_version INTEGER NOT NULL,
  updated_at     TEXT NOT NULL,
  value          TEXT NOT NULL,
  bytes          INTEGER NOT NULL,
  PRIMARY KEY (namespace, entry_key)
);
```

- Owner chain: `storage` writes SQL (`storage/uistate.go`), `uistate.Manager` owns key/revision/cap validation (`server/src/uistate/uistate.go`), `httpapi` decodes (`server/src/httpapi/uistate_routes.go`).
- Wired as `space.Space.UIState` -> `Deps.UIStates`, so it inherits auth, step-up, and profile scoping exactly like `/user`.
- Nothing in `user.config` is read or written by this store.
- Namespace id = UI folder id (`^[a-z0-9][a-z0-9_-]{0,31}$`). One namespace per UI folder; entries are the segmentation dimension. State may exist for a folder that is currently absent.
- Caps and their rationale: section 12.

### 8.2 Routes

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/ui-state` | namespace summaries for the profile: `{ limits, namespaces: { "<ns>": { count, bytes, updatedAt } } }` |
| `GET` | `/ui-state/{ns}` | namespace index, no values: `{ namespace: "<ns>", limits, entries: [{ key, revision, schemaVersion, updatedAt, bytes }] }`; `?prefix=` filters keys |
| `GET` | `/ui-state/{ns}/entries/{key}` | one entry: `{ namespace: "<ns>", entry: { key, revision, schemaVersion, updatedAt, value } }`; `404 ui_state_missing` when absent |
| `POST` | `/ui-state/read` | selective value read, many namespaces in one call (below) |
| `PUT` | `/ui-state/{ns}/entries/{key}` | conditional single write |
| `PUT` | `/ui-state/{ns}/entries` | bulk write of listed entries (atomic, last-write-wins) |
| `DELETE` | `/ui-state/{ns}/entries` | bulk delete: `?keys=a,b` |
| `DELETE` | `/ui-state/{ns}/entries/{key}` | one entry; `204`, idempotent |
| `DELETE` | `/ui-state/{ns}` | namespace reset; `204` |

`namespace` is always a string, never an object. Metadata about a namespace lives in `count`/`bytes`/`updatedAt`, not inside the `namespace` key.

**The one value-read route.** All value reads go through `POST /ui-state/read`; there is no `GET /ui-state/{ns}/entries`.

```json
{ "read": { "react": ["theme", "layout"], "classic": ["theme", "missing"] } }
```

```json
{ "limits": { "entryBytes": 262144, "entries": 256, "namespaceBytes": 8388608,
              "namespaces": 64, "profileBytes": 67108864 },
  "namespaces": {
    "react": { "count": 2, "bytes": 942,
      "entries": {
        "theme":  { "revision": 3, "schemaVersion": 1, "updatedAt": "...", "value": { "colorScheme": "dark" } },
        "layout": { "revision": 1, "schemaVersion": 1, "updatedAt": "...", "value": { "leftRail": 280 } } } },
    "classic": { "count": 4, "bytes": 1200,
      "entries": {
        "theme": { "revision": 9, "schemaVersion": 1, "updatedAt": "...", "value": { "colorScheme": "light" } } } } } }
```

- The request key is the namespace; the value is the list of entry names. `[]` means **the whole namespace**; omit the namespace to read nothing from it. There is no "zero entries" selection.
- Only present entries appear; absent namespaces return `count: 0` / `entries: {}` and absent entries are simply missing. The batch route never 404s for a missing namespace or entry.
- `POST` because the selection is a structured map; it is a safe read, and the unsafe-method same-origin guard covers it for free.
- `limits` is top-level once per response (server constants), not repeated inside each namespace.
- The whole-namespace form is bounded by `namespaceBytes` (8 MiB), so it is safe as an export call.
- `GET /ui-state/{ns}/entries/{key}` stays as the single-entry hot path (conflict re-read, `UI_STATE_CHANGED` follow-up); everything else is the batch route.

### 8.3 Write contract

```json
{ "value": { "leftRail": 280 }, "revision": 3, "schemaVersion": 1, "overwrite": false }
```

- `revision: 0` = expect absent, create at revision `1`; if the entry exists -> `409`.
- `revision == stored` -> store at `revision+1`. Mismatch and not `overwrite` -> `409` `{error, code: "ui_state_conflict", namespace, key, current: <entry|null>}`. `overwrite` -> store at `revision+1`.
- `schemaVersion >= 1`; stored as given; the server never migrates or interprets `value`.
- `value` must be valid JSON of any shape (object, array, scalar); the UI owns it.
- Responses: `201` on create, `200` on update, `{ namespace: "<ns>", entry: {...} }`. Bulk write and bulk delete return `{ namespace: "<ns>", entries: [<index rows>] }`. Single deletes and namespace reset return `204`.
- `PUT /ui-state/{ns}/entries` body: `{ "entries": { "<key>": <value>, ... }, "schemaVersion": 1 }`. Atomic in one transaction; **unconditional last-write-wins** by design, for import, reset, and bulk edit. It is not the hot path; per-entry `PUT` is. `schemaVersion` applies to every entry in the request.
- Limits enforced inside the write transaction; a rejected write changes nothing: `413 ui_state_too_large` (entry), `409 ui_state_limit` (entry count, namespace bytes, profile bytes, namespace count), `400` for an invalid key/body.
- Entry key: `^[a-z0-9][a-z0-9._-]{0,63}$`. Namespace id: same regex as a theme id.
- `DELETE` routes are unsafe methods, so the existing same-origin guard (`dispatch.go:119-122`) applies.
- `updatedAt` is display/telemetry only; never a compare token.
- Routes register in `MountApp` with literal patterns and typed request structs so docsgen (`routes.md`, `api-requests.md`) picks them up.

### 8.4 Client (`webui/app-react/src/host/ui-state.ts`)

```ts
class UIStateStore {
  constructor(opts: { namespace: string; url?: string });
  readonly namespace: string;
  limits(): Promise<Limits>;
  namespaces(): Promise<Record<string, NamespaceSummary>>;
  index(prefix?: string): Promise<NamespaceIndex>;                  // own namespace, no values
  read<T = unknown>(request?: Record<string, string[]>): Promise<ReadResult<T>>;
  get<T>(key: string): Promise<Entry<T> | undefined>;               // own namespace; 404 -> undefined
  update<T>(key: string, merge: (cur: T | undefined) => T, opts?: { overwrite?: boolean }): Promise<Entry<T>>;
  ensure<T>(key: string, defaults: T): Promise<Entry<T>>;           // revision 0 create, 409 -> read
  remove(keys: string | string[]): Promise<void>;
  clear(): Promise<void>;
  subscribe(keyOrPrefix: string, cb: (change: { key: string; revision: number }) => void): () => void;
  flush(): Promise<void>;
}
```

- The store is bound to one namespace at construction, because a UI folder owns exactly one. `read()` defaults to the whole own namespace and accepts an explicit map when a UI genuinely needs more than one.
- `update` is per-entry read-modify-write: read, run `merge`, PUT with the read `revision` (`0` when absent); on `409` re-read and retry up to 3 times; `overwrite` only from an explicit user action.
- `ensure` is the seeding primitive: PUT with `revision: 0`; a `409` means someone else seeded first, so read and return that value. Seeding is opt-in per entry, never a server-side effect.
- Debounce: 300 ms coalescing **per key**; skip the write when the merged value is deep-equal; flush on `pagehide`, route change, and popout close.
- One in-flight write per key; a newer merge supersedes a queued one.
- Boot does one `read()` for every entry the UI owns, not N GETs; `limits` comes back in that response.
- The UI must not hardcode caps: they come from `limits` (section 12).
- `413 ui_state_too_large` surfaces `UiStateTooLargeError` with the key, byte count, and cap; the caller trims that entry (custom CSS first).
- `409` after retries surfaces `UiStateConflictError` with `reload(key)` and `overwrite(key)`; the affected entry only.
- The store is framework-agnostic (no React, no Query import). P2 may wrap it in TanStack Query; the store is the contract, the cache is not.

### 8.5 Missing entries and defaults

- `get` returns `undefined` for an absent entry; `read` returns only present entries and reports an absent namespace as `count: 0, entries: {}`. `404` on the single-entry route is a normal outcome, not an error to log.
- Every reader merges against a local `defaultsFor(key)`; no reader may assume an entry exists. A brand-new UI folder therefore renders its complete default experience with zero stored state.
- Nothing is written at boot unless the UI chooses to seed (`ensure`). A UI that only writes on user change is fully supported.
- First-run seeding, if a UI wants it, is one call per owned entry and is idempotent under concurrency.
- Missing entry, deleted entry, and entry from an older `schemaVersion` are three distinct cases: the first two fall back to defaults, the third runs the entry's own migration and writes once.

### 8.6 Offline mirror

- One localStorage key per UI: `chronicles.ui-state.<ns>` holding `{ profileName, savedAt, entries: { <key>: { revision, value, pending } } }`.
- Single key keeps the write atomic, bounds quota, and makes "drop on profile mismatch" one operation.
- Read synchronously before first paint for the theme/layout entries (flash guard); reconciled against the index at boot.
- `profileName` comes from `GET /user`; a mismatch drops the whole mirror so two accounts on one browser cannot leak custom CSS or layout.
- Server is the source: a successful read replaces an entry unless its `pending` flag is set; a failed PUT keeps `pending` and retries on reconnect, then re-reads, merges, and writes.
- Corrupt or unparsable mirror JSON is deleted, not repaired.

### 8.7 Migration from `user.config`

- Runs when the namespace has no `meta` entry, the mirror has no pending write, and the profile has legacy values.
- Read `GET /user` (existing `loadProfile`/`configObject` shape, `webui/app/src/state/profile.ts:111-151`): write `theme` from `config.ui`, `layout` from `config.layout`, then `meta = { schemaVersion: 1, migratedFrom: "user.config", at }`.
- `meta` makes the migration idempotent; a partial failure is retried per entry because each write is conditional.
- Old fields stay untouched: Lit keeps reading them until P6. Divergence between the two UIs after migration is accepted and documented.

### 8.8 Entry catalog (convention; the React UI owns the contents)

| Key | Writer | Contents |
|---|---|---|
| `meta` | boot | `schemaVersion`, `migratedFrom`, UI build version, first-run stamp |
| `theme` | appearance | `UiConfig` mirror: color scheme, colors, font, line height, spacing, radius, custom CSS |
| `layout` | shell splitter | rail sizes, collapsed flags, per-viewport-class overrides |
| `tabs` | tab registry | per-rail order, active tab, pinned ids |
| `windows` | window manager | in-app window geometry and z-order by surface key |
| `windows.<surfaceKey>` | window manager | split out when one surface writes often, so it cannot 409 the shared `windows` entry |
| `popouts` | popout manager | browser-window geometry by popout key |
| `prefs` | settings | small UI-only preferences; do not duplicate `user.config` values such as confirm-before-stop |
| `route` | router (master only) | last route for restore |

- Rule: **one writer per entry**. If two independent surfaces mutate the same entry often, split it (`windows.<surfaceKey>`) rather than widening the conflict window.
- A surface key used inside an entry key is normalized to the entry-key alphabet first: lowercase, `:` -> `.`, everything outside `[a-z0-9._-]` replaced; the raw key stays inside the value.
- Chat turns, lore, settings entities, jobs, and media stay in their existing owners. This namespace is UX-only.
- `customCss` stays capped at 20 KB by UI policy inside the `theme` entry; the server cap can be raised without a UI schema change.
- Per-entry `schemaVersion` lets one entry migrate without touching the others.

### 8.9 Cross-window sync

- Channel: `chronicles-decree.<uiId>` (H-14). Lit keeps `chronicles-decree`; the two never cross.
- Messages: `UI_STATE_CHANGED {ns, key, revision, sourceId}`, `POPOUT_OPENED {ns, key}`, `POPOUT_CLOSED {ns, key}`, `POPOUT_CLOSE_REQUEST {ns, key}`.
- `sourceId` is a per-document random id; every consumer filters its own echo.
- On `UI_STATE_CHANGED` the receiver re-reads that one entry; never trust the message body.
- `PARTY_WINDOW_CLOSED` / `MEDIA_WINDOW_CLOSED` stay for Lit; React emits `POPOUT_CLOSED` only. Both are deleted at cutover.

### 8.10 TanStack Query integration (contract for P2)

UI state is client state, not server state. The store owns it; Query may cache reads and must never own a write.

- Read: `queryKey: ["ui-state", ns]` for the boot read (`store.read()`), `["ui-state", ns, key]` for a single entry. Both are plain `queryFn`s. The `POST /ui-state/read` call is a **query function**, not a mutation; its key is the canonicalized request map when one store reads several namespaces.
- Write: always `store.update()` / `store.ensure()` / `store.remove()`. No `useMutation` wrapper: the store already owns debounce, read-modify-write, and 409 retry, and a second retry layer would double-write or duplicate state.
- After a successful write the store notifies subscribers and pushes the new value into the cache (`queryClient.setQueryData(["ui-state", ns, key], entry)`). It never invalidates the whole family, so no refetch storm.
- `refetchOnWindowFocus: false` and `retry: false` for these keys. Cross-window changes arrive on the per-UI channel and are applied by re-reading that one entry (8.9); a surfaced conflict is a dialog (P2), not a transport retry.
- No `persistQueryClient` for UI state. The localStorage mirror (8.6) is the only offline copy; two caches would diverge on conflict.
- Domain data (chats, universes, settings entities) stays in Query with its own keys. The two caches never share a key prefix.

## 9. Contract D - popout browser windows

### 9.1 Identity and open

- Key: `{ kind, chatId?, tab? }` serialized as `kind` / `kind:chatId` / `kind:chatId:tab`.
- Window name: `chronicles-<uiId>-<key with ':' -> '-'>`, truncated to 60 chars. Browsers reuse the name, which gives single-instance for free.
- Features: `popup=yes,width=<w>,height=<h>,left=<x>,top=<y>,menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=yes`. **No `noopener`** (H-13).
- Default size comes from a per-UI size table (P5 owns values; P1 ships a conservative default `[520,760]` cloned from `router.ts:160`). Geometry override comes from the `popouts` entry.
- Off-screen or zero geometry is clamped to the current screen (`screen.availWidth/Height`); browsers may ignore `left/top` - geometry is best effort and the popout re-persists what it actually gets.
- Max 8 concurrent popouts (constant in the host layer): beyond that, focus the most recent matching popout, else show a non-blocking notice.
- `openPopout` returns `"opened" | "focused" | "rejected"`.

### 9.2 Lifecycle

- Master keeps `Map<key, Window>` plus the last known `closed` state; it never reads or writes the child document.
- Close detection: the popout posts `POPOUT_CLOSED` on `pagehide`; the master additionally polls `handle.closed` on `focus`/`visibilitychange` and on a 1 s interval only while the map is non-empty. `pagehide` is not reliable, so the handle check is the source of truth.
- Focus return: on close, the master calls `window.focus()` (best effort) and clears the key so the affordance flips back to "Pop out".
- Master-initiated close: post `POPOUT_CLOSE_REQUEST`; the popout runs its dirty guard and either closes (emitting `POPOUT_CLOSED`) or replies `POPOUT_CLOSE_BLOCKED`, in which case the master leaves it open and shows nothing. The master does not call `win.close()` on a dirty popout.
- Popout reload: reloads the same path URL, re-runs `bootstrapHost`, and re-reads state. No popout writes `route`.
- A popout is a separate React root with its own Query client. It is not a clone of master state; it reads by id over REST and follows the channel.
- Geometry write: the popout debounces `resize`/`move` 500 ms into the `popouts` entry and flushes on `pagehide`.
- Dirty guard hook: `installUnloadGuard(isDirty: () => boolean)` in the host layer; P4A's `DraftController` supplies the predicate. Also installed in the master window.

### 9.3 Relationship to in-app windows

- The same surface cannot be in two hosts. Moving a tab to a popout removes it from the rail/floating host and marks `windows[key].host = "popout"`; docking back reverses it.
- In-app window geometry (`windows/<surfaceKey>`) and popout geometry (`windows/popouts`) are separate rows: one is CSS-positioned inside the app, the other is an OS window.
- Yo-yo between hosts must not reset scroll, draft, or dirty state; those live in per-surface state keyed by tab id (P2/P4A), not in the host.

## 10. Contract E - version handshake

- `ui.json.apiVersion` (integer, optional) vs `httpapi.APIVersion` (new constant, starts at `1`), exposed by a new unauthenticated `GET /ui-version` returning `{apiVersion, version}`.
- A dedicated route, not `/healthz`: build/API version is not liveness, and the handshake runs before the auth gate, so the route must be global.
- `APIVersion` bumps only on a breaking HTTP contract change (removed/renamed field, changed semantics), never on additive changes. Equality is the check.
- Boot: resolve `uiId` -> `fetch('/<uiId>/ui.json', {cache: 'no-cache'})` -> if absent or `apiVersion` missing, skip -> if present, `GET /ui-version` and compare.
- Match: mount normally. Mismatch: do not mount the app; render a blocking gate with the UI name/version, the server version, `Reload`, and `Open default UI` (`/`, which 302s).
- Network failure during the check: mount normally and log; the handshake must not turn an offline start into a hard block.
- The gate is host-layer markup with a `data-ui-*` hook; P2 restyles it. No design-system dependency.

## 11. Contract F - naming and cutover

| Concern | During migration | At cutover (P6) |
|---|---|---|
| Shipped theme id | `default` (Lit) | `default` (React) |
| New theme id | `react` | renamed to `default` |
| React source | `webui/app-react/` | renamed to `webui/app/` |
| Lit source | `webui/app/` (untouched) | archived as `webui/app-classic/`; retained as reference until the reviewer explicitly confirms removal after personal testing (I-48; ui-cutover.md 14.3). |
| React build | `webui/react/` (`base: /react/`) | rebuilt into `webui/default/` (`base: /default/`) |
| Lit build | `webui/default/` | Lit is a source reference only. The only Lit build is the optional local `build:classic` -> gitignored `classic-dev/` for visual/behavior comparison against a pre-cutover data copy. It is not served, tested, packaged, or promised runnable; CI never builds it. |
| Vite config | `webui/vite.config.ts` (Lit) + `webui/vite.config.react.ts` (React) | second config deleted; first becomes React's |
| Scripts | `build`, `build:react`, `dev:react` | `build` = React; `build:classic` is a local-only `classic-dev` build; neither classic folder ships |
| Default redirect | `/` -> `/default/` | unchanged |
| Reserved ids | `default`, `classic` are project-reserved names (still valid, servable `ui_id`s); `themeid.Reserved` covers route names plus the build/source directory names (H-17) | same |

- `classic` stays a project-reserved id so a `classic` folder would never collide with a route; no classic build folder is produced, served, or packaged (I-45).
- Two builds never share an `outDir`; each config sets its own `emptyOutDir`.
- P1 deletes `webui/index.html` and removes the `index.html` copy from `scripts/build.ps1`/`build.sh`; the server owns `/`. P6 verifies the 302 and the absent root `index.html` and does not re-own the deletion (I-12, I-44).
- Packaging (`builds/<target>/webui`) contains only the served UI folders. `app-classic/` is source and `classic-dev/` is gitignored local output, so neither ships (I-45).
- Dev/E2E root: `webui/.serve/{default,react}/` is assembled from build output by one script (`serve:assemble`) and gitignored; `StaticRoot` never points at the repo `webui/` (H-16, I-13).
- Docs ownership: P1 amends `docs/subsystems/ui.md` to "one bundle per UI folder; one entry document per folder; no per-window bundle" and retires the React shadow-DOM isolation claim in `docs/subsystems/ui-styling.md`; P2 finalizes layers and custom CSS; P6 deletes the remaining Lit-side text (I-16).
- docsgen coupling: the React source is invisible to `docs/generated/ui-components.md` and `tests.md` until P6 teaches docsgen (`docs/plans/ui-refactor-react.md:38-44`, `:99`). Recorded as a P6 dependency, not fixed here.

## 12. Caps, defaults, and rejected alternatives

### 12.1 Caps (one row cap, one byte cap, one profile cap)

Caps are owned by [ui-state-store.md](ui-state-store.md) 10 and audited against P2's rows in [ui-foundation.md](ui-foundation.md) 5.1.

| Cap | Value | Why this value |
|---|---|---|
| `rowsPerUI` | 65,536 | one row per surface per chat plus a handful of UI rows; beyond that a UI is storing per-message records, which belong to the server domain that owns them |
| `bytesPerUI` | 8 MiB | about 65,536 small rows or ~270 maximum-size theme rows; catches a UI that base64-encodes media into UX state |
| `bytesPerProfile` | 64 MiB | exactly 8 UIs at their per-UI cap, then they share the pool, which is why no `maxUis` exists |

- No per-entry cap and no per-namespace matrix: a single row is implicitly bounded by `bytesPerUI`, and a separate "max entry bytes" would only decide where a failure lands.
- Enforcement is transactional: row count and byte totals are checked inside the write transaction, and a rejected write changes nothing.
- Advertised as `limits` on every read and index response; the UI never hardcodes a cap. The caps are Go constants (`uistate.DefaultLimits`), not application config and not profile settings.
- `customCss` stays at 20 KiB by UI policy inside the theme row; it is not a server cap.
- They are deliberately generous, not tight: the goal is to stop row/blob explosion, not to police a creative UI.

### 12.2 Why one namespace per UI, not free-form namespaces (SUPERSEDED)

**Superseded:** namespaces are concern groups (`theme`, `layout`, `tabs`, `windows`, `surfaces`, `prefs`) and `ui_id` is the folder; cleanup uses a `scope` column, never key parsing. See [ui-state-store.md](ui-state-store.md) 4, 6, 11.

- A second dimension multiplies rows and creates cleanup problems: a namespace per chat would never be deleted reliably.
- The same expressiveness is available with dotted entry keys (`chat.<id>.scroll`), and a single entry holding a map is the better pattern for high-cardinality data.
- The table is keyed by `(namespace, entry_key)`, so widening to free-form namespaces later is additive; P1 does not pay for it now.

### 12.3 Why reads are pure

- A naive "create on first GET" writes a row for every key a UI probes, including keys it later abandons, and makes `GET` non-idempotent.
- Missing-entry defaults are the normal path for any new UI folder, so `404`/omitted must be the cheap, expected case.
- Creation is explicit (`revision: 0`), which also gives `ensure` correct concurrency semantics for free.

### 12.4 Why bulk write is last-write-wins (SUPERSEDED)

**Superseded:** bulk write is deleted; per-row `PUT` with a revision plus an optional RFC 7396 patch is the only write path, and batch read is the only multi-row read. See [ui-state-store.md](ui-state-store.md) 7-9.

- Bulk write exists for import, export, reset, and "edit the JSON in one go"; those are deliberate, user-triggered, single-writer operations.
- Making it conditional per entry would require per-entry revisions in the request and a multi-error response, for a path that is not hot.
- Concurrency safety lives in the per-entry PUT; the plan says so in one sentence so no P4/P5 surface uses bulk write for live editing.

### 12.5 Rejected: one opaque blob

- One blob makes every writer share one revision: moving a window would 409 a theme edit, and two windows would 409 each other constantly.
- Rejected: per-feature server schema (violates "no server schema knowledge"), and storing UX state in `user.config` (rewrites the whole config on every debounce and contends with Lit).

### 12.6 Accepted limitations

| Limitation | Why it is acceptable |
|---|---|
| Delete then re-create restarts `revision` at 1, so an in-flight writer could coincidentally match | Delete is an explicit user action that broadcasts a re-read; the window is milliseconds |
| Bulk write can clobber a concurrent single-row write | No bulk write exists; the only write is a conditional per-row `PUT` (see [ui-state-store.md](ui-state-store.md) 7) |
| Namespaces are concern groups, not UI folders | `ui_id` is the folder and `scope` carries the entity; cleanup never parses a key ([ui-state-store.md](ui-state-store.md) 4, 11) |
| `customCss` is capped at 20 KB by UI policy | Carried over unchanged from the design spec; raising it is a UI decision inside the entry cap |

## 13. Phases

### Phase 1 - Delivery base (server)

**Status:** COMPLETE (2026-12-12), **router gap found and remediated 2026-12-13** per [ui-dependency-audit.md](ui-dependency-audit.md) row 8: the locked TanStack Router (`basepath`, 7 L163) was not implemented by this phase, so `bootstrapHost`'s final router step and close paths 3/4/5 had no host. Landed: `themeid` id grammar and reserved set; `newStaticHandler` (root 302 preserving the query, allowlist, extensionless fallback, cache policy, 405); `GET /uis`; unauthenticated `GET /ui-version` (`APIVersion`); `-ui-default`; `webui/index.html` deletion with its build-script copies; `serve:assemble` (`webui/scripts/assemble-serve.mjs`) assembling the gitignored `webui/.serve/{default,react}` dev/E2E root.

**Files.**

- `server/src/httpapi/static.go` (new): `staticHandler`, `newStaticHandler(root, uiDefault string) http.Handler`, `applyStaticCache`, `writeUINotFound`, `serveThemeIndex`. Id grammar and the reserved set come from `themeid`, not from literals here.
- `server/src/httpapi/uis_routes.go` (new): `(*handlers).listUIs` behind `GET /uis` in `MountApp`.
- `server/src/themeid/themeid.go` (new): `MaxLen = 32`, `Valid`, `Reserved`, `ReservedSegments`, the one regexp and the one reserved set; consumed by `static.go` and by `uistate`.
- `server/src/httpapi/version.go` (new): `const APIVersion = 1` and `(*globalHandlers).uiVersion` behind `GET /ui-version`.
- `server/src/httpapi/dispatch.go`: swap `static: http.FileServer(...)` (`:69`), register `GET /ui-version` beside `GET /healthz` (`:77`), add `UIDefault string` to `GlobalDeps` (`:38-49`).
- `server/src/httpapi/httpapi.go`: `MountApp` registers `/uis`; the `/ui-state` family is **not** part of this phase.
- **Per-UI state store is planned separately:** [ui-state-store.md](ui-state-store.md) Phase 1-2 owns `server/src/uistate`, `server/src/storage/uistate.go`, profile migration v21, `space.Space.UIState`, and `Deps.UIState`. Do not create them here.
- `server/src/main.go`: `-ui-default` flag, pass `UIDefault`.
- `webui/index.html`: delete (replaced by the 302). P1 also removes the `index.html` copy from `scripts/build.ps1` and `scripts/build.sh`; P6 verifies only (I-12, I-44).
- `webui/package.json` script `serve:assemble` (+ `.gitignore` entry): copy built `webui/default/` and `webui/react/` into `webui/.serve/` for the dev and E2E server root (H-16).
- Tests: `server/src/httpapi/static_test.go` (extend), `uis_routes_test.go`, `server/src/themeid/themeid_test.go`.

**Invariants.**

- No UI-specific path, file, entry key, or field appears outside `static.go`'s generic rules and `uis_routes.go`'s metadata read.
- App routes still win; `/uis` and `/ui-state` are reserved.
- The served root is build output only: a test asserts no source folder, `node_modules`, or `coverage` under it, and `themeid.Reserved` covers the build/source names (H-16/H-17).
- An absent `ui.json` never changes serving behavior; an absent entry never causes a write.
- `user.config` is neither read nor written by the state store.

**Exit:** `go test ./src/httpapi/... ./src/themeid/...` green; a scratch `webui/.serve/react/` folder (no metadata) serves by direct URL, deep links resolve, unknown assets 404, listings are gone; the served root contains no source/build directory; a 33-character ui id and a reserved id are both rejected with one shared grammar.

### Phase 2 - Host layer (client contracts + scaffold)

**Status:** COMPLETE (2026-12-12). Landed: `webui/app-react/` scaffold (`index.html`, `src/main.ts`, `tsconfig.json`, `vitest.config.ts`); `host/{uiid,url,popouts,sync,ui-switch,host-boot}.ts`; `host/router.tsx` (the router contract, landed 2026-12-13); the store-owned `ui-state-{client,row,mirror,catalog}.ts`; `webui/vite.config.react.ts` (`root: app-react`, `base: /react/`, `outDir: ../react`); `build:react`/`dev:react`/`test:react`/`serve:assemble` scripts; `zustand` 5 as the only new dependency (store plan S-12). Host modules import no React and no design system; one `UIStateClient` and one `HostSync`/`sourceId` per document; boot issues zero server writes. Verification: `go build`/`go vet`, scoped Go tests, `docsgen` (generated pages current; curated checks still fail on pre-existing changelog BOMs, `docs/plans/connections.md` boxes, and untracked `docs/AGENTS.md`), `npm run build:react` -> `webui/react/`, `npm run test:react` 9 files / 80 tests, Lit suite unchanged.
Deviation recorded: `PUT /ui-state/{ui}/{ns}/{key}` is hand-written for per-case `201`/`200` statuses (a documented `route.go` exception), so `docs/generated/api-requests.md` lists `readUIStateRequest` but not `putUIStateRequest`. `docs/subsystems/ui.md` owner rows stay with the store plan's Phase 4.

**Files.**

- `webui/app-react/` scaffold: `index.html`, `src/main.ts`, `src/host/*`, `tsconfig.json`, `vitest.config.ts`. Renders `#root` + the boot gate only; no design system.
- `webui/app-react/src/host/uiid.ts`: `resolveUiId(baseUrl)`; the grammar itself lives in `themeid` on the server and is duplicated here only as a boot-time sanity check, never as a second source of truth.
- Per-UI state client: **owned by [ui-state-store.md](ui-state-store.md)** (`ui-state-client.ts`, `ui-state-row.ts`, `ui-state-mirror.ts`, `ui-state-catalog.ts`). This phase does not hand-roll a mirror, a debounce, or a store.
- `webui/app-react/src/host/url.ts`: path grammar constants, `chatPath`, `windowPath`, `settingsPath`, `libraryPath`, `normalizeLegacyRoute`, `isChatId`, `chatIdFromPath`.
- `webui/app-react/src/host/router.tsx`: the one `createRouter` (browser history, `basepath` = `BASE_URL` minus the trailing slash), the five-pattern route tree, `mountRouter`, and `registerNavigationBlocker` (TanStack `router.history.block`; `useNavigationBlocker` is the component adapter). `/<ui>/settings/<tab>` and `/<ui>/library/<kind>` validate and `replace` to `/` until their page hosts land.
- `webui/app-react/src/host/popouts.ts`: `openPopout`, `focusPopout`, `closePopout`, `popoutKey`, `popoutRegistry`, `installUnloadGuard`.
- `webui/app-react/src/host/sync.ts`: `HostSync` (channel `chronicles-decree.<ns>`) with `sourceId`, state/popout/intent message types.
- `webui/app-react/src/host/host-boot.ts`: `bootstrapHost()` ordering (uiId -> metadata -> handshake -> auth -> row stores rehydrate -> batch read -> migration -> router); the state steps call the store plan's modules.
- `webui/app-react/src/host/ui-switch.ts`: `switchUi(target, {chatId, guard})`.
- `webui/vite.config.react.ts` (`root: "app-react"`, `base: "/react/"`, `outDir: "../react"`, `emptyOutDir: true`), `webui/package.json` scripts.

**Invariants.**

- Host modules import no React and no design system; they are unit-testable in isolation.
- One transport instance per window; one channel subscription; one `sourceId`.
- `normalizeLegacyRoute` is idempotent and runs before the router mounts.
- The store imports neither React nor TanStack Query; the row stores and the transport are contract modules, not caches. P2 owns query keys and component subscriptions per 8.10.
- Nothing in `webui/app/` (Lit) changes.

**Exit:** host unit tests green under the scaffold runner; `npm run build:react` emits `webui/react/`; manual: `/react/chat/5` refresh works, `?chat=5` normalizes once, `/` 302s, a fresh namespace renders with defaults and writes nothing.

### Phase 3 - States and edges

- Version gate: no metadata, match, mismatch, malformed metadata, `/ui-version` unreachable.
- Per-UI state store: every state in [ui-state-store.md](ui-state-store.md) 18; this phase owns no store state of its own.
- Legacy migration of `user.config.ui` / `user.config.layout` is tested in the store plan, not here.
- Static: reserved id collision, missing folder, missing `index.html`, dir without index, traversal attempt (`..`, encoded), `HEAD`, non-GET, unknown extension under a theme.
- Popout: single instance focus, blocked close, off-screen clamp, 8-window cap, popout reload, master close then reopen, geometry restore after monitor change.
- Switch: dirty guard hook fires before `location.assign`; `chat` preserved; `window`/`tab` dropped.

**Exit:** every row above has a named test or a manual script line in Phase 4's matrix; no silent fallback.

### Phase 4 - Verification and docs

**Server.**

```powershell
$env:Path = "C:\Program Files\Go\bin;" + $env:Path
cd server
go build ./...
go vet ./...
go test ./src/httpapi/... ./src/themeid/... -v
go test ./src/... -coverprofile=C:\temp\cov.txt
go run ./cmd/covercheck -profile C:\temp\cov.txt
go run ./cmd/docsgen
go run ./cmd/docsgen -check
```

**Client.**

```powershell
cd webui
cmd /c npm run build          # Lit unchanged
cmd /c npm run build:react
cmd /c npm test -- host       # runner per P2
```

**Manual matrix (recorded in this page's review thread).**

| Case | Expect |
|---|---|
| `GET /?chat=7` | 302 `/default/?chat=7` |
| `GET /react/` with no `ui.json` | 200, no listing, no handshake gate |
| `GET /react/chat/7` (no file) | 200 React `index.html` |
| `GET /react/assets/missing.js` | 404, never `index.html` |
| `GET /app/src/router.ts` (build-only dev root) | 404 |
| `GET /node_modules/.vite/deps/react.js` (build-only dev root) | 404 |
| `GET /uis` unauthenticated | 401/redirect, no folder list |
| `GET /uis` authenticated | JSON array, `default` first, `hasMetadata` correct |
| `GET /ui-version` unauthenticated | `{apiVersion, version}` |
| Per-UI state store | not owned here: every row case is in [ui-state-store.md](ui-state-store.md) 17 Phase 4 |
| Popout open -> reload -> close | same geometry, single instance, focus return |
| Bump `apiVersion` in `react/ui.json` | blocking gate, Reload + Open default UI |
| Switch `default` -> `react` with `?chat=7` | full load, `/react/?chat=7` -> `/react/chat/7` |

**Docs updates (same change).**

- `docs/subsystems/http.md`: static contract (allowlist via stat, 302 root, fallback rule, cache policy, `/uis`, `/ui-version`); the `/ui-state` route family is documented by the store plan's Phase 4.
- `docs/subsystems/ui.md`: P1 amends the bundle section to "one bundle per UI folder; one entry document per folder; no per-window bundle" (I-16); owner rows for `host/*`, per-UI state, popout; precedence for state boot; invariant "one host per surface"; invariant that missing entries resolve to UI defaults; invariant that Lit owns `user.config` until cutover.
- `docs/subsystems/ui-styling.md`: P1 retires the shadow-DOM isolation claim for React and records that custom CSS storage moves to the theme row; localStorage mirror now exists. P2 finalizes layers and custom CSS; P6 deletes the Lit-side text.
- `docs/ARCHITECTURE.md`: static delivery line (N UI folders, server never parses UI routes); profile tier gains `ui_state`.
- `docs/generated/routes.md` / `api-requests.md` regenerate; do not hand-edit.

## 14. State coverage (P1 surfaces only)

| Surface | States |
|---|---|
| Static delivery | theme found / missing / reserved / no index / metadata invalid / asset miss / deep-link hit / traversal rejected |
| `/uis` | unauthenticated / empty root / one folder / many / metadata-less / malformed metadata |
| State store | every row state in [ui-state-store.md](ui-state-store.md) 18 (address, read, write, caps, retention, version, relabel) |
| State client | every client state in [ui-state-store.md](ui-state-store.md) 18 (fresh, mirrored, pending, offline, conflict, stale, `404` reset, profile switched, quota, migration) |
| Boot | metadata missing / match / mismatch / `/ui-version` down |
| Popout | opened / focused / rejected (cap) / closed / close blocked / geometry clamped / reload |
| Switch | clean / dirty / target missing (404 page) |

## 15. Risks

| Risk | Mitigation |
|---|---|
| Caps too small for a third-party UI | Three generous abuse guards (65,536 rows and 8 MiB per UI, 64 MiB per profile) advertised as `limits`; see [ui-state-store.md](ui-state-store.md) 10 |
| TanStack `basepath` + trailing slash misbehaves in dev | H-11 fallback to query routing; the server fallback stays and is tested either way |
| `ServeFileFS` directory/slash semantics differ from `FileServer` | Table tests for `/x`, `/x/`, `/x/index.html`, `HEAD`, encoded traversal |
| Removing directory listings breaks an operator workflow | Documented in `http.md`; only theme folders were ever meant to be public |
| Per-row debounce writes to a single-connection profile DB | 300 ms coalesce, deep-equal skip, flush on `pagehide`; WAL already on |
| Two windows writing the same row | Per-row read-modify-write + merge patch + 3 retries, split hot rows by key; see [ui-state-store.md](ui-state-store.md) 12 |
| A bulk write clobbers a concurrent edit | No bulk write path exists |
| Retaining `opener` on popouts | No document access, same-origin only, handle dropped on close; documented as the cost of `focus()`/`closed` |
| `BroadcastChannel` name collision across UIs | Channel is per UI folder (H-14); Lit is untouched |
| Cross-account leak through the localStorage mirror | `profileName` stamped in the mirror and validated at boot |
| `ui.json` version drift from a stale build | Handshake blocks mount; `Open default UI` escape |
| Popout geometry ignored by the browser | Best effort; re-persist the observed geometry, never assume |
| docsgen silently ignores new React files | Recorded P6 dependency; `-check` gate still guards the Go routes added here |

## 16. Open questions

None blocking the gate. The remaining items are owned elsewhere and do not change this contract:

- N-1: exact popout sizes per kind (P5, design spec 5.6).
- N-2: unit-test runner for `app-react` (P2 scaffold; host modules are runner-agnostic).
- N-3: resolved by I-45 - `classic-dev/` is a local, gitignored comparison build; no classic folder ships (P6 verifies absence only).

## 17. Design-spec amendments proposed

P1 diverges from `ui-design-spec.md` 0.3 in four places; each is a deliberate amendment, not silent drift.

| ID | Spec text | Amendment |
|---|---|---|
| A-1 | "Every UI owns a generic, opaque state blob per profile" | **Superseded by [ui-state-store.md](ui-state-store.md):** rows addressed by `(ui_id, namespace, key, scope)`, values still opaque. O-04 direction (generic, server-scoped, no schema knowledge) is unchanged |
| A-2 | "create with defaults on first `GET` if absent" | Reads are pure; a row is created by its first write (`revision: 0`); defaults live in the UI. Satisfies "created on first run" without a read-side write |
| A-3 | "size cap (default 256 KB; custom CSS is a small field inside)" | One row cap and one byte cap per UI plus the profile total ([ui-state-store.md](ui-state-store.md) 10), as `limits` on every read; CSS cap stays UI policy |
| A-4 | Popout "returns focus to the tab when closed" | Keeps `opener` (no `noopener`) because `window.open(..., noopener)` returns no handle; focus/closed tracking depends on it |
| A-5 | "Current theme starts with query/hash; path routing is allowed if P1 chooses" | P1 chooses path routing; query routing remains the documented fallback |

## 18. Review gate

Approve if all of the following hold:

- The server can serve an unknown theme folder with no code change and no metadata.
- Per-UI state is a row set addressed by `(ui_id, namespace, key, scope)`: pure reads, per-row revisions, optional merge patches, advertised limits, no server-side concern names, and a missing row is a normal path to UI defaults ([ui-state-store.md](ui-state-store.md)). It is a Query read source (8.10), never a second cache.
- A UI can export its rows as plain JSON through the batch read; there is no bulk write, and every mutation is a conditional per-row `PUT`.
- A UI switch is a full load that preserves `chat` and nothing else.
- A popout is a first-class URL with single-instance, geometry, sync, and dirty-guard semantics.
- Lit remains the shipped default until the D-169 server changes land; afterward it is a source reference only, not served, tested, or promised runnable.

**Next session:** P2 (`ui-foundation.md`) - read design spec 0.1, 0.4, 0.5, 0.6, 1, 2.1-2.2, 5.1, 5.2, [ui-state-store.md](ui-state-store.md) 6 (catalog) and 13 (client contract), and this page's sections 6/7 for the delivery and routing contract.
