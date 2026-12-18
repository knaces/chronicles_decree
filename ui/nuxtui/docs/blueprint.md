# Nuxt UI blueprint

**Purpose.** Implementation architecture for `ui/nuxtui/`: stack, layering, carried-over sync host/Dexie/outbox/contracts, container/surface hosting, editors/forms, checks/tests, banned patterns. Behavior in [functional-spec.md](functional-spec.md); IA/skeletons in [information-architecture.md](information-architecture.md) and [surface-composition.md](surface-composition.md); visual rules in [design-system.md](design-system.md); server contracts in [server/docs/index.md](../../server/docs/index.md); UI-project convention in [../../AGENTS.md](../../AGENTS.md). **Status:** proposed seed pending approval (not scaffolded yet).

## 1. Stack and boundaries

- **Stack:** Vue 3.5 + strict TypeScript, Vite, Vue Router, Pinia, Dexie 4, RxJS + `@vueuse/core` + `@vueuse/rxjs`, Zod, `@nuxt/ui` v4 + `tailwindcss` v4 (plain Vite Vue SPA, not Nuxt framework) + `@iconify-json/lucide`. Exact versions pinned in `package.json`/lockfile at scaffold. No OpenVue/PrimeVue/React/Lit/Mantine; no second state/UI library; no axios/fetch wrappers outside `sync/`; no `ai`/`@ai-sdk/vue` runtime (Nuxt UI chat components are presentation shells only; verify peer/type deps at scaffold).
- **Setup:** Vite `ui({ components: false, autoImport: false })` (or verified equivalent) with explicit component/composable imports; CSS entry `@import "tailwindcss"; @import "@nuxt/ui";`; `app.use(ui)` from `@nuxt/ui/vue-plugin`; root `<UApp>` with `isolate`; tsconfig strict + needed `#build/ui` paths if required; generated declaration files avoided or gitignored per verified option. Base path `import.meta.env.BASE_URL` (`/nuxtui/` sibling build, `/` dev); API calls server-origin root; ui-state owner id `nuxtui`.

| Layer | May import | Must not |
|---|---|---|
| `views/`, `components/` | `stores/`, `contracts/` types, `design/`, `components/container/`, `components/ui/`, `composables/`, `surfaces/` types | `sync/`, `fetch`/`EventSource`/`WebSocket`/`SharedWorker`, Dexie |
| `stores/` | `sync/` facade, `contracts/`, `design/` registries, other stores | transport/worker APIs, Dexie |
| `sync/` | Dexie, `contracts/` runtime Zod, worker/transport APIs, framework-free utils | `stores/`, `views/`, `components/`, `design/` |
| `contracts/` | `zod` only | app code |
| `components/container/` | Nuxt UI vendored components, `design/` | `sync/`, stores, views (pure presentational shell + slots) |
| `components/ui/` | Nuxt UI packages, `design/` | `sync/`, stores, views; allowlisted wrapper reasons only |
| `design/` | Tailwind/theme tokens, icon registry, Nuxt UI theme config | stores/sync/views |
| `surfaces/` | Vue/router/types, registries | transport/Dexie; no surface body may own duplicate chrome |

## 2. Folder tree (planned)

```text
ui/nuxtui/
  AGENTS.md docs/ scripts/ index.html package.json package-lock.json tsconfig.json vite/vitest config
  src/
    main.ts App.vue
    app/            boot, createApp, router, guards, shell providers, color-mode bridge
    views/          route pages (chats, chat, library, connections, settings, auth, popout, not-found)
    components/
      container/    AppContainer, ContainerHeader/Tabs/Body/Footer, PanelRegion, DialogContainer,
                    DraggableDialog, SplitPaneLayout, ListPane, EditorShell, FormFooter, DetailEmpty, AppSidebar
      chat/         ChatWorkspace, ChatMainBar, ChatContextBar, ChatTimeline, TurnCard, ChatComposer, TurnActions, MediaCards
      panels/       PartyPanel, LorePanel, ActivityPanel, MediaPanel, ContextPanel, EntryEditor, StarredSection
      library/      LibraryContainer, CollectionList, entity editors, import/template/ST dialogs
      connections/  ConnectionsContainer, list panes, detail editors, role defaults
      settings/     SettingsContainer + tab components, admin/debug/account forms
      guided/       GuidedDialog, request cards, stepper
      media/        MediaLightbox, MediaInspector
      overlays/     CommandPalette, ShortcutsDialog, RestoreWindowsDialog, ConfirmDialog
    surfaces/       registry, types, urls, hosts, overlay stack helpers, window/panel state
    contracts/      generated Zod wire contract + route table mirror (never hand-edited generated parts)
    design/         theme.css, theme.ts (vite/plugin colors/tokens), icons, palette/tokens
    sync/           ONLY layer touching Dexie/REST/SSE/SharedWorker (ported behavior from default sync layer)
    stores/         Pinia stores (session/auth, chats, chat projection, jobs/live, uiLayout/surfaces, drafts,
                    uiState, records, health, guided, media, settings/forms)
    composables/    UI-only (drafts/guards, hotkeys, spotlight, formatting, scroll owner, dragging wrapper)
```

## 3. Carried-over sync host, Dexie, outbox, streams, UI-state

- **Same communication layer behavior as `ui/default`** (copied/owned here; behavior-parity tests; presentation never imports `ui/default`): one real same-origin `SharedWorker` asset (never blob/data/inlined) owns outbox drain, REST/SSE transport, Zod validation, authoritative Dexie writes; tabs/popouts are peers via facade + `liveQuery`; no main/popout split/lease/leader. Browser without SharedWorker -> capability notice only.
- **Boot:** open Dexie -> drain outbox -> `GET /capabilities` gate -> subscribe UI-state feed from stored cursor (batch read on reset) -> chat open `GET /chats/{id}/state` replaces canonical tables in one transaction (overlay stages mirrored to `chat_stages` record) -> attach active jobs from stored cursors; worker restart re-handshakes; resync triggers in worker/reducer; outbox/drafts survive auth expiry/reload/logout.
- **Dexie tables (ported):** `meta`, `chats`, `rows`, `images`, `jobs`, `live` (materialized live turn document incl. stages text/reasoning per stream contract), `drafts` (`chat:<id>`), `uiState` (namespace/scope/revision/pending, owner id `nuxtui`), `outbox` (unique messageKey, group/seq/state/attempts/retryAt/error), `records`, `extensions`. Only `sync/` opens Dexie; canonical tables replaced on snapshots/commits; Pinia holds per-window UI state/selectors only.
- **Outbox/streams/ui-state (ported contracts):** action submission `POST /<owner>/actions` `text/event-stream` with `Idempotency-Key` + JSON 202 fallback; attach `GET /jobs/{id}/events` `Last-Event-ID`; worker parses `id:`/`event:`/`data:` into Zod union, ignores unknown events, malformed frame -> terminate + resync; events materialized once (`start`, `commit`, `delta`, `retract`, `reasoning`, `stage`, `artifact`, `snapshot`, `throttled`, terminals, `job_lost`); cancel/Stop & Send as queued actions; outbox intents cover action streams + UI-state writes/deletes; other mutations are validated direct RPCs through facade; step-up gate (`runWithStepUp`, single-flight dialog/route) and failed-write recovery popover preserved.
- **UI-state namespaces:** `ui.layout` (panel widths/collapsed/tab per window/chat), `ui.prefs` (theme/confirm-stop etc.), `ui.editor` (drafts state), `ui.surfaces`, `ui.windows`; scoped rows (`chat:<id>`, kind/id); reads never create rows; write = optimistic Dexie + outbox PUT (value or RFC 7396 patch) with revision; feed cursor/reset rules preserved; theme preference in `ui.prefs` drives Nuxt UI color mode (one owner, not bare localStorage).
- **Live docs:** stream reducer materializes stages/text/reasoning/full committed rows/artifacts/cursors; views read `observeChatRows`, `observeLiveForChat`, `observeJobs`, `observeUiState`, `observeRecords`, `observeHealth`; events never replayed by views; commit upserts rows/dedupes ids/drops provisional; snapshot replaces job-local state; reasoning never in canonical rows.

## 4. Container/surface hosting, sidebar, panels, routes

- **AppContainer variants:** page/panel/dialog/window share `AppContainer` skeleton; registry entries declare hosts/defaultHost/instanceKey/lazy loader; `PanelRegion` renders panel tabs, popped placeholders (Focus/Dock), drag-slider resize + click collapse, persisted in `ui.layout`/`ui.surfaces`; `SplitPaneLayout`/`ListPane` reuse for Library/Connections/Settings; `AppSidebar` renders destination registry + active-chat Starred quick entry + Activity/health/user footer (single registry feeds sidebar, command palette, help, titles, hotkeys).
- **Router/base:** routes relative to `import.meta.env.BASE_URL`: `/`, `/chat/:id`, `/library/:kind?/:id?`, `/connections/:tab?`, `/settings/:tab?`, `/popout/:surface`, auth routes, not-found; pathless shell/layout vs minimal auth; guards derive auth/session/admin gates and dirty-editor leave guard; popout/page routes open directly in new browser windows; `/popout/:surface` mounts the same surface body inside `WindowContainer`.
- **Overlays/draggable dialogs:** `useOverlay` stack; `DialogContainer` wraps `UModal`/`USlideover`; `DraggableDialog` composes `UModal` + VueUse `useDraggable` on the content wrapper (title-bar handle, viewport clamp, reset on open, disabled touch/narrow; verify UModal content slot/ref at scaffold). No custom pointer-drag system, no heavyweight resizable lib, no z-order manager; popouts are real browser windows.
- **Surface state:** open windows/panels persist (`ui.windows`/`ui.surfaces`/`ui.layout`); close restores prior host; restore is explicit dialog; panel/popout peers share Dexie/outbox; context pins never retarget.
- **Chat UI composition:** port scroll-owner behavior from default (`composables/scroll` logic) into `ChatTimeline`; evaluate `UChatMessages` default-slot/footer/auto-scroll optionally but contract wins (single scroll region; 48px pin; unpin upward; send re-pin; jump count; anchor preservation). `TurnCard` wraps `UChatMessage` presentation slots or vendor-composed shell; `UChatReasoning` always precollapsed, live-only, no nested scroll (theme override). `ChatComposer` uses `UChatPrompt` shell/footer but owns submit/stop/Stop&Send/draft/slash/quick action state with server actions; no AI SDK/vendor queue. `ChatComposer` footer houses menu/connection select/quick actions/subtle token count; sidebar owns Starred quick entry focusing Lore panel.

## 5. Editors, drafts, forms

- One draft controller per edited entity/channel over contract Zod shapes (UX validation only; server authoritative); dirty = diff from baseline; save adopts server echo; edits during save stay dirty; save blocked in flight; one Save/Discard/Stay guard across close/switch/tab changes (multi-dirty Save all/Discard all/Stay); unload guard only for dirty editor drafts; clean adopts external changes, dirty holds; 409 conflict -> Reload/Overwrite (never toast-only); secrets write-only; shared `FormFooter` (Save highlights dirty) + `EditorShell` reused across Library/Connections/Settings/chat settings; tabs use bounded KeepAlive/v-show for state preservation (lazy-loaded panel tabs);
- Shared `EntryEditor` foundation for lorebook entries/character sheet blocks/starred notes: variant defaults/hidden advanced overrides, trigger groups, priority-only order field, surfaces/scope, transient/ignore-budget, recursion, Form/JSON segmented inside General; server list reorder uses permutation + CAS; no duplicated editor per host.
- `UForm`/`UFormField` with Zod/Standard Schema where it fits (validate on submit, inline field errors); drafts/unsaved state owned by stores, never by vendor form internals; structured raw JSON editors for profile domains marked advanced; preserve panel/tab/editor state across collapse/tabs/routes.

## 6. Contracts, mock, tooling, verification

- **Scripts (project `scripts/`, planned):** `gen-contracts.mjs` (`docs/generated/http-contract.json` -> `src/contracts/wire.generated.ts`), `contract-check.mjs` (freshness/parity + strict request schemas), ported mock API modules (`mock-api.mjs`, `mock-chat.mjs`, `mock-state.mjs`, `mock-uistate.mjs`, `mock-contract.mjs`, `mock-util.mjs`) serving generated contract + route table with strict validation, cookie auth, SSE streams, uploads, in-memory state (reasoning event/snapshot parity; never imported by `src/`); `mock-smoke.mjs` in verify; `check-boundaries.mjs`; `check-vendor.mjs` (no hand-rolled primitives; vendor-first); `check-design.mjs` (raw palette utilities outside design layer, nested scroll patterns, duplicate placements where detectable); `check-dependencies.mjs` (every runtime dep imported under `src/`); `verify.ps1/.sh`; `gen-contracts` never hand-edit generated docs/contracts.
- **Commands (from `ui/nuxtui/`):** install `cmd /c npm install` (exact pins + committed lockfile); `npm run dev` (Vite + dev mock), `npm run typecheck` (vue-tsc), `npm test` (Vitest), `npm run build` (UI_BASE=/nuxtui/ packaged, dev default `/`), `npm run verify` (typecheck + vitest + boundary/vendor/design/deps/contract checks + mock smoke), `npm run smoke:browser` (pinned minimal Playwright happy-path vs mock, outside verify); no coverage floors/visual baselines/parity suites.
- **Tests (Vitest):** node env for outbox/stream reducer/contracts/resync/ui-state/stores (turn projection, variants, drafts/guards, panel/surface state); happy-dom + `@vue/test-utils` component tests for `AppContainer`/`PanelRegion`/`TurnCard`/`ChatComposer` states/`EntryEditor` guards/keyboard/landmarks/aria; mock smoke covers contract + streaming/reasoning/snapshot/resume; browser smoke minimal flows only at slice exits; fake timers, no wall-clock sleeps, public store actions/rendered roles only, prune removed behavior tests.

## 7. Banned patterns

- Transport/state: `fetch`/`EventSource`/`WebSocket`/`SharedWorker`/`XMLHttpRequest` in components/views/stores; Dexie outside `sync/`; second transport/state database; per-window stream/delta subscriptions; view-owned SSE; assuming deltas observed instead of materialized docs; worker loaded from blob/data/inlined.
- UI/vendor: OpenVue/PrimeVue/React/Lit/Mantine imports; hand-rolled controls covered by Nuxt UI without allowlist reason; AI SDK runtime/state (`useChat`, vendor queue) or server streaming tied to chat components; vendor chat scroll replacing contract without verification; raw palette utilities/hex outside design layer; bespoke CSS theme engine; custom floating in-page window manager/z-order/drag-resize system; hover-only required actions; duplicate chrome/nav/action/data placements; nested scroll inside turns/media/reasoning.
- Data/behavior: direct canonical writes from components; optimistic canonical rows; deltas as state truth; rendering committed rows without server ids; duplicating server rules (client validation UX only); silent fallbacks/error swallowing; `any` at network boundaries; unvalidated JSON into Dexie; writing reasoning into rows/history/prompt/prefix; guided writes outside host Save; hiding a server capability permanently from configuration.
- Tests/docs/process: tests asserting CSS internals/layout baselines/expected-fail registries; copying default UI presentation components; editing `docs/generated/*`; implementing a surface before its composition/ownership row exists.
