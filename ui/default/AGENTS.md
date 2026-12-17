# Default UI project (`ui/default`)

Primary/default UI project for Chronicles Decree (theme id `default`, served at `/`; other UI projects live as siblings under `ui/<theme>/`). Vue 3.5 + strict TypeScript, Vite, Vue Router, Pinia, Dexie 4, RxJS + `@vueuse/rxjs`, `@vueuse/core`, Zod, OpenVue 1.2.0 + `@openvue/themes` (Aura preset), one icon package. Builds into a static theme folder; the server's generic static host serves it (default at `/`, projects at `/<theme>/`).

## Rules

- **Vendor-first (use core PrimeVue-compatible OpenVue directly):** core components first; specialize only when needed and always build on vendor components/subcomponents/props/slots/pass-through (`pt`); use vendor Menubar/Toolbar, PanelMenu/Tabs, DataTable/VirtualScroller/Listbox, Accordion/Panel, SelectButton, FileUpload, Message/InlineMessage, ConfirmDialog, and Popover+Listbox instead of hand-rolling primitives. Visual customization/polish is later; do not hand-roll widgets or a design system. New files under `src/components/ui/` require a wrapper allowlist reason. Aura light/dark only (no variants/contrast/theme designer/custom CSS); semantic tokens only (`--p-content-*`, `--p-message-*`, full-canvas backgrounds, no raw palette backgrounds).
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
- Typecheck `vue-tsc --noEmit` (`npm run typecheck`), unit tests Vitest (`npm test`), build Vite (`npm run build`, worker emitted as a real same-origin asset); `npm run verify` runs typecheck + tests + boundary/allowlist/deps/contract checks. Wire contracts are generated: `npm run contracts:gen` rewrites `src/contracts/wire.generated.ts` from `../../docs/generated/http-contract.json` (regenerate after server route/shape changes; `check:contract` fails on freshness or route/stream parity drift).
- Dev-only mock API: `npm run dev` uses `scripts/mock-api.mjs` (Vite plugin); `npm run mock:server` serves `dist/` + mock API; `npm run mock:smoke` checks the mock contract. Tooling only, never imported by `src/`.
- Browser smoke (not in `verify`/CI): `npx playwright install chromium` once, then `npm run smoke:browser` runs the single happy-path spec in `tests/smoke.spec.ts` against the dev mock on port 4173.
- Boundary lint, wrapper allowlist, inverted dependency manifest, contract check live in project `scripts/` and run via the project verify script; root `scripts/` only orchestrates release packaging.

## Docs

- [docs/functional-spec.md](docs/functional-spec.md) - what the UI does (library-agnostic)
- [docs/blueprint.md](docs/blueprint.md) - implementation architecture, slices, checks
- Server contract: [../../server/docs/http-api.md](../../server/docs/http-api.md), [streaming.md](../../server/docs/streaming.md), [ui-datastore.md](../../server/docs/ui-datastore.md)
- OpenVue API reference: [llms.txt](https://openvue.dev/llms/llms.txt) (index) and [llms-full.txt](https://openvue.dev/llms/llms-full.txt) (full props/events/slots); check before guessing or hand-rolling vendor APIs

## UI/UX Design Rules (Roleplay Chat & Flash LLM)

### Layout & Fluid Scaling
- **No Fixed Widths:** Do not hardcode fixed pixel widths (width: 800px, max-width: 800px) on structural shells or panels. Use fluid layouts (flex, grid, min-width), collapsible sections, or horizontal overflow instead, applying relative max-width percentages sparingly.
- **Grid & Flex First:** Build the primary shell using CSS Grid with `minmax()` and `1fr` tracks (e.g., `grid-template-columns: minmax(260px, 20vw) 1fr minmax(280px, 22vw)`) so panels scale horizontally across viewports.
- **Readable Measure:** Constrain chat text blocks using character units (`max-width: 75ch` to `85ch`) centered inside fluid flex containers.
- **Fluid Reflow:** Use `flex-wrap: wrap` and `clamp()` spacing in toolbars and headers so controls wrap cleanly rather than truncating.
- **Layout Components:** Utilize Openvue (PrimeVue) layout components like Fluid

### Information Hierarchy & Grouping
- **Top-to-Bottom Priority:** Anchor active session context (character, persona, model) at the top edge, the chat stream in the center, and the primary input at the bottom.
- **Group by Scope:** Separate Global settings (API keys, themes) into dedicated app-level pages/modals, while keeping Session controls (swipes, active lore, samplers) accessible in workspace rails/panels.
- **Front-Load Core Actions:** Keep high-frequency chat actions (send, swipe, edit, branch) immediately visible on the main surface. Tuck minor parameter tweaks into collapsible groups.
- **Horizontal Split for Major Sections:** For multi-part pages with large, equal-weight conceptual areas (e.g., Primary Config, Subsections, Advanced), use horizontal splits (side-by-side columns or master-detail panes) and tabs rather than vertical accordions so major sections stay scannable and accessible.

### Containers & State Persistence
- **Locked Viewport Shell:** Set the root app container to `100dvh` with `overflow: hidden`. Only internal content regions (chat stream, drawer forms, lore lists) may scroll independently.
- **Shared Action Region:** Pin one sticky action region per editor/settings surface with dirty indicator, Cancel only when dirty, Save, secondary commands, and separated destructive delete; show inline error + Retry, and conflict Reload/Overwrite only on 409.
- **Preserve Tab/Editor State:** Switching tabs or collapsing panels must never unmount inputs, reset unsaved changes, or lose scroll position.

### Low-Latency (Flash Model) Interaction
- **Non-Blocking UI:** Never lock the prompt input or display full-screen spinners during generation; swap Send to Stop / Stop & Send inline; Enter never stops.
- **Zero Layout Shift:** Maintain stable container geometry during fast token streaming so adjacent action buttons do not jump under the cursor.
- **Optimistic Mutations:** Apply edits, deletes, and branch forks immediately in the UI without confirmation modals or loading states.
