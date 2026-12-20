# Generic UI-state datastore

**Purpose.** A server-side, UI-agnostic JSON datastore for any UI's persistent state (layout, preferences, drafts, per-entity UI data). It uses one table with a compound key `(ui, namespace, key, scope)`, revisioned writes, caps, entity cleanup, and one change feed. The server never interprets values.

## Model

- **Address:** `(ui, namespace, key, scope)` inside one profile; equality is byte-exact.
  - `ui`: opaque UI owner id supplied by the client (for example `ui_<name>` or the build's UI id); isolates any UI sharing the profile datastore. The server never derives or routes by it.
  - `namespace`: concern group inside that UI (`^[a-z][a-z0-9._-]{0,47}$`).
  - `key` (entry): opaque row key (`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`).
  - `scope`: `ui` (default) or `<kind>:<id>` (entity scope, cleaned with that entity).
- **One physical `ui_state` table, compound key:** no per-UI physical tables (runtime DDL, per-table migrations/caps/feeds would replace one datastore). This is the same single-table compound-key pattern as the card extension store in chat DB `(ext_uid, namespace, entry)` ([extensions.md](extensions.md)).
- **Row:** opaque JSON value (valid JSON, byte-capped per row), `revision` (monotonic per row; 0 = absent), `schema_version` (UI-owned), `updated_at`, `bytes`.

## API

- `POST /ui-state/read` -- batch read for one `ui` by scopes + namespace/key selectors (bounded scopes per call); returns rows and current limits. Pure read: missing rows are never created.
- `GET /ui-state/{ui}/{namespace}/{key}?scope=` -- single row (404 when missing).
- `PUT /ui-state/{ui}/{namespace}/{key}?scope=` -- write one row with `{value}` or `{patch}` (RFC 7396 merge patch; object guard) plus expected revision (0 = create; match = update; mismatch -> 409 returning the current row) and `schemaVersion`. `overwrite` bypasses compare; patch is applied inside the write transaction.
- `DELETE /ui-state/{ui}/{namespace}/{key}?scope=`, `DELETE /ui-state/{ui}/{namespace}?scope=` -- explicit row/namespace deletion.
- `GET /ui-state/events?after=<seq>` -- one change feed (SSE; below), all UIs in the profile.
- No bulk relabel, migration, or server-interpreted query endpoints.

## Caps and cleanup

- Caps per UI and profile: maximum rows and maximum bytes per UI (checked inside the write transaction; rollback on failure), row cap (413 with caps), limits advertised in read responses.
- Entity-scope cleanup: deleting a chat/entity removes its scope rows across UIs and emits one `scope_removed` event even when zero rows exist; chat delete invokes `DeleteScopeTx` inside the profile registry delete transaction after the registry CAS `DELETE` succeeds (`DeleteChatTx` hook), so rows and event commit atomically with the chat deletion and a hook failure rolls back the registry row retryably; `AfterDeleteChat` calls `PublishChanged` after commit; `DeleteScopeTx` never publishes itself, while `DeleteScope` runs it in its own write transaction and publishes the event seq after commit; profile reset clears all UI-state rows (see configuration).
- UI folders are not a server concept; removing a UI build does not delete rows (re-adoption keeps data); reset is explicit.

## Change feed

- One ordered per-profile feed; each committed put/delete/scope-removal increments a profile change sequence. Events carry `{seq, op, ui, namespace, key, scope, revision}` (or `scope_removed {scope}`).
- Retained bounded; if a client cursor is older than retention, the stream emits `reset` requiring a batch read. Server-originated writes (cleanup, migrations) publish like any other.
- The feed is the only cross-client notification path; UI-local broadcast is an in-memory optimization inside the UI's sync layer.

## Ownership and client contract

| Concern | Owner | Rule |
|---|---|---|
| Rows, revisions, patch apply, caps, cleanup | uistate manager + storage | transactional; never interprets values |
| Change feed sequence/retention | uistate manager | ordered per profile |
| Client storage/outbox/conflict UX | any UI client | client owns its sync/storage layer; server exposes only the row/revision/feed contract |

- A UI client reads/writes through the datastore API with its `ui` id; caching, outbox, and reactive stores are client concerns. The server enforces only address syntax, revisions, caps, and cleanup.

## Invariants

- Reads are pure; writes are transactional; revision is monotonic per row; conflict responses always carry the current row.
- Patch is RFC 7396 with an object guard; schema version is client-owned and never enforced by the server.
- The server never parses values for meaning; caps are enforced on bytes/rows inside the transaction.
- Entity-scope cleanup is atomic with the owning deletion and observable on the feed.
- One feed order per profile; missed events are repaired by `reset` + batch read, never merged blindly.

## Failure modes

- Revision mismatch -> 409 with current row; client reconciles or retries with latest revision.
- Caps exceeded -> typed 413 (row too large) or limit error (UI/profile caps) with rollback.
- Cursor outside retention -> `reset` event; client re-reads its address set.
- Feed drop -> client reconnects from last seq or resets; local outbox retries preserve idempotent writes via revision compare.

## Future hooks

- The same feed primitive can carry entity version changes later, letting UI mirrors invalidate/refetch cached entities; namespaces are the extension point for new UI state domains.
- Multi-device conflict UX and offline draft handling are UI-layer concerns over the same revision/patch contract.
- Caps/retention values are configuration; per-namespace quotas can be added without changing the address model.
- The profile-scoped extension case can reuse the same envelope if card extensions later need profile-wide data.

## Dropped legacy

- Theme-id coupling and per-UI physical tables; v21/v23 relabel/migration primitive; zustand per-row localStorage mirrors with BroadcastChannel-only sync; legacy `user.config.ui`/`layout` keys; overwrite-only conflict semantics.
