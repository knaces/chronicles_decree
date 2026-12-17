# UI blueprint (Pass 2)

**Purpose.** Implementation architecture for the default UI project (`ui/default/`): pinned stack, folder tree, one-way layering, one SharedWorker sync host, Dexie read models, outbox and stream reducers, generic UI-state client, shell/routes/surfaces, Phase 0 gate, slice order, test budget, and banned patterns. Functional behavior is in [functional-spec.md](functional-spec.md); server contracts are in [../../../server/docs](../../../server/docs/index.md); UI-project convention in [../../AGENTS.md](../../AGENTS.md).

## 1. Stack pins (Phase 0)

- Vue 3.5 + strict TypeScript, Vite, Vue Router, Pinia, Dexie 4, RxJS + `@vueuse/rxjs`, `@vueuse/core`, Zod.
- UI kit: `openvue@1.2.0` + `@openvue/themes` (Aura preset from `@openvue/themes/aura`). OpenVue is the PrimeVue-compatible core kit (same props/slots/themes/pass-through/subcomponent API); no PrimeVue/React/Mantine dependency. Vendor API reference: [llms.txt](https://openvue.dev/llms/llms.txt) (index) and [llms-full.txt](https://openvue.dev/llms/llms-full.txt) (props/events/slots); check before guessing or hand-rolling vendor APIs. `OverlayPanel` is a deprecated alias of `Popover`; use `Popover`.
- Component strategy: use core PrimeVue-compatible OpenVue components directly first; specialize only when needed and always build on vendor components/subcomponents/props/slots/pass-through (`pt`). Visual customization/polish is later (minor UI work); do not hand-roll widgets or a custom design system now. Phase 0 decisions: icon package `@openvue/icons` (vendor set, re-exported via `src/design/icons.ts`); forms use core OpenVue inputs with bounded per-editor draft controllers (no `@openvue/forms`: its 1.2.0 zod resolver subpath points at a missing `@openuxkit/forms` export); no `Chart` in this pass (the OpenVue chart entry needs the uninstalled `chart.js` peer; no statistics panels depend on it yet).
- No axios or fetch wrappers in app code: `fetch` lives only in `sync/transport`. No second state library; no CSS framework beyond the preset and small `design/` styles.

## 2. Folder tree

This is the default project at `ui/default/` (theme id `default`); sibling projects live under `ui/<theme>/` with their own tree.

```text
ui/default/
  AGENTS.md
  docs/                functional-spec.md, blueprint.md
  package.json  tsconfig.json  vite.config.ts  vitest.config.ts  index.html
  scripts/             project build/check scripts (boundary lint, allowlist, manifest, contract check)
  src/
    main.ts
    app/               createApp, router, shell layout, providers, overlay host
    surfaces/          surface registry/hosts: definitions, instance keys, window opener
    contracts/         Zod schemas + inferred TS types (network boundary)
    design/            Aura preset config, app-dark, tokens, global styles
    sync/              ONLY layer touching Dexie/transport/worker/SSE
      worker.ts        SharedWorker entry (real same-origin asset)
      db.ts            Dexie schema + liveQuery helpers
      outbox.ts        enqueue/drain/retry state machine
      streams.ts       SSE client + event reducer
      resync.ts        snapshot/state fetch + reconciliation
      ui-state.ts      generic UI-state client (addresses/revisions/feed)
      transport.ts     fetch wrapper + auth + idempotency headers
      worker-client.ts tab-side port + intent dispatch
      facade.ts        typed intents + observables exposed to stores
      index.ts
    stores/            Pinia: session, chats, chat, chatLorebooks, jobs, uiState, collections, settings, guided, media, health
    views/             route pages (landing, chat, library, settings, popout, auth)
    components/        feature components (no sync imports)
    components/ui/     thin OpenVue wrappers (allowlist required)
    composables/       UI-only composables (useDraft, useHotkeys, useOverlay, ...)
```

## 3. Layering and boundaries

| Layer | May import | Must not |
|---|---|---|
| `components/`, `views/` | `stores/`, `contracts/` (types), `design/`, `components/ui/`, `composables/` | `sync/`, services, `fetch`/`EventSource`/`WebSocket`/`SharedWorker`, Dexie |
| `stores/` | `sync/` facade, `contracts/`, other stores | `fetch`/`EventSource`/`WebSocket`/`SharedWorker`, Dexie, worker APIs |
| `sync/` | Dexie, `contracts/` (runtime Zod), worker/transport APIs, framework-free utilities | `stores/`, `views/`, `components/`, `design/` |
| `contracts/` | `zod` only | app code |
| `components/ui/` | openvue packages, `design/` | `sync/`, `stores/`, `views/` |

Checks wired in this project's `scripts/` and run via its verify script (root verify calls it):

- **Boundary lint:** forbidden imports per layer; no `fetch`/`EventSource`/`WebSocket`/`SharedWorker` outside `sync/`; only `sync/` imports `dexie`.
- **Wrapper allowlist:** every file under `src/components/ui/` has an entry (component + reason) in `src/components/ui/allowlist.json`; missing entry fails. A wrapper must compose vendor components/subcomponents/props/slots/pass-through, never reimplement one.
- **Vendor-first:** core OpenVue/PrimeVue-compatible components are used directly; specializations only when needed and built on the vendor system; customization/polish deferred.
- **Inverted dependency manifest:** every `dependencies` entry in package.json is imported by production code under `src/`; a zero-import runtime dependency fails (no whitelist). Test-only packages live in devDependencies.
- **Contract check:** `scripts/contract-check.mjs` verifies route ids/methods/paths/query/stream metadata, schema resolution, generated-contract freshness (`scripts/gen-contracts.mjs` -> `src/contracts/wire.generated.ts` from `../../docs/generated/http-contract.json`), and full parity against the server contract (every server route present, no extra UI routes, stream flags equal, 164 routes / 0 missing / 0 extra / generated fresh). TS types derive from Zod (`z.infer`).

## 4. SharedWorker sync host

- **Asset:** `sync/worker.ts` is emitted by Vite as a separate real same-origin JS file (worker entry), referenced from app code via `new URL('./sync/worker.ts', import.meta.url)` or the equivalent build entry; classic vs module worker form is verified in Phase 0. Never blob/data URL, never inlined by the static host.
- **Authority:** one SharedWorker per origin owns the outbox drain, all REST/SSE transport, Zod validation of network payloads, and authoritative Dexie writes (canonical rows/images, live tails, jobs, records, health). Tabs open Dexie through the facade only for `liveQuery` reads and outbox/optimistic-row writes; IndexedDB transactions serialize the two connections.
- **Tabs (main routes and `/popout/*`) are identical peers:** connect via `MessagePort`; read Dexie through `liveQuery` observables exposed by `sync/facade` -> Pinia stores (`useObservable`/computed); read health and cursors from `meta`; enqueue outbox rows (and optimistic local rows) in Dexie transactions through the facade. No main-vs-popout behavior split, no lease/heartbeat election, no WebRTC/Web Locks.
- **Worker boot:** open Dexie -> drain outbox -> `GET /capabilities` (version/feature gate; error screen on mismatch) -> subscribe UI-state feed from the stored cursor (or batch read on reset) -> on chat open: fetch `GET /chats/{id}/state` snapshot, replace canonical tables in one transaction -> attach active jobs via `GET /jobs/{id}/events` from stored cursors.
- **Resilience:** tabs keep the port reference and recreate the worker on error (then re-handshake); a worker restart reruns boot; a tab's outbox writes persist in Dexie across restarts.
- **Unsupported browser:** if SharedWorker is missing, show a capability notice screen (Phase 0). No in-tab fallback (D5 closed; old browsers unsupported).

## 5. Dexie schema and read models

| Table | Key / indexes | Holds |
|---|---|---|
| `meta` | key | profile id, capabilities/api version, sync health, UI-state feed cursor, per-job stream cursors, local schema version |
| `chats` | id | chat summary + settings snapshot (from list/state reads) |
| `rows` | `[chatId+id]`; index `[chatId+position]` | canonical chat rows only |
| `images` | `[chatId+id]`; indexes `[chatId+position]`, `[chatId+anchorTurnId]` | canonical image rows |
| `jobs` | id; indexes chatId, state | job mirror (state, phase, retry, target, error) |
| `live` | jobId | materialized live turn document: operation, stages, provisional text per stage, status, cursors (updated by deltas; discarded at terminal/commit) |
| `drafts` | key (`chat:<id>`) | local-only composer drafts `{chatId, text, updatedAt}` |
| `uiState` | `[ui+namespace+key+scope]` | UI-state mirror `{value, revision, schemaVersion, updatedAt, pending}` |
| `outbox` | `++seq`; unique `messageKey`; indexes `[state+seq]`, `[group+state]` | queued intents `{group, messageKey, method/path or action type/payload, state, attempts, retryAt, error}` |
| `records` | `[kind+id]`; index kind | entity mirrors (universes, characters, lorebooks, chat lorebooks, promptbook, quick replies, regex, connections, profile/config, users, backups, shared, seeds) |
| `extensions` | `[chatId+extUid+namespace+entry]` | canonical mirror of chat extension-store records `{value, revision, updatedAt}` |

- **Canonical vs transient:** `rows`/`images`/`chats` are server state replaced on snapshot/commit; `live`/`jobs`/`drafts`/`outbox`/`meta` are client state; `uiState`/`records` are revisioned mirrors. State outside executed entities (e.g. config/effective) lives in `records` with kind `config`.
- **Writes:** only `sync/` opens Dexie. Tabs write outbox rows + local optimistic rows (uiState/records) in one transaction through the facade; the worker writes canonical rows, live tails, jobs, records from validated responses/events.
- **DB is the shared state/queue layer:** every tab/window reads and writes the same Dexie rows; Dexie transactions replace races. Inbound server changes and outbound intents both land as rows observed via `liveQuery` (no custom cross-window messaging). Pinia holds instant per-window UI state, derived selectors, and the window's local sync baseline; it never keeps a second copy of shared data.
- **Snapshot baseline, delta materialization:** every view can rebuild from a full REST read at any time (`GET /chats/{id}/state`, record reads, `POST /ui-state/read`); snapshots are the baseline, never a recovery-only path. SSE deltas are an optimization over the same REST/SSE operations, consumed once by the sync layer and materialized into Dexie rows so no window handles its own connection or deltas. A gap, stale baseline, or epoch mismatch abandons deltas and replaces from a snapshot.
- **Documents first, events as mutations:** Dexie stores materialized documents (rows, images, live turn document, jobs, UI state, records); views/stores read those documents reactively via `liveQuery`. Stream events are mutation notifications/transport applied once by the sync layer to the relevant document; the client keeps no event history (only resume cursors). On commit the canonical rows become the document and the live document is dropped.
- **Observables:** facade exposes `observeChatRows`, `observeLiveTail`, `observeJobs`, `observeUiState`, `observeRecords`, `observeHealth`; stores wrap with `useObservable`, components read stores only.
- **Replacement rules:** snapshot/state reads replace canonical records by id (delete rows not in the authoritative window only when the fetch is authoritative for that scope); commits upsert by id and remove provisional state; dedupe by row id always.

## 6. Outbox

- **Enqueue:** via facade in the same Dexie transaction as the optimistic local change (or as the attempt record for streaming). `messageKey` is semantic (`chat:<id>:send:<clientIntentId>`, `ui:<ns>:<key>:<scope>`, `record:<kind>:<id>`): re-enqueue updates the pending row instead of duplicating. `seq` auto-increments.
- **Shared queued-message envelope:** outbox rows and server owner-queue entries share the shape `{owner, type, payload, messageKey/Idempotency-Key, group/seq, state}`. The server queue is authoritative for ordering/execution/dedupe; the outbox owns client delivery order, retry, and dedupe. Queued action types: chat `send|regenerate|continue|party|cancel|image|image.regenerate`; entity `image.generate|cancel`; guided `card|cancel`.
- **Two identifiers, two jobs:** unique `messageKey` (dedupe/idempotency; sent as `Idempotency-Key`; duplicates collapse or replay) and `group` (ordering/lock identity; one `inflight` per group prevents concurrent requests for that owner/concern). The worker claims the group lock by transactionally flipping a row to `inflight` before network I/O, so two windows or a reload cannot both drain the same group.
- **Ordering group:** `chat:<id>:turn`, `chat:<id>:meta`, `ui:<namespace>`, `record:<kind>:<id>`. The worker drains strictly by `seq` within a group (one inflight per group); groups run independently. Stop & Send queues `cancel` then `send` in the same group.
- **Reactive queue state:** pending/queued state is rows -- `outbox` (pending/inflight/failed) for the client queue, `jobs`/`live` mirrors and the state snapshot for the server queue. `liveQuery` makes queue existence/state reactive in every window without an in-memory queue; terminal rows prune after retention.
- **State machine:** `pending -> inflight -> done | failed`.
  - Retryable (network, 5xx, 429): exponential backoff + jitter; attempts and `retryAt` recorded; group pauses until retry time.
  - Permanent (4xx): `failed`, group pauses until an explicit retry/discard from a store action; the UI surfaces the error (draft kept for sends, inline error in editors).
  - 409 conflict: handled by intent type (UI-state patch: refetch current row, reapply patch <= 3 attempts; value writes surface conflict; editors show Reload/Overwrite).
  - Streaming intents stay `inflight` for the whole stream and complete on the terminal event; transport loss returns them to pending and the worker reattaches.
- **Reconnect/reconcile:** drain pending/inflight in group order, then fetch authoritative state snapshots (`GET /chats/{id}/state`, affected record reads) and replace mirrors; `job_lost` marks the intent failed and triggers resync; `done` rows are pruned after a bounded retention window.
- **Scope:** all mutating requests (entity saves, commands, UI-state writes, uploads) are outbox intents; no component or store calls fetch. Multipart uploads are intents too (worker sends the body, no stream).

## 7. Streams and state application

- **Snapshot-first:** a view can rebuild itself by calling the full state read at any time (REST pull); deltas are a store optimization, not a view requirement. Live data is materialized in Dexie shared tables once; Pinia reads it reactively.
- **Action submission:** `POST /<owner>/actions` with `Accept: text/event-stream`, `Idempotency-Key`, and Zod-built `{type, payload}`; without SSE the response is `202 {action}`. **Attach:** `GET /jobs/{id}/events` with `Last-Event-ID` cursor.
- **Frame parsing (worker):** `id:`/`event:`/`data:` -> JSON -> Zod discriminated union of event payloads. Unknown event names are ignored; malformed frames terminate the stream with an error and trigger a resync.
- **Event application (one module, mutates documents):** events are never stored as a view log or replayed by views; each mutates the materialized document (rows/live turn/job/artifacts) in one Dexie transaction.
  - `start`: create job mirror + live tail (stages, targets).
  - `commit`: in one transaction upsert canonical rows by id, drop matching provisional boundary/stage state, keep live stages still active, update chat summary; dedupe by id.
  - `delta`/`retract`: mutate the live turn document only; coalesce writes ~40 ms per job; retraction counts apply to the coalesced buffer; flush before commit/stage end/terminal.
  - `stage`: update live stage status; terminal stage clears its provisional text; attempt error stored for display.
  - `artifact`: upsert image row or guided artifact into job/live state.
  - `snapshot`: replace job-local state (stages, provisional text, committed row ids, artifacts) and set the job cursor to snapshot seq.
  - `throttled`: update job retry fields. Terminal (`job_done`/`cancelled`/`error`): mark job terminal, clear live tail, reconcile affected records (or refetch state); `job_lost` -> resync.
- **Cancel (queued action):** Stop enqueues a `cancel` action through the outbox in the same owner group (no separate route); Stop & Send enqueues `cancel` then `send` in order and the server starts the send after settlement; a local AbortController abort only detaches the read; the stream stays readable to its terminal event; Stop targets text actions only.
- **Display projection (stores):** turns are derived from canonical boundary rows plus the live tail overlay; never stored as canonical.
- **Chat open/resync:** `GET /chats/{id}/state` -> replace chat summary/settings, newest rows page, newest images page, and active job records in one Dexie transaction; older history/images paged through REST; active jobs attach via `GET /jobs/{id}/events`.
- **Idempotent sends:** the send intent generates `clientIntentId` and uses it for `messageKey` and `Idempotency-Key`; retries reuse it; draft is cleared only after acceptance (per functional spec).

## 8. Generic UI-state client (Pinia + Dexie layer)

- **Namespaces owned by this UI:** `ui.layout` (rails/panels open state, workspace prefs, host assignments), `ui.prefs` (light/dark, composer confirm-stop, history filters/sort, quick-reply send pref, debug toggles), `ui.editor` (last selection/tab per surface), `ui.surfaces` (per-surface view state keyed by context scope), `ui.windows` (open window/instance records and placeholder slots), plus chat/entity-scoped rows (`scope = chat:<id> | <kind>:<id>`). Only UI data lives here, never chat/turn state.
- The sync layer supplies its constant `ui` owner id; addresses are `(ui, namespace, key, scope)` (same compound-key pattern as the chat extension store).
- **Read:** facade observes `uiState` in Dexie; `useUiStateStore` exposes typed refs with defaults; reads never create rows.
- **Write:** optimistic Dexie update (pending marker) + outbox `PUT` (value or RFC 7396 patch) with the mirrored revision; server echo (response or feed) updates value/revision and clears pending; conflicts follow outbox rules. Prefer sparse patches/rows over whole-object writes.
- **Feed:** worker subscribes `GET /ui-state/events?after=` from the meta cursor; put/delete/scope-removed events update Dexie; `reset` triggers `POST /ui-state/read` for known addresses then resumes; the feed is the only cross-client notification path.
- **Local sync baseline:** worker cursors live in `meta`; each window/Pinia store also keeps its own last-applied baseline (feed/stream cursor or history position). Because rows are shared and `liveQuery` pushes updates, a window whose baseline falls outside rolling-history retention or sees an epoch/seq gap triggers a full refresh (`POST /ui-state/read`, `GET /chats/{id}/state`, or stream `snapshot`) instead of merging missed deltas.
- **Entity-scoped rows** use entity scope and disappear through server cleanup events when the entity is deleted.
- Components never call routes or Dexie; revisions/conflicts/retries exist only in `sync/`.

## 9. App shell, routes, surfaces, vendor usage

- **Routes:** `/` landing/explorer; `/chat/:id` workspace; `/library/:kind` (`universes|characters|lorebook|promptbook`); `/settings/:tab`; `/popout/:surface` (query `chat`, `tab`, `turn`); auth routes `/login`, `/setup`, `/invite/:token`. Routes are relative to the project base (`/` default; `/<theme>/` under a prefix); build/router base (`import.meta.env.BASE_URL`) matches the serving path, while API calls target the server origin root. Any page route can also open in its own browser window (no master window). Pathless layouts: main shell vs minimal popout shell (renders only its surface host).
- **Surface registry (`src/surfaces/`):** one definition per surface: `{id, title(ctx), contexts, hosts, defaultHost, instanceKey(ctx), load()}`; hosts are `rail-left | rail-right | overlay | page | window`; instance key is singleton or keyed by context (`chat:<id>`, `entity:<kind>:<id>`, `turn:<id>`); bodies lazy-load with Skeleton and an Error+Retry fallback. The registry is the only surface list; openers, placeholder slots, and `/popout` resolve through it.
- **Windows (multi-monitor):** real browser windows (`window.open` on the passive `/popout/<surface>` or page route) are the multi-monitor mechanism; OS handles placement/geometry. Windows are peers (same worker/Dexie/outbox facade), pin context, and never retarget. Re-opening focuses an existing tracked window when allowed, else reuses the instance state key. Rail panels show "Popped out" placeholders tracked in `ui.windows`. Open-window restore happens from a user action (popup rules). No in-page floating manager/geometry/z-order; persist only open instances, host choices, and per-surface view state.
- **Shell:** header + fixed/collapsible rails via container queries; narrow uses one overlay Drawer at a time; overlay stack (Dialog/ConfirmDialog/Drawer/Toast/lightbox) closes topmost on Esc with focus trap and return.
- **Flexibility:** progressive disclosure -- primary controls first; secondary panels/advanced fields reachable from menus, the command palette, or "Advanced"; every server capability has a UI path; host choice (dock/overlay/window) is user-selectable where the surface definition allows.
- **Stores (Pinia):** session/auth, chats (list/summaries), chat (active chat, rows/live projection, composer state, drafts, search), chatLorebooks (chat-scoped lorebook books/entries observed from Dexie records with per-chat loading/error state and invalidation hooks), jobs (records, queue, notifications, dock, toasts), uiState, collections (factory per kind + workspace draft/conflict state), settings/config (effective profile, defaults, seeds, connections), guided (dialog requests), media, extensions (extension-store viewer), health.
- **Surface hosts:** rails/panels (party, lore, queue, notifications, media strip), overlays (lightbox, media inspector, search browser, context inspector, turn details, starred, extension data viewer, guided dialog, payload preview), pages (landing, chat, library, settings), windows (history/search, party, media, notifications/queue, chat settings, context, turn detail, starred, lorebook, extension data viewer, debug, settings tab, chat/library/settings pages).
- **OpenVue usage:** use core components directly (import from `openvue`; theme wrapper in `design/`; no deep imports); specialize only by composing vendor components/subcomponents/props/slots/pass-through (`pt`); customization/polish deferred.
- **UX layout rules:** follow the `ui/default/AGENTS.md` UI/UX Design Rules: locked `100dvh` viewport root with internal scroll regions (auth/not-found gates scroll inside), fluid `minmax()`/`1fr` grids (no fixed structural pixel widths), readable 75-85ch chat measure, pinned editor action footers outside scroll, preserved tab state (`<KeepAlive>` + scroll restore), non-blocking send->stop, stable button geometry. Product invariants (destructive confirm counts, server-authoritative rows/outbox, no optimistic canonical rows) take precedence over generic optimistic-UI guidance.
- **Chunk splitting:** Vite 8/rolldown `build.rolldownOptions.output.codeSplitting` vendor groups plus lazy settings tab pages and lazy self-dialog surfaces (`defineAsyncComponent` + store open flags in `OverlayHost`); keep every emitted JS chunk <= 500 kB with no ineffective-dynamic-import warnings.

| Vendor component | Real role in this UI |
|---|---|
| DataTable | collection rows, history hits, users list (selection, virtual scroll) |
| ContextMenu / Menu | row kebab actions, slash/menu groups, overflow menus |
| Dialog / ConfirmDialog / Drawer | confirms, guided dialog, inspector, lightbox shell, narrow rail drawers |
| Toast | terminal job toasts, transient action results |
| Splitter | collection list/detail clamps, lorebook 3-pane (not window geometry) |
| Tabs | settings pages, chat-settings tabs, editor sections |
| Tree / TreeTable | lorebook book/entry tree, cast/regex grouping |
| FileUpload | shared folders, gallery uploads, bundle import |
| DatePicker | search/date filters, backup/audit dates |
| Chart | usage/budget/statistics panels |
| Select / MultiSelect / AutoComplete | connection/model/picker inputs, filters, tags |
| Skeleton | list/detail loading placeholders |
| Tooltip | icon buttons, disabled reasons, badges |
| Popover | badge overflow/details popovers, context/budget popovers, quick-reply overflow (replaces deprecated `OverlayPanel` alias) |

- **Kitchen sink:** a dev route exercises every vendor component in its real role; the import-pattern table is finalized there in Phase 0.
- **Theme:** Aura preset configured once in `design/`; light/dark toggles `app-dark`; preference stored in `ui.prefs`; no theme designer/custom CSS. Contrast mode dropped (D6).

## 10. Phase 0 gate (before any screen)

1. Install pinned packages from the roadmap package list (`npm install` in `ui/` with lockfile committed; `go get` in `server/`), exact pins in `package.json`; strict TS; Vite, Vue Router, Pinia, Dexie, RxJS/`@vueuse/rxjs`, `@vueuse/core` wired; app boots to the shell.
2. OpenVue 1.2.0 + Aura preset + `app-dark` renders the shell; kitchen-sink route exercises every vendor component in its real role; import patterns recorded in section 9.
3. Checks wired: boundary lint; inverted dependency manifest; wrapper allowlist; contract check (server docsgen comparison activates once a machine-readable contract is emitted).
4. Static-host proof: build; the Go server serves the default theme at `/` and its worker asset at its real URL; `/<theme>/` prefix routing resolves to a theme folder's files/index (verified with a second stub theme folder) and API routes always win; SPA fallback only for HTML; two tabs/windows share one worker (counter test proves a single worker and one Dexie writer); cache headers verified.
5. Sync smoke: capabilities handshake; outbox drains a probe write; UI-state read/write round-trips through the feed.

## 11. Build order and slices

Each slice ends green on `tsc --noEmit`, Vitest, boundary/allowlist/manifest/contract checks, and at most a few targeted browser smoke flows.

- **S1 Sync engine:** Zod contracts (auth/session, chats, state snapshot, stream events, jobs, UI state, records); Dexie schema; outbox state machine; worker host; stream reducer; resync; UI-state client. Unit-tested without UI.
- **S2 Shell + chat:** landing/explorer, chat workspace, rows/turns/variants/actions, history paging + search browser, composer send/stream/stop/draft/error, job mirror basics, health/reconnect. Browser smoke: send/stream/stop + reload resync.
- **S3 Settings IA + collections:** CollectionWorkspace template (draft/guard/conflict/commands/bulk) + entity collections (universes, characters, lorebook, promptbook, quick replies, regex, connections/roles, images defaults, scroll, queue, defaults, guided overrides, profile/account, shared, users/system/backup), split into template+collections then remaining settings/admin.
- **S4 Surfaces:** guided dialog, media/lightbox/galleries, multi-window surface host/popouts, extension data viewer, job dock/queue/notifications, context inspector, debug.
- **S5 Cutover:** docs/packaging, smoke + happy flows only, legacy removal and final static-host verification.

## 12. Test budget and verification

- **Vitest:** outbox state machine, stream event reducer (commit replace, snapshot gap, retraction, terminal), contracts, resync, UI-state conflict/patch retry, store selectors (turn projection, variants), editor draft/baseline/guard state, guided request store. Component/a11y tests (`happy-dom` + `@vue/test-utils`) for critical behavior (editor conflict/guard, composer send states, job dock transitions, shell landmarks/skip links, ChatView live-region announcements, ChatHistory log/toolbar/`aria-busy`, LiveTurn/LiveStageRow `aria-busy`, MessageCard accessible labels/Popover overflow) using store/state fixtures, no network.
- **Browser smoke:** <= 10 happy-path flows total, run at slice exits: send/stream/stop + reload resync; error/retry/`job_lost`; history jump/search; settings save/conflict; collection draft guard; guided preview/generate/insert; image generate/lightbox; multi-window (chat + popout surface in a second window share one worker/Dexie and see each other's commits); login/multi-user setup; admin backup stage (if changed). Pinned smoke owner: `tests/smoke.spec.ts` (`npm run smoke:browser`, Playwright + Chromium against the dev mock, outside `verify`/CI).
- No per-feature browser suites, visual baselines, expected-fail registries, coverage floors, or back-to-back parity runs.

## 13. Banned patterns

- `fetch`/`EventSource`/`WebSocket`/`SharedWorker`/`XMLHttpRequest` in components, views, or stores; `dexie` imports outside `sync/`.
- Direct canonical writes from components; optimistic canonical rows; text deltas as state truth; rendering rows without server ids after commit.
- A second transport; a second state library; per-tab sync connection or leader election; WebRTC/Web Locks; main-vs-popout split.
- SharedWorker loaded from a blob/data URL or inlined; assuming SPA fallback for worker/assets.
- Duplicating server rules in the UI (client validation is UX only), silent fallbacks/error swallowing, `any` at network boundaries, unvalidated JSON into Dexie.
- Reimplementing a vendor component without an allowlist reason; custom theme/CSS engine; in-page floating window manager/geometry/z-order; treating popout windows as a separate state owner or non-peer; client queueing of multiple prompts against server job state; permanently hiding a server capability from configuration.
- Per-window stream/delta subscriptions or view-owned SSE/transports; views that assume deltas were observed instead of reading materialized rows or refetching state.
- Importing legacy/React/Lit/Mantine code; tests that assert layout internals, baselines, or expected-fail registries.

## 14. Phase 0 decisions (resolved)

- Icon package: `@openvue/icons` (vendor set). Forms: core OpenVue inputs + bounded draft/edit controllers in the collections/lorebook/settings kits; `@openvue/forms` omitted (1.2.0 zod resolver subpath points at a missing `@openuxkit/forms` export). `Chart` omitted until a chart consumer needs the `chart.js` peer.
- Optional polish (W6): `Popover` replaces deprecated `OverlayPanel`; self-dialog surfaces are lazy `defineAsyncComponent` modules mounted on store open flags; SettingsView tabs are lazy per-tab chunks with `<KeepAlive>` + scroll restore; Vite 8/rolldown `codeSplitting` vendor groups keep chunks <= 500 kB; a11y component tests use happy-dom + `@vue/test-utils` (no axe dependency; Playwright is dev-only for the pinned `tests/smoke.spec.ts` happy-path smoke, outside `verify`/CI). UX layout rules live in `ui/default/AGENTS.md` and are applied in `app.css`/views; product invariants (destructive confirms, server-authoritative rows/outbox) override the generic optimistic-UI guide.
- Server contract alignment landed: `docsgen` emits `docs/generated/http-contract.json`; `scripts/gen-contracts.mjs` generates `src/contracts/wire.generated.ts` (loose read schemas `<Name>Schema`, strict request schemas `<Name>StrictSchema`, curated overrides for the two custom-marshaler shapes and named scalar aliases); `route-table.json` covers all 164 server routes; `scripts/contract-check.mjs` fails on stale generated output or route/stream parity drift (`npm run contracts:gen` regenerates). `src/contracts/{common,uistate}.ts` keep hand primitives/constants only. Mock-only affordances with no server route are hidden/removed (image row edit/delete/move, gallery primary/universe imagine, shared-folder writes, entity duplicate/reset, invitation list/create/delete, account display name/note, connection duplicate/client-info, defaults import, backup download/restore-cancel/sqlite summary, quick-reply import/export); profile regex rule-level add/edit/duplicate/delete/enable runs client-side over the whole-set PUT and quick-reply bulk delete runs per item.
- SharedWorker unsupported browser: capability notice screen only (D5 closed; no in-tab fallback; old browsers unsupported).
- Theme contrast mode: dropped; light/dark only (D6).
- Window geometry is OS/browser-managed; persist the open instance set, host choices, and per-surface state; optional size hints only, never in-page geometry emulation.
- Dev-only mock API (`scripts/mock-api.mjs` + `mock-contract.mjs` + `mock-chat.mjs` + `mock-state.mjs` + `mock-uistate.mjs` + `mock-server.mjs` + `mock-smoke.mjs`, wired into Vite dev/preview): in-memory implementation of the generated contract + `route-table.json` (all 164 routes; strict request/response schema validation; cookie auth with seeded account `admin`/`admin` and no seeded session; SSE action/job/ui-state streams; multipart/raw entity-media uploads); `npm run mock:smoke` covers the flows. Tooling only, never imported by `src/` or shipped; dev simplifications (shared profile space, canned provider replies, synthetic PNG) are mock-only. Wire contracts are never mock-derived; server docsgen -> `wire.generated.ts` is the single contract source.
- Tests: Vitest node env for pure logic/stores/sync; per-file `happy-dom` available for component tests; `fake-indexeddb` for Dexie sync tests. Mock state is process-memory only (reset on server restart).
