# UI blueprint
**Purpose.** Implementation architecture for the default UI project (`ui/default/`): stack, layering, one SharedWorker sync host, Dexie read models, outbox/streams, UI-state client, shell/routes/surfaces, shared editor contracts, checks, and banned patterns. Functional behavior is in [functional-spec.md](functional-spec.md); server contracts are in [../../../server/docs/index.md](../../../server/docs/index.md); UI-project convention in [../../AGENTS.md](../../AGENTS.md).

## 1. Stack and boundaries
- **Stack:** Vue 3.5 + strict TypeScript, Vite, Vue Router, Pinia, Dexie 4, RxJS + `@vueuse/rxjs`, `@vueuse/core`, Zod, `openvue@1.2.0` + `@openvue/themes` (Aura preset), `@openvue/icons` re-exported via `src/design/icons.ts`; no PrimeVue/React/Lit/Mantine; no `@openvue/forms` (bounded draft controllers over core inputs); no `Chart` or statistics panels; no axios/fetch wrappers outside `sync/`.
- **Theme/vendor:** Aura light/dark only via `app-dark` (no variants, contrast mode, theme designer, custom CSS); semantic tokens only (`--p-content-*`, `--p-message-*`, full-canvas backgrounds, no raw palette backgrounds); vendor-first OpenVue, specialize only by composing props/slots/pass-through; wrappers live in `src/components/ui/` with an `allowlist.json` reason.
- **Vendor replacements (no hand-rolled primitives):** Menubar/Toolbar (desktop nav), PanelMenu/Tabs (settings/library/editor nav), DataTable/VirtualScroller/Listbox (collections/lists), Accordion/Panel (disclosures), SelectButton (segmented), FileUpload (multipart inputs), Message/InlineMessage (alerts), `useConfirm`/ConfirmDialog, Popover+Listbox (menus/pickers), Splitter, Toast, Tooltip, DatePicker, Menu/ContextMenu, Skeleton, AutoComplete/MultiSelect/Select.

| Layer | May import | Must not |
|---|---|---|
| `components/`, `views/` | `stores/`, `contracts/` (types), `design/`, `components/ui/`, `composables/` | `sync/`, `fetch`/`EventSource`/`WebSocket`/`SharedWorker`, Dexie |
| `stores/` | `sync/` facade, `contracts/`, other stores | transport/worker APIs, Dexie |
| `sync/` | Dexie, `contracts/` runtime Zod, worker/transport APIs, framework-free utilities | `stores/`, `views/`, `components/`, `design/` |
| `contracts/` | `zod` only | app code |
| `components/ui/` | openvue packages, `design/` | `sync/`, `stores/`, `views/` |

- **Checks (project `scripts/` via `npm run verify`):** boundary lint; wrapper allowlist; vendor primitive guard (`check-vendor.mjs` flags raw details/select/textarea/input/file and hand-rolled `role="listbox"` outside `scripts/vendor-allowlist.json`); inverted dependency manifest (every runtime dependency imported under `src/`); contract check (`contract-check.mjs` verifies generated contracts from `docs/generated/http-contract.json` via `gen-contracts.mjs` -> `src/contracts/wire.generated.ts`, route/query/stream parity, strict request schemas; TS types `z.infer` from Zod); mock smoke (`mock-smoke.mjs` strict request/response + fixture/validator negative checks).

## 2. Folder tree

```text
ui/default/
  AGENTS.md  docs/  scripts/  index.html  package.json  tsconfig.json  vite/vitest config
  src/
    main.ts  App.vue
    app/              createApp, router, ShellLayout, guards, providers
    surfaces/         registry/types/urls/windows/overlay + SurfaceHost
    contracts/        Zod schemas + inferred types; generated wire contract
    design/           Aura preset, tokens, app styles, icons, theme
    sync/             ONLY layer touching Dexie/transport/worker/SSE
    stores/           Pinia read models/actions (session, chats, chat, chatLorebooks, jobs, uiState, tour, collections, settings, guided, media, health, extensions)
    views/            route pages (landing, chat, library, settings, popout, auth, kitchen sink)
    components/       feature components (chat, collections, lorebook, guided, jobs, media, settings, shell, surfaces)
    components/ui/    thin allowlisted OpenVue wrappers
    composables/      UI-only composables (drafts/guards, hotkeys, spotlight, theme, format)
```

## 3. SharedWorker sync host and Dexie

- **Asset:** `sync/worker.ts` emits a real same-origin JS worker asset (never blob/data URL, never inlined); a browser without SharedWorker gets a capability notice screen only (no in-tab fallback).
- **Authority:** one SharedWorker per origin owns outbox drain, REST/SSE transport, Zod validation, and authoritative Dexie writes; tabs and `/popout/*` windows are identical peers using the facade + `liveQuery`; no main/popout split, lease, heartbeat, or leader election.
- **Boot:** open Dexie -> drain outbox -> `GET /capabilities` gate (error screen on mismatch) -> subscribe UI-state feed from stored cursor (batch read on reset) -> chat open `GET /chats/{id}/state` replaces canonical tables in one transaction -> attach active jobs from stored cursors; worker restart recreates/re-handshakes; resync triggers live in worker/reducer; outbox/drafts survive auth expiry/reload/logout.

| Table | Key / indexes | Holds |
|---|---|---|
| `meta` | key | profile id, capabilities, health, feed/stream cursors, schema version |
| `chats` | id | chat summary + settings snapshot |
| `rows` | `[chatId+id]`, `[chatId+position]` | canonical chat rows |
| `images` | `[chatId+id]`, `[chatId+position]`, `[chatId+anchorTurnId]` | canonical image rows |
| `jobs` | id, chatId, state | job mirror (state/phase/retry/target/error) |
| `live` | jobId | materialized live turn document (operation, stages, provisional text, status, cursors) |
| `drafts` | key `chat:<id>` | local composer drafts |
| `uiState` | `[ui+namespace+key+scope]` | UI-state mirror (value, revision, pending) |
| `outbox` | `++seq`, unique `messageKey`, `[state+seq]`, `[group+state]` | queued intents (group, messageKey, action/request, state, attempts, retryAt, error) |
| `records` | `[kind+id]`, kind | entity mirrors (universes, characters, lorebooks, chat lorebooks, promptbook, quick replies, regex, connections, profile config, users, backups, shared, seeds, guided) |
| `extensions` | `[chatId+extUid+namespace+entry]` | extension-store record mirrors (value, revision, updatedAt) |

- **Read/write rules:** only `sync/` opens Dexie; canonical tables are replaced on snapshots/commits; live/jobs/drafts/outbox/meta are client state; uiState/records are revisioned mirrors; Pinia holds only per-window UI state/selectors/local baseline, never a second shared copy; non-reactive parallel store caches are replaced by records/liveQuery. Chat snapshot derives from `ChatStateResponse` including overlay `stages` mirrored in the `chat_stages` record (select/remove responses patch the stage + canonical row).
- **Snapshot-first, documents:** every view rebuilds from REST/state reads; snapshots are baseline not recovery; deltas/events are consumed once by `sync/` and materialize documents (rows, live turn, jobs, records); views read documents via `observeChatRows`/`observeLiveTail`/`observeJobs`/`observeUiState`/`observeRecords`/`observeHealth`; events are never replayed by views; commit upserts canonical rows and drops provisional state; a stale baseline/epoch gap triggers full refresh; resync snapshot never drops paged history; `commit` updates chat summary.

## 4. Outbox, streams, UI-state client

- **Outbox envelope:** rows/queued-action messages share `{owner, type, payload, messageKey/Idempotency-Key, group/seq, state}`; `messageKey` dedupes/replays; `group` locks one inflight at a time (transaction flip before I/O); ordering groups `chat:<id>:turn`, `chat:<id>:meta`, `ui:<namespace>`, `record:<kind>:<id>`; Stop & Send enqueues cancel then send in the same group with cancel applied immediately in a separate group; states `pending -> inflight -> done | failed`; retryable (network/5xx/429) exponential backoff + jitter; permanent 4xx fails pausing the group until explicit retry/discard; 409 handled per intent; streams stay inflight until terminal; reconnect drains then snapshots; retryFailed/discardFailed exposed to UI.
- **Scope:** every mutating request is an outbox intent (commands, multipart uploads, UI-state writes, entity saves); no component/store calls transport; queue state is reactive rows (`outbox`, `jobs`, `live`); terminal rows prune after retention; drafts/outbox persist on auth expiry/logout.
- **Streams:** action submission `POST /<owner>/actions` accepts `text/event-stream` with `Idempotency-Key` (JSON 202 `{action}` without SSE); attach `GET /jobs/{id}/events` with `Last-Event-ID`; worker parses `id:`/`event:`/`data:` into a Zod union, ignores unknown events, malformed frames terminate + resync; event application mutates documents once: `start`, `commit` (upsert rows, drop provisional, update summary, dedupe), `delta`/`retract`, `stage`, `artifact`, `snapshot`, `throttled`, terminal, `job_lost`; cancel is a queued `cancel` action; local abort only detaches; turns derive from boundary rows + live overlay; idempotent sends reuse `clientIntentId`.
- **UI-state client:** namespaces `ui.layout`, `ui.prefs`, `ui.editor`, `ui.surfaces`, `ui.windows` + chat/entity-scoped rows (`scope = chat:<id> | <kind>:<id>`); address `(ui, namespace, key, scope)`; reads never create rows; write = optimistic Dexie update + outbox PUT (value or RFC 7396 patch) with revision; feed `GET /ui-state/events?after=` updates Dexie / triggers `POST /ui-state/read` on reset; theme preference lives in `ui.prefs`; hydration marker `META_UI_STATE_HYDRATED` (`meta['uiState:hydrated']`, deleted before replace reads/logout and set after a successful read) exposes `sync.observeUiStateHydrated()` -> `useUiStateStore.hydrated`; baseline gap triggers refresh; entity-scoped rows clean on delete; UI-state rows hold UI data only.

## 5. Shell, routes, surfaces, editors

- **Routes/base:** routes are relative to the serving base (`/` default, `/<theme>/` under prefix) while API calls target the server origin root: `/` landing, `/chat/:id`, `/library/:kind`, `/connections`, `/quick-replies`, `/profile`, `/account`, `/users` (admin-only meta gate), `/settings/:tab?`, `/popout/:surface`, auth routes, kitchen sink; pathless shell vs minimal popout layout; page routes open directly in new browser windows.
- **Surface registry:** one definition per surface (`id`, `title(ctx)`, `contexts`, `hosts`, `defaultHost`, `instanceKey(ctx)`, lazy `load`, `selfDialog`); instance keys are singleton/chat/entity/turn keyed; hosts are `rail-left | rail-right | overlay | page | window`; overlay stack closes topmost on Esc with focus trap/return; closing a window/popout restores its prior host.
- **Navigation/shell:** one nav destination registry feeds header/GlobalMenu/Spotlight/settings/hotkeys; primary nav = Chats, Universes, Characters, Lorebooks, Promptbook, Connections, Quick replies, Settings via Menubar/Toolbar collapsed below breakpoint; New chat is a top-right primary button (`/?new=1`); user menu = Profile, Account, Users (admin), Shortcuts, Restore open windows, Log out; chat intercepts only `/settings/*` for the overlay; rails as tab sets (left Party/Lore/Queue, right Notifications/Media) with badges, single instance, bounded KeepAlive, popout placeholder; context bar (turn ordinal/branch/sync, history/turn count, jump-to-latest, rail toggles with badges); main bar chat actions + one global menu trigger; no duplicate Settings/Shortcuts/theme/logout surfaces; settings overlay shell never remounts workspace; container-query responsive ladder; first-launch tour = `TourOverlay.vue` (vendor Popover + Button, non-modal, highlight ring) reading the `tour` store + pure `components/shell/tour-steps.ts` scope registry, auto-start gated on `ui.hydrated && !ui.prefs.tourSeen`, replay wired from `ShortcutHelp` -> `ShellLayout.startTourReplay`, global Escape chain dismisses last.
- **Surface reachability:** registry entries for context inspector, turn detail, extension data viewer, starred notes, lorebook, payload preview, chat settings, debug, media inspector/lightbox, guided; context/turn/extensions/debug reachable from turn/chat/debug flows; one debug owner = settings Debug page + diagnostics surface reachable from it and from chat/turn.
- **Shared settings/editor shell:** one sticky action region per surface (dirty indicator, Cancel only when dirty, Save, secondary commands, separated destructive delete, inline error + Retry; conflict Reload/Overwrite only on 409); persistent top-right close/back (nowrap secondary button) and route-leave dirty guard shared by SettingsView and the top-level page scaffold (`components/shell/PageScaffold.vue` + `composables/usePageLeaveGuard.ts`); clean close/back/Escape; preserve tab/editor state via bounded KeepAlive/v-show/Tabs, no remount or key churn (including chat param changes, guided reopen, scenario expansion).
- **Draft/forms architecture:** one draft per edited entity/channel; dirty = diff from baseline; save adopts server echo; edits during save stay dirty; save blocked in flight; one Save/Discard/Stay guard (multi-dirty Save all/Discard all/Stay); unload guard only for dirty editor drafts; clean surfaces adopt external changes, dirty hold; secrets/users last-write-wins; structured editors for raw-JSON profile domains; shared scope picker with explicit "All surfaces" mapped to `[]`; correct chat connection filters (`type === 'chat'`).
- **Feature wiring contracts:** shared entry editor foundation with variant defaults/hidden overrides and Form/JSON segmented control inside General; live key/title, Priority top group for prompt order/trimming rank vs UI entry list reorder (no Position form field), trigger groups Turn/Keyword (fuzzy + match window + collapsible BM25 fallback Panel)/Probability, recursion separate, collapsible instruction-set Panels with section collapse-all; scenario scope removed, scenario `image_style` layered bias, switch greeting boundary/replace; cast seeding; default lorebook + promptbook attachment lists; capability role pickers generated from real server keys; cache identity grouping (same vs separate cache); profile reset preserves credentials/secrets; guided store holds session requests + host bindings + structured host-draft context (projected across stepper steps) identical for preview/generation, stale-host guard, job recovery, merge targets applied to host draft only, diagnostics; derived auth status/helpers (optional setup password, actor_password create, sole-account password clear, self guards); worker refreshes auth status after account/auth mutations and auth-status RPCs.

## 6. Verification, tests, mock

- **Vitest:** node env for outbox state machine, stream event reducer, contracts, resync, UI-state conflict/patch, store selectors (turn projection, variants), editor draft/guard, guided requests; component/a11y tests (`happy-dom` + `@vue/test-utils`) for critical behavior (editor conflict/guard, composer send states, job dock, shell landmarks, ChatView live regions, ChatHistory/LiveStageRow `aria-busy`, MessageCard labels) using store/state fixtures and fake timers (never wall-clock sleeps), no network.
- **Browser smoke:** pinned `tests/smoke.spec.ts` (`npm run smoke:browser`, Playwright/Chromium against the dev mock, outside `verify`/CI) covers happy-path flows only; no per-feature suites, visual baselines, expected-fail registries, or coverage floors.
- **Mock API:** dev-only `scripts/mock-api.mjs` (+ contract/chat/state/uistate/server/smoke modules) implements the generated contract + `route-table.json` with strict request/response validation (key-set strict against contract shapes), cookie auth, SSE streams, multipart/raw uploads, in-memory state; shipped defaults/catalogs/guided/templates load from generated `docs/generated/defaults.json`; never imported by `src/` or shipped; `mock:smoke` runs in verify; strict fixture/validator checks owned by `mock-contract.mjs` (profile/system patches, scroll/party/options, regex, registered chat keys and connection refs, cards, guided artifacts, shares).
- **Contract source:** server docsgen emits `docs/generated/http-contract.json`; `npm run contracts:gen` regenerates `src/contracts/wire.generated.ts`; never hand-edit generated docs/contracts; `npm run verify` + root `scripts/verify.ps1` run project checks.

## 7. Banned patterns

- `fetch`/`EventSource`/`WebSocket`/`SharedWorker`/`XMLHttpRequest` in components, views, or stores; `dexie` imports outside `sync/`; a second transport/state library; per-window stream/delta subscriptions; view-owned SSE; assuming deltas were observed instead of reading materialized documents.
- Direct canonical writes from components; optimistic canonical rows; text deltas as state truth; rendering rows without server ids after commit; duplicating server rules (client validation is UX only); silent fallbacks/error swallowing; `any` at network boundaries; unvalidated JSON into Dexie.
- Worker loaded from blob/data URL or inlined; assuming SPA fallback for worker/assets; in-page floating window manager, drag/resize, z-order, or popout windows as a separate state owner/non-peer; client queueing of multiple prompts against server job state; permanently hiding a server capability from configuration.
- Hand-rolling a vendor component without an allowlist reason; custom theme/CSS engine, theme variants/contrast, raw palette/semantic-incompatible colors, duplicate Settings/Shortcuts/theme/logout surfaces; importing other-framework code (React/Lit/Mantine); tests asserting layout internals, baselines, or expected-fail registries.
