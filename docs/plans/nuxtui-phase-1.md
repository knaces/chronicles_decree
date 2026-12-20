# Nuxt UI Phase 1 - Foundation, skeletons, ported sync layer

Status: [x] complete - all sub-scopes landed; exit gate passed (npm run verify 278 tests green; UI_BASE=/nuxtui/ build served via static host probe; dev skeleton gallery visual proof light+dark). Phase 2 next.
Sub-scope status: 1.1 [x] | 1.2 [x] | 1.3 [x] | 1.4 [x] | 1.5 [x] | 1.6 [x] | 1.7 [x] | 1.8 [x].
Touched files (summary): `ui/nuxtui/` root configs + `scripts/` (13 checks/mock/verify) + `src/`: contracts (5), sync (17 + 18 test files, 140 tests), stores (14 + 8 test files), components/container (19 + 7 test files), components/shell, components/surfaces, surfaces (8 + 2 test files), app (router/guards/boot/menus/color-mode + 2 test files), views (8 + 1 test file), design (theme.css/theme.ts/icons), dev gallery (3).
Deviations/decisions logged in the Deviations section at bottom.

Executable spec for Phase 1 of [nuxtui-rebuild.md](nuxtui-rebuild.md): scaffold, design layer, contracts/mock/sync port, container skeletons, app shell, gallery. Everything is ported behavior from `ui/default` (copied, never imported), adapted to Nuxt UI v4 presentation. Port-source inventory (module map, protocol, tests) verified against `ui/default/src/sync/**` and `ui/default/scripts/**`.

## 1. Scaffold and tooling
- package.json exact pins: vue 3.5, vite (`worker.format = 'es'`), vue-router 5.7.x, vue-tsc, vitest + happy-dom + @vue/test-utils + fake-indexeddb, @playwright/test, pinia, dexie 4, rxjs + @vueuse/core + @vueuse/rxjs, zod, @nuxt/ui v4 + tailwindcss v4, @iconify-json/lucide, @comark/vue, @tanstack/vue-virtual. Library picks come from the resolved structural decisions in the topic plan (role assignment, comark, tanstack-virtual); `check-dependencies` rejects `ai`/`@ai-sdk/vue` (value-based decision; `sync/` owns chat state/transport).
- Vite: `ui({ components: false, autoImport: false })` (verify exact option names at install; no mixed auto-imports); base `import.meta.env.BASE_URL` (dev `/`, build `UI_BASE=/nuxtui/`); dev/preview mock middleware.
- tsconfig strict; add `#build/ui` type path only if the vue-plugin types demand it (verify at install).
- scripts/: gen-contracts.mjs, contract-check.mjs, boundary-lint.mjs, check-allowlist.mjs, vendor/design/deps checks, verify.ps1/sh, ported mock modules + mock-smoke.mjs.

## 2. Design layer (`src/design/`)
- theme.css: semantic tokens (light = warm paper, dark = ink), `--ui-*` aliases, radius/type/spacing scales; raw palette banned outside this folder (check-design).
- theme.ts: `ui()` plugin option `theme.colors`/variants (+ `ui` AppConfigUI overrides); theme override for `UChatReasoning` (remove internal `max-h-[200px] overflow-y-auto` body; usage always precollapsed `:auto-open="false" :default-open="false"` - both defaults verified true).
- Color-mode bridge: `ui.prefs` theme value drives @vueuse `useDark` (storage `vueuse-color-scheme`; no UApp color-mode prop; `@nuxt/ui`'s `useColorMode` is a stub - never import it); no bare localStorage (port theme-pref test).

## 3. Contracts and route registry (`src/contracts/`)
- Port: `wire.generated.ts` (generated, hand-edit-free), `common.ts`, `endpoints.ts`, `route-table.json` (hand-authored canonical, parity-checked).
- Generator input is repo-root `docs/generated/http-contract.json` (+ `defaults.json` for mocks) - NOT under `server/docs/`; adapt the generator's relative path.
- `contracts:gen` regenerates; `check:contract` fails on stale generated file, route/schema/stream drift, duplicate ids; missing server contract fails unless explicitly allowed.

## 4. Mock tooling (`scripts/`)
- Port mock-api / mock-contract / mock-chat / mock-state / mock-uistate / mock-util / mock-server / mock-smoke adapted to the nuxtui route table + owner id `nuxtui`.
- `dev` = vite + mockApiPlugin; `verify` runs mock:smoke; standalone mock-server optional.
- Gap: mock must carry reasoning event/snapshot parity before Phase 2 consumes it.

## 5. Sync port (`src/sync/`) - copy + rename + tests
Port 1:1 with these adaptations; behavior source of truth is `ui/default/src/sync/**` + its test suite.

| Module | Adaptation |
|---|---|
| worker.ts | SharedWorker host (boot latch, status broadcast, UI-state feed, job streams, outbox drain, RPC dispatch); rename worker `chronicles-sync` -> `nuxtui-sync` |
| worker-client.ts, worker-rpc.ts, worker-core.ts | as-is; port protocol is RPC-only (`rpc`, `outbox-nudge`, `status`) - no stream frames cross the port |
| facade.ts | same API surface (observables, chat actions, drafts, ui-state) |
| transport.ts, sse.ts, streams.ts | as-is incl. StreamSession, delta coalescing, 401 single-flight refresh replay, step-up 403 surfacing |
| db.ts | rename Dexie DB `chronicles-ui` -> `nuxtui-ui`: same origin serves `/` and `/nuxtui/`, so equal DB or worker names would collide across open themes; tables/version(1) unchanged, no migrations |
| outbox.ts | as-is (unique messageKey, group/seq, backoff/lease, ui-state conflict retries) |
| ui-state.ts | `UI_OWNER_ID` `default` -> `nuxtui`; namespaces unchanged |
| resync.ts, records.ts, records-api.ts, rpc-methods.ts, turns.ts, index.ts | as-is; `turns.ts` is pure and consumed by Phase 2 |

- Step-up stays out of sync: port `isStepUpRequired` (transport) + store-level helper (`stores/step-up.ts` + `session.runWithStepUp` single-flight dialog).
- Behavior-parity tests ported in Phase 1: outbox, sse, streams, ui-state, worker-client, worker-core, facade, transport, resync, actions, records/*, turns + fixtures; store tests: session-auth, step-up-wrapping, health-core, uistate-core, ui-state-store, stores-smoke, theme-pref.
- Gaps to watch (each covered by a ported test): worker-restart re-handshake; `job_lost` -> resync; per-owner group lock (one active generation action); event/job cursor persistence in `meta`; clone-safe sanitization of reactive proxies; DataCloneError port survival; outbox branches for 410 / step_up / 401.

## 6. Stores (`src/stores/`) - Phase 1 set
- Port: session (+ auth-modes, step-up), health, uiState (+ uistate-core), chats (list level), jobs (count/attach), tour optional; pure `*-core.ts` modules ported with their store.
- Pattern: setup stores; shared documents via `useObservable(sync.observeX())`; actions via `sync.*` wrapped in `runWithStepUp`; components never import `@/sync` (boundary lint).
- `chat.ts` / chat-core / chat-rehydrate / guided / media / settings / collections / lorebook stores port in their phases.

## 7. Container skeletons (`src/components/container/`) - presentational only
Pseudo-interfaces (props/slots; zero store imports):

```text
AppContainer(variant: 'page'|'panel'|'dialog'|'window', title?, slots: actions|tabs|body|footer)
  -> ContainerHeader (title/context .. actions .. Close/Back/PopOut per variant)
     ContainerTabs (optional UTabs)
     ContainerBody (single scroll OR split; the only allowed scroll regions)
     ContainerFooter (FormFooter: dirty highlight, Save/Cancel dirty-only, destructive separated, inline error)
AppTopBar(slots)            // brand -> GlobalDropdownMenu from menu registry; right: status popover + profile menu
PanelRegion(side, tabs: SurfaceTab[], activeId, slot: body)
  // drag-slider resize + click collapse + popped placeholder tile; state owned by parent via uiState stores
DialogContainer(draggable?) // UModal/USlideover + overlay stack via useOverlay
DraggableDialog             // UModal content wrapper + VueUse useDraggable; verify UModal content slot/ref at install
SplitPaneLayout(panes 1-3)  // sliders, click-collapse
ListPane(title, slots: actions|search|filters|rows)  // internal scroll owner
EditorShell(record title/tabs/body + FormFooter)
DetailEmpty(text-only)
```
- Gaps: UModal draggable slot contract; ContainerBody must make nested-scroll violations visible in review; 320px/200% + focus baseline in gallery.

## 8. App shell (`src/app/`, `src/surfaces/`)
- Port router.ts + guards.ts (`resolveAuthRedirect`, `resolveAdminRedirect`, safe redirect), App.vue boot order (`ui.init -> health.init -> session.bootstrap -> chats/jobs.init`), SharedWorker capability notice, bootError + retry.
- Routes: `/`, `/chat/:id`, `/library/:kind?/:id?`, `/connections/:tab?`, `/settings/:tab?`, `/popout/:surface`, auth routes; guard order bootstrap -> auth redirect -> admin; afterEach title.
- Port surfaces registry (ids/hosts/instanceKeys/URL builders) + windows.ts to the frozen IA; overlay stack mounted once at root (`useOverlay`); `/popout/:surface` resolves the registry entry into WindowContainer.
- AppTopBar wiring: one menu registry (destinations, New chat, palette/help/restore) feeds menu + later command palette/help/titles/hotkeys; status popover from health store; profile menu sign in/out only.
- Gaps: popout route query round-trip (surfaces/windows tests ported); theme applied when prefs row exists.

## 9. Skeleton gallery + visual proof
- Dev-gated `/dev/skeletons` route rendering every container/skeleton variant in light/dark; excluded from production build.
- Visual proof checklist: tokens, four container variants, top bar, panels collapsed/expanded, draggable dialog, light/dark, 320px/200%, focus/a11y baseline.
- Exit: `npm run verify` (typecheck + vitest + boundary/allowlist/vendor/design/deps/contract + mock smoke), `npm run build` with UI_BASE=/nuxtui/ served by the server static host, docs updated.

## Non-goals
Feature surfaces (chat/library/connections/settings bodies), chat projection store, real data flows beyond boot/status, palette tuning beyond defaults.

## Verified vendor facts & deviations (Phase 1)
- @nuxt/ui 4.13.3 verified: `ui()` accepts `components`/`autoImport` false-or-options, `theme { colors, transitions, unstyled, defaultVariants, prefix }`, `ui?` (AppConfigUI overrides), `colorMode` (default true; @vueuse `useDark`, key `vueuse-color-scheme`); registers tailwind internally -> `@tailwindcss/vite` never added to plugins (pin dropped in 1.2).
- `#build/ui` tsconfig path not required; `@nuxt/ui/vue-plugin` + vendor components are Vite virtuals -> vitest component tests (1.3) must run with the `ui()` plugin.
- UApp has no `isolate`; UChat components exist; `UChatReasoning.autoOpen` defaults true; `UChatMessage` extends AI SDK `UIMessage` types (`ai` optional peer uninstalled -> loose chat prop types; Phase 2 note).
- UModal `content` slot replaces default header/body/footer, no component ref exposed -> `DraggableDialog` wraps inside the content slot.
- check-dependencies staging: fail-loud `PENDING_IMPORTS` ledger holds not-yet-imported runtime pins until their owner sub-scope imports them; must be empty by 1.7.
- 1.4 deviations: `ui/default` mock-chat has NO reasoning emission (brief assumption wrong) - nuxtui mock implements reasoning event `{stage,sequence,text}` + snapshot `reasoning` map + clear on commit/stage terminal fresh from `docs/archive/plans/reasoning-display.md` (5 smoke checks). Contracts layout has a 5th file `src/contracts/uistate.ts` (UI_OWNER_ID owner lives there; sync consumes it - no duplicate constant). `docs/generated/routes.md` exists but is consumed by neither checker; parity is against `http-contract.json` only. Route-table byte-identical to ui/default (same server).
- 1.6 deviations: theme wiring moved from App.vue into the `uiState` store (single bridge consumer; boundary-lint sanctions stores -> `app/color-mode`); `uistate-core` default theme `system`; `tour` store skipped (Phase 7 decision); `chats.remove` drops lorebook-cache invalidation (later-phase store); `step-up` landed as `withStepUp` store helper + `session.runWithStepUp` single-flight.
- 1.7 deviations: overlay stack = @nuxt/ui `UOverlayProvider` + app `OverlayHost` bridging ported `overlayState` + `StepUpDialog`; capability gate via `session.supported` (no `typeof SharedWorker` probe in app). IA adaptations vs ui/default: library kinds `lorebooks`/`quick-replies`; `/library` + invalid kinds -> `/library/universes`; `/settings` unknown/hidden-admin tabs -> `/settings/appearance`; `/connections` unknown tabs -> `/connections/connections`; `/invite/:token?`; `/users` not ported (admin lives in Settings). `surfaces/windows.ts` imports `stores/` + `contracts/common` (blueprint surfaces row updated to match). Self-dialog flags on `media.lightbox`/`media.inspector`/`guided.dialog`.
- 1.8 deviations: `/dev/skeletons` registered dev-only with `public: true` (auth-guard exemption added after visual-proof pass found the redirect to `/login`). Serving verified: `server/internal/statichost/statichost.go` serves any folder under the `-themes`/`CHRONICLES_THEMES` root at `/<folder>/` - no server/theme-registry change needed; root `scripts/build.*` do not package nuxtui yet (Phase 8 owns that: build with `UI_BASE=/nuxtui/`, copy dist to `themes/nuxtui/`, extend archive/install theme validation). Remaining gaps: no favicon asset (dev 404 noise, cosmetic); 320px/200%/focus-baseline sweeps are gallery-manual now and Phase 7 sweeps later; Chromium full-page capture artifact (stitched repeats) observed with the fixed toaster wrapper - use viewport captures when auditing.
- UChatReasoning scroll-strip override is runtime-only via AppConfigUI `ui.chatReasoning.slots.body` (tailwind-merge replaces vendor body class; verified in built app config). Generated `node_modules/.nuxt-ui/ui/*` templates read only `options.theme`, never `ui` - never hand-edit them.
- Theme wiring verified: `theme.colors` + `ui.colors` (primary violet, secondary indigo, neutral stone) via `#build/app.config`; `@tailwindcss/vite` root pin dropped (stays as @nuxt/ui transitive).
