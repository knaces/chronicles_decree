# Default UI project (`ui/default`)

Primary/default UI project for Chronicles Decree (theme id `default`, served at `/`; other UI projects live as siblings under `ui/<theme>/`). Vue 3.5 + strict TypeScript, Vite, Vue Router, Pinia, Dexie 4, RxJS + `@vueuse/rxjs`, `@vueuse/core`, Zod, OpenVue 1.2.0 + `@openvue/themes` (Aura preset) + `@openvue/forms` (prefer vendor forms), one icon package. Builds into a static theme folder; the server's generic static host serves it (default at `/`, projects at `/<theme>/`).

## Rules

- **Vendor-first (use core PrimeVue-compatible OpenVue directly):** core components first; specialize only when needed and always build on vendor components/subcomponents/props/slots/pass-through (`pt`). Visual customization/polish is later; do not hand-roll widgets or a design system. New files under `src/components/ui/` require a wrapper allowlist reason. No theme designer or custom CSS engine (light/dark only).
- **One-way layering:** `views/` and `components/` read Pinia stores and call store actions only; never import `sync/` or call `fetch`/`EventSource`/`WebSocket`/`SharedWorker`. `stores/` use the sync facade and `contracts/` only. Only `sync/` touches Dexie, transport, SSE, the worker, and Zod validation.
- **One sync host:** one SharedWorker per origin owns outbox drain, REST, POST SSE streams, and read-model writes; tabs and popout/browser windows are identical peers reading Dexie via liveQuery. No main-vs-popout split, no lease/election.
- **Server is authority:** components never write canonical rows; intents go through the outbox with idempotency keys; responses are Zod-validated before any Dexie write; server commit replaces provisional state.
- **DB is the shared state and queue:** Pinia holds instant per-window UI state, derived selectors, and the window's local sync baseline; Dexie rows are the single inbound/outbound state (outbox queue + server mirrors), reactive via `liveQuery` across windows. Queue rows use a unique `messageKey` (dedupe/idempotency) + `group` (ordering/lock); a stale local baseline triggers a full refresh.
- **Snapshot-first, deltas once:** every view can rebuild from a full REST/state read at any time; stream deltas are consumed and materialized once by the sync layer into Dexie shared state, never subscribed/applied per window; live data lives in the DB as shared memory while relevant. Dexie holds materialized documents (rows, live turn document, jobs, records); events only mutate/notify those documents and are never replayed by views.
- **Flexible multi-window UI:** one surface registry defines every surface; each runs in a rail/panel, overlay, page, or its own real browser window (multi-monitor via OS windows). Windows are peers and pin context. Progressive disclosure keeps defaults simple while every configuration stays reachable. No in-page floating window manager.
- **Theme base:** build/router base matches the serving path (`/` for the default project; `/<theme>/` when served under a prefix); API calls target the server origin root independent of the base; the project uses `ui` owner id `default` in the generic UI-state datastore.
- Pre-1.0: no legacy/React/Lit code or compatibility shims.

## Commands (from `ui/default/`)

- Install (Windows): `cmd /c npm install` (or `& "C:\Program Files\nodejs\npm.cmd" install`); exact pins in package.json, lockfile committed.
- Typecheck `tsc --noEmit`, unit tests Vitest, build Vite (worker emitted as a real same-origin asset); exposed through project `package.json` scripts.
- Boundary lint, wrapper allowlist, inverted dependency manifest, contract check live in project `scripts/` and run via the project verify script; root `scripts/` only orchestrates release packaging.

## Docs

- [docs/functional-spec.md](docs/functional-spec.md) - what the UI does (library-agnostic)
- [docs/blueprint.md](docs/blueprint.md) - implementation architecture, slices, checks
- Server contract: [../../server/docs/http-api.md](../../server/docs/http-api.md), [streaming.md](../../server/docs/streaming.md), [ui-datastore.md](../../server/docs/ui-datastore.md)
