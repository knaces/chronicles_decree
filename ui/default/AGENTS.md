# Default UI project (`ui/default`)

Primary/default UI project for Chronicles Decree (theme id `default`, served at `/`; other UI projects live under `ui/<theme>/`). Vue 3.5 + strict TypeScript, Vite, Vue Router, Pinia, Dexie 4, RxJS + `@vueuse/rxjs`, `@vueuse/core`, Zod, OpenVue 1.2.0 + `@openvue/themes` (Aura preset), one icon package. Builds into a static theme folder served by the server's generic static host.

## Rules
- **Vendor-first:** use core PrimeVue-compatible OpenVue directly (Menubar/Toolbar, PanelMenu/Tabs, DataTable/VirtualScroller/Listbox, Accordion/Panel, SelectButton, FileUpload, Message/InlineMessage, ConfirmDialog, Popover+Listbox); specialize only by composing vendor components/props/slots/`pt`; no hand-rolled widgets/design system. New files under `src/components/ui/` require an allowlist reason. Aura light/dark only; semantic tokens only (`--p-content-*`, `--p-message-*`, full-canvas backgrounds).
- **Layering & sync:** `views/` and `components/` read Pinia stores/actions only (never `sync/`, `fetch`, `EventSource`, `WebSocket`, `SharedWorker`); `stores/` use the sync facade and `contracts/` only; only `sync/` touches Dexie, transport, SSE, the worker, and Zod. One SharedWorker per origin owns outbox drain, REST, SSE, and Dexie writes; tabs/popouts are peers over liveQuery; server is authority (outbox intents, idempotency, Zod-validated responses, server commit replaces provisional state); Pinia holds per-window UI state, Dexie holds shared documents/queue; snapshots rebuild any view, deltas materialize once in sync.
- **Multi-window UI:** one surface registry defines every surface; each runs in a rail/panel, overlay, page, or OS browser window; windows are peers and pin context; no in-page floating window manager; progressive disclosure keeps defaults simple while every configuration stays reachable.
- **Theme & compatibility:** build/router base matches serving path (`/` default, `/<theme>/` under prefix); API calls target server origin root; UI-state owner id is `default`. Pre-1.0: no legacy/React/Lit code or compatibility shims.

## Commands (from `ui/default/`)
- Install: `cmd /c npm install` (Windows); exact pins in `package.json`, lockfile committed.
- Verify: `npm run verify` (typecheck + Vitest + boundary/allowlist/vendor-primitive/deps/contract checks + mock smoke); `npm run typecheck`, `npm test`, `npm run build`.
- Contracts: `npm run contracts:gen` rewrites `src/contracts/wire.generated.ts` from `../../docs/generated/http-contract.json`; `check:contract` fails on freshness/parity drift.
- Tooling/smoke: `npm run dev` (mock API via `scripts/mock-api.mjs`), `npm run mock:server`, `npm run mock:smoke`; `npm run smoke:browser` runs `tests/smoke.spec.ts` against the dev mock on port 4173 (not in verify/CI; `npx playwright install chromium` once).
- Boundary lint, wrapper allowlist, vendor primitive guard (`scripts/check-vendor.mjs` + `vendor-allowlist.json`), inverted dependency manifest, and contract check live in project `scripts/`; root `scripts/` only orchestrates release packaging.

## Docs
- [docs/functional-spec.md](docs/functional-spec.md) - UI behavior (library-agnostic).
- [docs/blueprint.md](docs/blueprint.md) - implementation architecture and checks.
- [docs/design-rules.md](docs/design-rules.md) - layout, hierarchy, state-persistence, low-latency UX rules.
- Server contracts: [http-api.md](../../server/docs/http-api.md), [streaming.md](../../server/docs/streaming.md), [ui-datastore.md](../../server/docs/ui-datastore.md).
- OpenVue API reference: [llms.txt](https://openvue.dev/llms/llms.txt), [llms-full.txt](https://openvue.dev/llms/llms-full.txt); check before guessing/hand-rolling vendor APIs.
