# Design system and shell foundation (D-167 / P2)

**Status:** APPROVED (integration lock 2026-12-11; see [ui-integration-lock.md](ui-integration-lock.md) I-17, I-31, I-33, I-38). **Implementation is gated on signed evidence for P1 Phase 2 and store Phase 2** (section 2.2). No source, TSX, CSS, dependency install, or migration is authorized by this page by itself.

**Session:** P2 of [ui-refactor-roadmap.md](ui-refactor-roadmap.md). **Design contract:** [ui-design-spec.md](ui-design-spec.md) 0.1, 0.4, 0.5, 0.6, 1, 2.1-2.2, 5.1, 5.2. **Upstream contract:** [ui-state-store.md](ui-state-store.md) 6, 13 plus [ui-host.md](ui-host.md) 6-7, 9-10, 12. **Produced file:** this page.

**Owns:** the theme adapter (`UiConfig` -> Mantine theme + `cssVariablesResolver` + `--ui-*` aliases), CSS layer order and custom-CSS policy, size presets and the two font settings, overlay stacking, the shell (main bar, context bar, splitter rails, center guard, responsive ladder), the tab registry, the overflow toolbar, the menu/context-menu registry, the window manager, the live-tail border, the state kit, the dialog family, Spotlight, the job-dock shell, the `data-ui-*` test hooks, the Playwright base harness with per-worker fixtures, and the kitchen sink.

**Does not own:** static delivery, the URL grammar, the per-UI state store, the popout lifecycle (P1); chat turn projection, scroll, composer (P3A/P3B); editor shell, dirty baseline, save model, settings IA (P4A); window-kind table, per-kind default sizes, remaining surfaces (P5); parity and cutover (P6).

---

## 1. Goal

Every React screen composes one theme pipeline, one shell, one tab model, one window model, and one set of state blocks. A reviewer can build a screen from this page without inventing a component, a token, a z-index, or a second store.

**Exit criteria.**

- One `MantineProvider` at the root; every color, radius, spacing, and font value reaches the DOM through `--ui-*` or a generated theme value. No component-local color literal.
- The declared CSS layer order is the only order; Mantine, every extension, app CSS, and profile CSS land in a declared layer, and custom CSS can be switched off.
- The shell renders both rails from one `SplitWorkspace` component at every width in the ladder, enforces the 56px icon rail and the 560px center guard, and restores the user's per-class widths from the per-UI state store.
- A tab has exactly one host (rail, window, page, popout) at any time; opening it twice focuses the existing instance.
- Theme, layout, tabs, windows, and prefs are per-row zustand stores hydrated before first paint; `UIStateClient` is transport only, and no component subscribes to a persisted row directly.
- Overlay stacking keeps Mantine's defaults; only the window layer (100-149) and the optional `mantine-contextmenu` provider (300) are overridden, so windows always paint under menus, modals, toasts, lightbox, and spotlight.
- Every panel, window, and job surface has empty, loading, error, and retry states built from one state kit whose height does not jump between states.
- `webui/app/` (Lit) is untouched; the React app builds and runs from `webui/app-react/` into `webui/react/`.

## 2. Preconditions (must be implemented before Phase 1 of this plan)

| Consumed contract | Symbol / path | Used for |
|---|---|---|
| State client | `host/ui-state-client.ts` + `host/ui-state-row.ts` `createRowStore/rehydrate/applyRemote`, `host/ui-state-client.ts` `read/get/put/remove`, `host/ui-state-catalog.ts` `defaultsFor` ([ui-state-store.md](ui-state-store.md) 13) | theme, layout, tabs, windows, surfaces, prefs rows |
| Row catalog | `theme/active`, `layout/shell`, `tabs/rails`, `windows/registry`, `windows/<surfaceKey>`, `windows/popouts`, `surfaces/<surfaceKey>` (`scope=chat:<id>`), `prefs/<name>` ([ui-state-store.md](ui-state-store.md) 6) | one writer per row |
| Limits | `limits` from every read/index response (`rowsPerUI`, `bytesPerUI`, `bytesPerProfile`) | custom-CSS cap check, never hardcoded |
| Popouts | `host/popouts.ts` `popoutRegistry.open/focus/requestClose`, `createPopoutRegistry`, `popoutKey`, `installUnloadGuard` | window-manager "Pop out" handoff |
| URL grammar | `host/url.ts` `chatPath/windowPath/settingsPath/libraryPath` + `canWriteHistory` | window and page surfaces; dev-only kitchen-sink path |
| Sync | `host/sync.ts` `UI_STATE_CHANGED` | re-read one row after another window writes |
| Query policy | P1 8.10 | UI state is not a Query mutation target |
| Boot order | `host/host-boot.ts` | store rehydrates from the mirror before first paint; provider mounts after |

If P1 Phase 2 or store Phase 2 is not implemented, this plan stops at Phase 1: Phase 1 needs `UIStateClient.put`/`get`/`read`, the row store's `set`/`subscribe`, and the `limits` returned by the boot read. The superseded `update`/`ensure` client does not exist.

### 2.1 P1 adjustments requested by P2

P1 is a contract, not scripture. The items below are places where the P1 design adds a layer, duplicates state, or leaves a row ambiguous. **R-1 and R-2 were resolved by rewriting the store contract, not by patching P1:** [ui-state-store.md](ui-state-store.md) already specifies one store per row, one mirror key per row, `skipHydration`, and the row catalog, and its Phase 2 owns those client modules. R-3, R-4 and R-5 are corrections to catalog rows and cap wording in that page. The server contract is unchanged by every item here; P2 must not depend on an amended contract that is not in [ui-state-store.md](ui-state-store.md).

| ID | P1 location | Issue | Requested change |
|---|---|---|---|
| R-1 | P1 8.4, 8.6 (resolved) | **Resolved by [ui-state-store.md](ui-state-store.md) S-12/S-13/S-15.** It is not one merged store: the row is the revision and conflict unit, so it is one `zustand/vanilla` store per row, `persist` over a one-row adapter with `skipHydration` and an explicit `rehydrate()` before first paint. `UIStateClient` is transport only. A merged store would need a splitter adapter and would rewrite every row on a partial re-read. | Consume `createRowStore`/`UIStateClient`; do not build a second cache, a merged store, or a hand-written mirror |
| R-2 | P1 8.8 catalog (resolved) | Row text mixes geometry with host/order, so "one writer per entry" is ambiguous for z-order | New addresses: `windows/registry` = open set + host map, written on open/close/host change; `windows/<surfaceKey>` = geometry + collapsed, written by that window; z-order is never persisted |
| R-3 | P1 8.8 `route` row (resolved) | Path routing (H-11) already holds the route in the URL; the row duplicates it and would be rewritten on every navigation | No `route` row. "Resume last chat" is `prefs/lastChatId`, written on chat open, not per navigation |
| R-4 | P1 12.1 (resolved) | The caps are abuse guards, not budgets | Three guards: `rowsPerUI = 65536`, `bytesPerUI = 8 MiB`, `bytesPerProfile = 64 MiB`; advertised as `limits`, no per-namespace matrix |
| R-5 | P1 8.8 `prefs` row (resolved) | The row names no keys, so P2's `safeMode` and `dockCollapsed` read like new schema | `prefs` holds keys `safeMode`, `dockCollapsed`, `imagesCollapsed`, `lastChatId`, `migration`; contents are UI-owned, this is documentation only |

- R-1 is solved upstream and is a net deletion: no bespoke serializer, no mirror object, no manual notify path, no third copy. Zustand is reactive by construction, so layout, tabs, windows, and theme each get one subscribable row store instead of four hand-synced stores.
- If a merged store is reintroduced locally, P2 must own the splitter adapter and the partial re-read merge, and it must be recorded as a defect against S-12.

### 2.2 Implementation gate

Implementation (Phase 0 onward) starts only after the P1 Phase 2 and store Phase 2 exits are signed: both phases read COMPLETE in [ui-host.md](ui-host.md) 13 and [ui-state-store.md](ui-state-store.md) 17, and the seams below exist in the tree with their Phase 2 verification green. The signature is the reviewer's acceptance of those exits in this page's review thread; this page does not self-sign. A missing seam is a P1/store defect; P2 never creates a substitute or a second copy.

| Seam | Landed path / route | Consumed by |
|---|---|---|
| Identity, URL grammar, popouts, sync, boot, switch | `webui/app-react/src/host/uiid.ts`, `url.ts`, `popouts.ts`, `sync.ts`, `host-boot.ts`, `ui-switch.ts` | routes, window handoff, boot order |
| Store transport, row store, mirror, catalog | `webui/app-react/src/host/ui-state-client.ts`, `ui-state-row.ts`, `ui-state-mirror.ts`, `ui-state-catalog.ts` | theme, layout, tabs, windows, surfaces, prefs |
| React build | `webui/vite.config.react.ts` (`root: app-react`, `base: /react/`, `outDir: ../react`) | every P2 test and E2E at `/react/` |
| State routes (seven) | `POST /ui-state/read`; `GET /ui-state/{ui}`; `GET`, `PUT`, `DELETE /ui-state/{ui}/{ns}/{key}`; `DELETE /ui-state/{ui}/{ns}`; `DELETE /ui-state/{ui}` (`server/src/httpapi/uistate_routes.go` + `MountApp`) | transport, conflict retry, reset |
| Dev/E2E static root | `npm run serve:assemble` -> `webui/.serve/{default,react}` (gitignored; `webui/scripts/assemble-serve.mjs`) | Phase 0 harness `webServer` |

- Evidence to sign: `go test ./src/httpapi/... ./src/uistate/... ./src/themeid/...` green; `go run ./cmd/docsgen` lists the seven `/ui-state` routes and no other `/ui-state` route (the `-check` gate keeps the pre-existing unrelated failures recorded in ui-host.md Phase 2); `npm run build:react` emits `webui/react/`; `npm run test:react` green; a boot against an empty UI issues zero writes.
- The seven routes are exactly [ui-state-store.md](ui-state-store.md) 9. There is no bulk write, scope-delete, or relabel route; a P2 phase that wants one stops and reopens the store plan instead of adding a server route (section 3).
- The row value shapes are P1's `defaultsFor` placeholders in `ui-state-catalog.ts`; P2 fills them in that one file through the store owner and never adds a second catalog.

## 3. Non-goals

- No chat turn projection, boundary card, tail group, slots, variants, or scroll controller (P3A).
- No composer behavior, draft model, token meter, or job store/card (P3B). This plan ships only the dock shell.
- No editor shell, save model, dirty baseline, or settings IA (P4A); this plan ships only the guard dialog composition.
- No guided split view (P4B).
- No window-kind table, per-kind default sizes, party/media/history/debug surfaces (P5).
- No server change. If P2 needs a server route, it is a P1 defect, not a P2 task.
- No new splitter, dialog, lightbox, palette, context menu, or virtualizer.
- No Lit E2E or parity suite: the harness targets the React build only (I-32).
- No `auto` color scheme; no density field; no second control-height or spacing scale.

## 4. Verified packages and APIs (checked 2026-12-11)

| Package | Version | Verified fact |
|---|---|---|
| `@mantine/core` | 9.9.1 | peer `react ^19.2.0`; exports `AppShell`, `Splitter`, `Tabs`, `OverflowList`, `EmptyState`, `Toolbar`, `ActionBar`, `Menubar`, `FloatingWindow`, `Notification`, `Scroller`, `Typography` |
| `@mantine/hooks` | 9.9.1 | `useSplitter` with `sizes/onSizeChange/onResizeStart/onResizeEnd/onCollapseChange/setSizes/collapse/expand/toggleCollapse/reset`; `pixelMode` |
| `@mantine/notifications` | 9.9.1 | `<Notifications zIndex>` prop exists |
| `@mantine/spotlight` | 9.9.1 | `SpotlightRoot` extends `ModalProps` -> `zIndex` and `overlayProps` available; `shortcut`, `tagsToIgnore`, `triggerOnContentEditable` |
| `@mantine/lightbox` | 9.9.1 | official; `Lightbox.Provider` + `lightbox` store (`lightboxActions.open({slides, startIndex})`); css default `--lightbox-z-index: 400` |
| `@mantine/modals` | 9.9.1 | `ModalsProvider` manager |
| `@gfazioli/mantine-window` | 3.4.10 | `Window` + `Window.Group`; `dragBounds`, `keepInBounds` (default true), `persistState` (localStorage only), `initialZIndex`/`maxZIndex`, `withScrollArea` (default true), `onPositionChange`/`onSizeChange`, 8 handles, vw/vh/% sizes; group `zIndexStrategy: 'increment' | 'normalize'`, `defaultLayout: 'snap-*' | 'fill' | 'arrange-rows' | 'arrange-columns' | 'tile'` |
| `mantine-contextmenu` | 9.9.0 | Secondary path only (F-10a). `ContextMenuProvider` (`zIndex` default **9999**, `shadow`, `borderRadius`, `submenuDelay`, `repositionOnRepeat`), `useContextMenu() -> {showContextMenu, hideContextMenu, isContextMenuVisible}`; handler accepts `MouseEvent | TouchEvent` only. **Retired by R4 (RM-6):** dependency, stylesheet, and `@layer` are removed; native `Menu.ContextMenu` is the only right-click owner; see [ui-integration-remediation.md](ui-integration-remediation.md) |
| `@gfazioli/mantine-border-animate` | 3.2.3 | `BorderAnimate` with `variant: beam|glow|pulse|draw|dash`, `progress`, `animate`, `show`, `respectReducedMotion` (default `theme.respectReducedMotion`), `duration` |
| `@tanstack/react-virtual` | 3.14.34 | P3A only |
| `@tanstack/react-query` | 5.108.7 | P1 8.10 policy |
| `zustand` | 5.1.0 | peer `react`/`use-sync-external-store` **optional** |

**Corrections to the design spec (must be recorded before implementation).**

| ID | Spec claim | Verified reality | Resolution |
|---|---|---|---|
| C-01 | `mantine-contextmenu` is the context-menu primitive and supports Shift+F10 | `@mantine/core` 9.9.1 ships `Menu.ContextMenu` (verified): right-click opens the parent `Menu` at the cursor, suppresses the native menu, 500 ms long-press on touch, `disabled` opt-out. `mantine-contextmenu` exposes `MouseEvent | TouchEvent` handlers only. | Native `Menu` + `Menu.ContextMenu` is the default path for rows, tabs, turns, and the stream (F-10). `mantine-contextmenu` is a secondary path only for shared imperative menus (F-10a). **Retired by R4 (RM-6):** native `Menu.ContextMenu` is the only right-click owner; see [ui-integration-remediation.md](ui-integration-remediation.md) |
| C-02 | `OverflowList` takes priority metadata | `OverflowList` has no `priority` prop: `data`, `renderItem`, `renderOverflow`, `maxRows`, `maxVisibleItems`, `collapseFrom`, `getItemKey` | Priority is array order; hard-pinned actions use a required group outside `OverflowList` (F-09). |
| C-03 | Splitter collapses a rail to 56px | `collapse()` semantics and the collapsed pixel width are not documented in the public types | Never call `collapse`. A rail at 56px is a normal controlled size; 56 is the pane `min` (F-06). |
| C-04 | Windows sit at z-index 100-149; overlay defaults are higher | `Window` defaults to 200 (portal) / 1 (inline); core `FloatingWindow` 400; Mantine `Modal` 200, `Popover`/`Menu`/`Tooltip` 300, `Notifications`/`Lightbox`/`Spotlight` 400; `mantine-contextmenu` 9999 | Keep Mantine defaults; override only windows (100-149, inline) and the secondary context-menu provider (300). No other `zIndex` props are passed (F-05). |
| C-05 | `Tabs` lazily mounts panels | `Tabs.keepMounted` defaults to **true** (all panels would mount) | `Tabs keepMounted={false}` + per-panel `keepMounted={visited}` (F-08). |
| C-06 | Extension CSS imports are interchangeable | `@mantine/*` layer css declares `@layer mantine`; window declares `mantine-window`; border-animate declares `mantine-border-animate`; contextmenu declares `mantine, mantine-contextmenu` | Layer statement includes exactly those four, then three `ui-*` layers (F-04). |

## 5. Decisions

| ID | Decision | Rationale / rejected alternative |
|---|---|---|
| F-01 | **ThemeAdapter.** `buildMantineTheme(UiConfig) -> MantineThemeOverride`; `buildCssVariablesResolver(UiConfig) -> CSSVariablesResolver`; `applyUiCssVars(UiConfig)` writes `--ui-*` into one `<style id="ui-tokens">`. One config object, two projections. | Option A from spec 0.5. Rejected: authoring the Mantine theme and the `--ui-*` aliases separately (they drift). |
| F-02 | **Per-scheme palettes, no `auto`.** `UiConfig.palettes: { light, dark, contrast }`; `UiConfig.colors` is a derived getter for the active scheme. `colorScheme: 'light'|'dark'|'contrast'` (dark default). | `auto` would need an OS-listener path and a second resolution layer for a UI whose dark theme is the product default; it is dropped. Palettes stay per scheme so switching light/dark/contrast never discards edits. |
| F-03 | **Size presets and two font settings.** `sizePreset: 'compact'|'comfortable'|'spacious'` sets component default `size` and a spacing multiplier only. Font sizing is two explicit settings: `fontBody` (general UI) and `fontChat` (chat/turn prose). No density field. | Presets change control/row size, never typography, colors, or radius. Chat prose is the primary reading surface, so it scales on its own axis instead of inheriting the UI chrome size. |
| F-04 | **CSS layers.** Declare once, first import: `@layer mantine, mantine-contextmenu, mantine-window, mantine-border-animate, ui-base, ui-components, ui-overrides;`. App CSS only in `ui-base`/`ui-components`; custom CSS only in `ui-overrides`. | Verified layer names (C-06). Rejected: unlayered app CSS (couples to Mantine internals by specificity). |
| F-05 | **Keep Mantine overlay defaults; override two values.** `design/z-index.ts` exports `window: 100`, `windowMax: 149`, `contextMenu: 300`. Windows render inline inside a shell window layer at 100-149; Mantine `Modal` 200, `Popover`/`Menu`/`Tooltip` 300, `Notifications`/`Lightbox`/`Spotlight` 400 stay untouched. The secondary `mantine-contextmenu` provider is lowered from its 9999 default to 300. | The defaults already leave room between content and overlays (C-04). Only the window layer and the 9999 outlier need adjusting; no component passes `zIndex` for anything else. |
| F-06 | **Shell = AppShell header only + Splitter inside `AppShell.Main`.** No `AppShell.Navbar`/`Aside` (viewport-breakpoint fixed regions with their own resize controller), no AppShell `resizeHandle`. Collapse = controlled 56px pane, never `collapse()`. | One resize path (C-03). Rejected: AppShell Navbar/Aside + Splitter (two resize owners, two collapse models). |
| F-07 | **Responsive ladder from container width** (`ResizeObserver` on the shell root), 5 classes: `xl >=1440`, `wide 1200-1439`, `laptop 1080-1199`, `compact 960-1079`, `overlay <960`. Classes set *defaults*; a user override inside a class wins and is stored per class. A class change clamps, never expands a rail the class default collapses. | Works unchanged inside a popout or a window host, where viewport width is not the container width. Rejected: pure CSS media queries (cannot drive Splitter sizes). |
| F-08 | **TabRegistry.** One module-level store. `Tabs keepMounted={false}` + `keepMounted={visited}` + `keepMountedMode="display-none"`. | Lazy first mount, keep-alive after, scroll preserved (C-05). Rejected: `activity` mode (defers effects; unnecessary coupling for panels). |
| F-09 | **OverflowToolbar = required group + overflow group.** Hard-pinned items (`required`) render in a plain `Group` that never compresses. The rest go to `OverflowList` in priority order (`data` order = tier 0, tier 1 by frequency, tier 2), and `renderOverflow` renders a `Menu` (or `Popover` for rich content) with the same icons/labels/shortcuts/danger styling. | C-02. Rejected: a floor/keep-one rule on `OverflowList`; a required group expresses a pin honestly. Send/Stop is a required item, never an overflow candidate. |
| F-10 | **Context menus: native `Menu.ContextMenu` by default.** `menu-items.tsx` builds `MenuAction[]`; the kebab and the right-click menu render the same array in one `Menu`. `Menu.ContextMenu` wraps the row/tab/turn/stream target, opens at the cursor, and its `opened` is controlled so Shift+F10 / the context-menu key opens the same menu from the keyboard. | Verified 9.9.1 primitive (C-01). One component instance per target is cheap and keeps focus, Escape, and keyboard behavior native. |
| F-10a | **`mantine-contextmenu` only for shared imperative menus.** Allowed when one menu instance serves many rows (virtualized data tables, long dynamic lists) and per-row `Menu` instances would be wasteful or would remount on scroll. Provider mounted once at `zIndex: 300`, items built from the same `MenuAction[]`. | Rare by design; a screen that can mount one `Menu` per target uses F-10 instead. |
| F-11 | **WindowManager on `@gfazioli/mantine-window`.** `persistState={false}` (we own geometry); `withinPortal={false}` inside a shell window layer; `Window.Group initialZIndex={100} maxZIndex={149} zIndexStrategy="normalize"`; `withScrollArea={false}` for surfaces that own scrolling; geometry per `windows/<surfaceKey>`; dock/expand/popout via `TabRegistry.move` + P1 `popoutRegistry.open`. | Extension supplies chrome, 8 handles, bounds, z-order (spec 0.4 must-build 1). Rejected: core `FloatingWindow` (no chrome/bounds), rebuilding resize. |
| F-12 | **`BorderAnimate` only in `LiveTailBorder`, only for the live tail.** `pending -> beam`, `streaming -> draw` with `progress` derived from P3A's `{steps, done}` stage contract (`steps === 0 ? 0 : min(done/steps, streaming ? 0.99 : done/steps)`), `failed/final -> not mounted`. `respectReducedMotion` true; `animate={false}` when reduced motion resolves true. | Spec 3.3. Stages, not slots: a `party:group` placeholder inflates a slot count and makes the ring stall below 100% and move backwards ([ui-chat-stream.md](ui-chat-stream.md) 5). Rejected: a shared animated card wrapper (animation on history). |
| F-13 | **State kit is three thin wrappers** over `EmptyState`, `Alert`, `Skeleton`, each accepting `minHeight` and rendering at the loaded height. No new visual language, no new spinner. | Spec 0.4 must-build 5, 5.2. |
| F-14 | **Dialog family = `@mantine/modals` only.** `confirm`, `prompt`, `discardGuard` composed on `modals.open`; destructive confirms disable backdrop close. `discardGuard` accepts `onSave?/onDiscard/onStay?`; P4A supplies the predicate and save callback. | Spec 2.8/4.7 guard UI. Rejected: a local modal component. |
| F-15 | **Spotlight shell + action registry.** One `<Spotlight>` mount (Mantine default z-index); `registerSpotlightActions(group, actions)`; P2 registers navigation/layout/help actions only. | Spec 0.4 must-build; P3/P4/P5 append groups. |
| F-16 | **JobDock shell is data-agnostic.** `JobDockShell` takes `{activeCount, worstStatus, items, collapsed, onToggle, onOpenFeed}`; P3B supplies the store and cards. Dock sits in the shell above content and below the window layer. | Keeps P2 free of job state (spec 3.7, roadmap P3B). |
| F-17 | **Kitchen sink is dev-only** at `/<ui>/dev/kitchen-sink`, registered in the router and `host/url.ts` only when `import.meta.env.DEV`; production build contains no route. | P1's grammar has no dev route; keeping it off the production URL surface is the smallest deviation. |
| F-18 | **Client state: `zustand@^5.1.0` is the row store factory.** Theme, layout, tabs, windows, surfaces, and prefs each live in one `zustand/vanilla` store **per row**, hydrated before first paint. `UIStateClient` is transport only. Zustand is client-side; nothing about it touches the server. | Already in the locked design (spec 2.6/4.2/4.4, D-167) and locked by [ui-state-store.md](ui-state-store.md) S-12: the row is the revision and conflict unit, so a merged graph would re-serialize unrelated rows and lose per-row retry. |
| F-18a | **Persistence scopes.** (1) Memory: session state. (2) `sessionStorage`: per-window ephemeral that must survive a popout reload (e.g. last focused tab). (3) `zustand/persist` over the one-row adapter (`chronicles.ui-state.<uiId>.<namespace>.<key>.<scope>`, `profileName` stamp, `pending`, `revision`) for everything that must survive reload or reach another window. | One cache per row, one key per row, one resync path. Server writes stay behind `UIStateClient`; settings are read once at boot and refreshed by `UI_STATE_CHANGED`, never polled. |
| F-19 | **No TanStack Query wrapper for UI state.** The P1 boot read seeds the row stores; `UI_STATE_CHANGED` re-reads one row; writes go through `UIStateClient`. Query keys `["ui-state", uiId]` / `["ui-state", uiId, key, scope]` stay reserved and unused. | P1 8.10 allows the wrapper, not a third copy. Rejected: Query cache + row store + mirror (three writers, clobber on merge). Query remains the owner of domain data only. |
| F-20 | **Overlay stack.** `shell/overlay-stack.ts` records the open P2-owned overlays (window, dialog, spotlight, lightbox) in mount order; one document-level Esc handler closes only `top()`. Menus and popovers are not pushed (Mantine closes them itself), but a window's Esc path consults `top()` before closing. | Spec 4.6 "only the topmost layer handles Esc". Rejected: every overlay listening for Esc independently (double close, focus loss, a menu closing the window behind it). |
| F-21 | **Stable test hooks, never class selectors.** Every surface root renders `data-ui-surface="<id>"`, every state-kit block `data-ui-state="<empty|loading|error|content>"`, and a mounted surface root `data-ui-ready="surface"` once its first data frame is painted. E2E and visual tests select only these attributes. | I-38 / P6 A-1: Mantine class names change between minor versions, and one attribute contract also serves P3A/P3B/P4A/P4B/P5 |

### 5.1 Storage-cap audit (P1 section 12, reviewed here)

| Cap | Value | Does it bind a legitimate P2 row? | Verdict |
|---|---|---|---|
| `rowsPerUI` | 65,536 | No. Worst realistic count is one row per surface per chat (13 x open/saved chats) plus a handful of UI rows. | Keep; it stops per-message rows, which belong to a server domain. |
| `bytesPerUI` | 8 MiB | No. Largest row is `theme/active`: 12 items, 3 palettes each, plus 20 KiB `customCss` per item; `layout/shell`, `tabs/rails`, `windows/*` are sub-kilobyte. | Keep. The byte cap is the real guard; there is no per-entry cap. |
| `bytesPerProfile` | 64 MiB | No. It is exactly 8 UIs at their per-UI cap; our writers cannot reach it. | Keep as a safety rail, not a product budget, and it is why no `maxUis` exists. |
| `customCss` | 20 KiB (UI policy) | Yes, by design. | Keep; enforced client-side before the write and re-checked against `limits.bytesPerUI`. |

- P2 hardcodes no cap: every write path reads `limits` from the boot read ([ui-state-store.md](ui-state-store.md) 10) and compares.
- The audit conclusion is that no cap constrains a real P2 row; the numbers are abuse guards. The retired per-entry/per-namespace matrix is history; current caps are [ui-state-store.md](ui-state-store.md) 10 (`rowsPerUI` 65536, `bytesPerUI` 8 MiB, `bytesPerProfile` 64 MiB).

### 5.2 Upstream assumptions reviewed and corrected

| # | Assumption found in the upstream plan/spec | Problem | P2 handling |
|---|---|---|---|
| 1 | `mantine-contextmenu` is the context-menu primitive | Mantine 9.9.1 ships `Menu.ContextMenu`; a second menu library for every row adds a provider, a portal, and a second keyboard story | Native `Menu.ContextMenu` by default; `mantine-contextmenu` only for shared imperative menus (F-10/F-10a) |
| 2 | Overflow needs a priority mechanism inside `OverflowList` | The component has no priority prop; a floor hack would hide pins unpredictably | Required group + overflow group (F-09) |
| 3 | Every overlay must pass an explicit `zIndex` | Mantine's defaults already leave room between content and overlays; only the window layer and the context-menu outlier conflict | Override two values only (F-05) |
| 4 | `windows` entry is rewritten on focus | Focus changes are frequent; persisting them would rewrite the shared entry constantly and contend with host changes | Persist only the open set + host; z-order stays runtime (`Window.Group normalize`) |
| 5 | Spec 5.6 window sizes are "final values in P1" | P1 explicitly defers them to P5 | P2 ships clamp defaults; P5 owns the table (non-goal) |
| 6 | Spec 1.3 "never hardcode a width" reads as "no fixed sizes" | The same spec requires px bounds; a rail minimum is not a width | Bounds are min/max only; chrome heights live in `--ui-*` tokens, never per-screen literals |
| 7 | Custom CSS sanitization was drafted as "block every non-`data:` `url()`" | Breaks legitimate same-origin assets and `url(#id)` references | Block `@import`, `expression(`, `javascript:`, `behavior:`, `-moz-binding`; allow `url()` and report external hosts in Appearance |
| 8 | Spec 2.5 claims `mantine-contextmenu` handles Shift+F10 | The package exposes pointer handlers only | Keyboard path is the same native `Menu` with controlled `opened` |
| 9 | Spec 5.1 names a P2-owned per-UI state primitive (retired; no such type exists) | The store belongs to P1; a P2 copy would be a second cache | P2 consumes `UIStateClient` and `createRowStore` only; no P2 store, mirror, or notify loop ([ui-state-store.md](ui-state-store.md) 13) |
| 10 | "Max five in-app windows" and "max 8 popouts" are unexplained numbers | Arbitrary, but they are UX guards, not storage limits | Kept as named constants (`MAX_WINDOWS = 5`, P1 owns 8) and the overflow action is a prompt to dock/replace, never a silent refusal |
| 11 | P1 specifies no client state library although the locked design names zustand (spec 2.6, 4.2, 4.4; D-167) and instead hand-rolls a mirror plus manual subscribe/notify | Three copies of the same entries and hand-written sync; the exact class of bug the design chose zustand to avoid | Resolved upstream: one store per row, `persist` as the mirror adapter, transport-only `UIStateClient` ([ui-state-store.md](ui-state-store.md) 13) |
| 12 | P1's catalog used dotted keys (`windows.<surfaceKey>`) and an `entry` count cap | Dotted keys invite entity ids and force whole-value writes; a per-entry cap is where failure lands, not a product rule | Namespace + key + scope rows, per-row patch, three caps ([ui-state-store.md](ui-state-store.md) 4-10) |


### 5.3 Bundle and package budget (P6 P-5, budget of record)

| Cap | Value | Measured by |
|---|---|---|
| Entry chunk | <= 380 KB gzip | `webui/scripts/check-bundle.mjs` gzips each emitted `.js` |
| Each lazy chunk | <= 250 KB gzip | same |
| All JS | <= 900 KB gzip | same |
| Packaged `webui/` | <= 45 MB | same script's package check |

- Adopted verbatim from P6 P-5 ([ui-cutover.md](ui-cutover.md) 9.1) and recorded here to satisfy P6's A-2: the design spec's "bundle budget set in P2" has no other supplier in the plan set.
- P2 records the numbers and keeps the build inside them; P6 installs the failing gate and the CI job. A P2 change that pushes a chunk over budget is a P2 defect, not a P6 discovery.
- The budget is measured on each emitted chunk of each UI folder's build. Every folder has its own entry document and there is no shared or global bundle across folders (I-16).
- Data point, not a target: the Lit build measured 262.7 KB gzip entry and 27.28 MB packaged (2026-12-11); it does not ship after cutover.

## 6. Base layer - theme, tokens, CSS, overlay stacking

### 6.1 `theme/active` row (owner: ThemeAdapter; address `(ui_id="<folder>", namespace="theme", key="active", scope="ui")`)

The row is the **named-theme envelope** from the store plan and P4A A-11. One `config` per item; the adapter reads the active item.

- **Address.** `ui_id` is the static host segment the document booted from (`resolveUiId(BASE_URL)`); the row is per UI folder and per profile. A second UI folder owns its own `theme/active`, and no global theme row exists ([ui-state-store.md](ui-state-store.md) 4, 6).

```json
{
  "activeId": "default",
  "themes": [
    {
      "id": "default",
      "name": "Default",
      "updatedAt": "2026-12-11T12:00:00Z",
      "config": {
        "colorScheme": "dark",
        "sizePreset": "comfortable",
        "palettes": {
          "dark":     { "bg": "#14161a", "panel": "#1d2026", "panelRaised": "#232830",
                        "border": "#2c313a", "borderStrong": "#3a414d", "text": "#e6e8ec",
                        "muted": "#9aa3b2", "accent": "#7c9cff", "danger": "#ff6b6b",
                        "success": "#6fbf73", "dialogue": "#d9c48a", "action": "" },
          "light":    { "...": "seeded from the shipped light preset" },
          "contrast": { "...": "seeded from the shipped contrast preset" }
        },
        "fontBody": 14,
        "fontChat": 16,
        "lineHeight": 0,
        "spacing": 1,
        "radius": 6,
        "customCss": ""
      }
    }
  ]
}
```

- **Envelope rules.** `themes` holds at most 12 items; `activeId` names one of them; `config` is a complete `UiConfig`; item `updatedAt` is display-only (the row `revision` is the only compare token). The old single-`UiConfig` row shape is deleted.
- **Reading.** `buildMantineTheme`, `buildCssVariablesResolver`, and `applyUiCssVars` take `themes[activeId].config`. A missing row -> shipped defaults; a missing `activeId` item -> first item, then shipped defaults; a missing `palettes` key -> the seeded preset for that scheme. Each fallback is named, never silent.
- **Writing.** Appearance edits a draft of the active item's `config`; Save writes the whole row at its revision. Add/copy/rename/delete are commands on the same row (P4A E-17): the 12-item cap refuses a 13th copy, and the last or the active item cannot be deleted.
- **No `schemaVersion` inside the value.** The row stores the version ([ui-state-store.md](ui-state-store.md) 5); a copy inside the value would be a second source. The same rule applies to `layout/shell`, `tabs/rails`, `windows/*`, and `surfaces/*`.
- `fontBody` sizes the UI chrome (labels, menus, panels); `fontChat` sizes turn prose (boundary card, message body, reasoning preview). They are independent so a reader can enlarge chat text without inflating every button.
- `lineHeight` applies to chat prose only (0 = browser default); UI chrome uses a fixed 1.35 from `ui-base`.
- **Migration from `user.config.ui`** (preview-only, [ui-state-store.md](ui-state-store.md) 15): a one-palette legacy config becomes exactly one item, `{id:"default", name:"Default", config:<mapped>}` with `activeId: "default"`; all three palettes are seeded from the shipped presets and the migrated colors overlay the closest preset match (exact match wins, otherwise dark); `customCss` is kept. The result is written once with `revision: 0`. A flat envelope found at `revision > 0` (an early preview build) is wrapped on read, not rewritten.
- `customCss` stays under the UI policy cap (20 KiB **per item**) and under `min(limits.bytesPerUI - serializedOverhead, 20480)`.
- Nothing else is stored here: `safeMode` lives in `prefs`, rail/window geometry elsewhere.

### 6.2 Color scheme and contrast

| Stored value | Provider props | CSS hook |
|---|---|---|
| `light` | `colorSchemeManager` no-op, `defaultColorScheme="light"`, `setColorScheme('light')` on change | `data-mantine-color-scheme="light"` |
| `dark` (default) | same, `"dark"` | `dark` |
| `contrast` | `forceColorScheme="dark"` | `data-ui-contrast="true"` |

- Three schemes only. `auto` is dropped: the product default is dark, and an OS-follow mode would add a listener plus a second resolution path for no user benefit. `useComputedColorScheme` is still used where a resolved scheme is needed (media overlays, icon contrast), returning the stored scheme.
- No-op `colorSchemeManager` (`get` returns the boot value, `set`/`subscribe`/`clear` are no-ops) so Mantine never writes its own localStorage key; the `theme/active` row is the only owner.
- Contrast is a palette + `[data-ui-contrast]` rules in `ui-base`: `--ui-focus-ring` 3px, `border-strong` used for all separators, muted raised to the contrast palette value. It is not a third Mantine scheme.
- `useMantineColorScheme()` powers the Appearance control; `useComputedColorScheme('dark')` powers icon/media-overlay decisions.
- Boot: the `theme/active` row is rehydrated from its mirror key (`chronicles.ui-state.<ui>.<namespace>.<key>.<scope>`) before first paint ([ui-state-store.md](ui-state-store.md) 13.3); the adapter resolves `themes[activeId].config` and its `colorScheme` seeds `defaultColorScheme`, so there is no light flash.

### 6.3 `UiConfig` (the active item's `config`) -> Mantine -> `--ui-*`

| `UiConfig` | Mantine projection | `--ui-*` alias |
|---|---|---|
| `colors.bg` | `--mantine-color-body`, `theme.other.surface0` | `--ui-bg` |
| `colors.panel` | `theme.other.surface1` | `--ui-panel` |
| `colors.panelRaised` | `--mantine-color-default`, `theme.other.surface2` | `--ui-panel-raised` |
| `colors.border`, `borderStrong` | `--mantine-color-default-border` | `--ui-border`, `--ui-border-strong` |
| `colors.text`, `muted` | `--mantine-color-text`, `--mantine-color-dimmed` | `--ui-text`, `--ui-muted` |
| `colors.accent` | `theme.primaryColor='brand'`, `--mantine-primary-color-filled` | `--ui-accent` |
| `colors.accent` at 12% | `theme.other.accentSoft` | `--ui-accent-soft` |
| `colors.danger/success/dialogue/action` | `theme.colors.red/green/yellow` overrides + `theme.other` | `--ui-danger/-success/-dialogue/-action` |
| `fontBody` | `theme.fontSizes.{xs,sm,md,lg,xl}` = body-3, body-2, body, body+1, body+3; `theme.fontFamily` | `--ui-font-body/-label/-hint/-title` |
| `fontChat` | not a Mantine scale (chat prose only) | `--ui-font-chat` |
| `lineHeight` (0 = browser default) | `theme.lineHeights.md` for prose | `--ui-line-height` (chat prose) |
| `spacing` x `sizePreset` factor | `theme.spacing.{xs..xl}` = 0.5/0.75/1/1.5/2 rem x factor | `--ui-space-1..5` |
| `radius` | `theme.radius.{sm,md,lg}` = r*0.67, r, r*1.33; `defaultRadius='md'` | `--ui-radius-sm/md/lg` |
| `sizePreset` | `theme.components.*.defaultProps.size` | not a token |
| `customCss` | `ui-overrides` layer | not a token |

- Additional public aliases owned by the shell: `--ui-main-bar-h`, `--ui-context-bar-h`, `--ui-rail-icon-w` (56), `--ui-focus-ring`, `--ui-dock-offset`, `--ui-drawer-w`. The alias list is the public contract in `ui-styling.md`; everything else is private.
- Chrome heights switch by shell class, not by a second token table: `[data-shell-class="overlay"] { --ui-main-bar-h: 44px }` and `[data-shell-class="compact"] { --ui-main-bar-h: 48px }` live in `ui-base`.
- There is no `--ui-control-h`: Mantine's component `size` owns control height (spec 0.5 forbids a second control-height table).
- `--ui-accent` needs 10 shades for `theme.colors.brand`: `accentShades(hex)` is `generateColors` from `@mantine/colors-generator` over the validated accent (unparsable -> shipped fallback), with the active primary index set to the accent itself so a chosen accent is not re-derived; `accentSoft` stays a 12% alpha wash because the library emits no alpha variant. `primaryShade = { light: 6, dark: 5 }`; both indices are pinned, so a dark filled hover (shade 6) shares the accent and does not darken -- a distinct hover needs its own token, never a second ramp.
- `buildCssVariablesResolver` returns `{ variables, light, dark }`; it only forwards `--ui-*` aliases into the Mantine names in this table. No component-local color constants exist anywhere else.

### 6.4 Size presets and font settings

| Preset | Component `size` default | Spacing multiplier | Colors / radius / fonts |
|---|---|---|---|
| `compact` | `xs` | 0.85 | unchanged |
| `comfortable` (default) | `sm` | 1.0 | unchanged |
| `spacious` | `md` | 1.15 | unchanged |

| Font setting | Range | Default | Applies to | Token |
|---|---|---|---|---|
| `fontBody` | 11-22 px | 14 | UI chrome: labels, menus, panels, tables, forms | `--ui-font-body` (+ derived `-label` = -2, `-hint` = -3, `-title` = +1) |
| `fontChat` | 11-28 px | 16 | turn prose: boundary card, message body, reasoning preview, greeting | `--ui-font-chat` |
| `lineHeight` | 0 (browser) or 1.1-2.2 | 0 | chat prose only | `--ui-line-height` |

- Applied through `theme.components` defaults for `Button`, `ActionIcon`, `TextInput`, `Textarea`, `Select`, `Menu`, `Tabs`, `Tooltip`, `Badge`, `Pagination`, `Table`, `Modal`, `Drawer`.
- Stored inside the active item's `config` (`themes[activeId].config.sizePreset`, `.fontBody`, `.fontChat`); there is no `ui.density`, no second control-height table, and no second spacing scale.
- The preset never rewrites `fontBody`, `fontChat`, `lineHeight`, `radius`, `palettes`, or `customCss`. A reader who enlarges chat text keeps compact controls, and vice versa.
- `Appearance` exposes the two font sliders side by side with a live sample paragraph; the chat sample uses `fontChat` + `lineHeight`, the control sample uses `fontBody`.

### 6.5 CSS layer order and imports

```text
src/main.ts
  import "./design/layers.css";                              // the single @layer statement
  import "@mantine/core/styles.layer.css";
  import "mantine-contextmenu/styles.layer.css";
  import "@gfazioli/mantine-window/styles.layer.css";
  import "@gfazioli/mantine-border-animate/styles.layer.css";
  import "@mantine/notifications/styles.layer.css";
  import "@mantine/spotlight/styles.layer.css";
  import "@mantine/lightbox/styles.layer.css";              // P5: lazy in the media lightbox
  import "./design/tokens.css";                              // ui-base
  import "./design/app.css";                                 // ui-components
```

- Order: `mantine, mantine-contextmenu, mantine-window, mantine-border-animate, ui-base, ui-components, ui-overrides`. Extra `@mantine/*` packages self-declare `@layer mantine`, so they need no new layer name. The contextmenu css is imported unconditionally because the layer order names it; its provider mounts only where F-10a applies.
- `@mantine/code-highlight` css is imported lazily by the code-block component (P3A), still inside `mantine`.
- `@mantine/lightbox` css is imported lazily by the media lightbox (P5), still inside `mantine`; the entry block above names the eventual sheet set, and only the sheets in use are imported today.
- No `!important` anywhere except a documented accessibility override, which must be listed in `ui-styling.md`.

### 6.6 Custom CSS and safe mode

- Storage: `themes[activeId].config.customCss`, applied as `<style id="ui-custom">` containing `@layer ui-overrides { ... }`; tokens are applied first (different style element, earlier layer).
- `sanitizeCustomCss(css)` rejects: `@import`, `@namespace`, `expression(`, `javascript:`, `-moz-binding`, `behavior:`. `url()` stays allowed (same-origin assets and `url(#id)` references are legitimate); external hosts found in `url()` are counted and reported in Appearance as "N external references" without blocking. Rejected rules are dropped and counted as "N rules blocked".
- `safeMode` in `prefs`; when true the custom `<style>` is emptied (not deleted) and Appearance shows a persistent "Custom CSS disabled" banner with a re-enable action.
- Cap: 20 KiB policy and `limits.bytesPerUI`; on `UiStateTooLargeError` the write retries once with `customCss` trimmed from the end and shows a notice naming the row.
- Portals render into `document.body`, so custom CSS reaches dialogs, windows, menus, and toasts. `ui-styling.md` must state that isolation is retired; docs must not claim shadow-DOM isolation for React.
- Supported selector surface: `:root`, `--ui-*` variables, `data-ui-*` attributes, and `ui-*` classes. Mantine internal classes are unsupported and documented as breaking.

### 6.7 Overlay stacking

**Policy:** keep Mantine's defaults; they already leave room between content and overlays. Only two values are set by us.

| Layer | Value | Source |
|---|---|---|
| App content (stream, panels) | 0 | normal flow |
| Main bar, context bar, composer | 10 | `ui-base` (`--ui-chrome-z`) |
| Rails, job dock | 20 | `ui-base` |
| Compact drawers | Mantine default (200) | `Drawer` |
| Floating windows | 100-149 | `Window.Group initialZIndex` / `maxZIndex` (F-11) |
| Popover, Menu, Tooltip, HoverCard | Mantine default (300) | untouched |
| `mantine-contextmenu` provider | 300 | lowered from its 9999 default (F-10a only) |
| Modal, Dialog | Mantine default (200) | untouched |
| Notifications, Lightbox, Spotlight | Mantine defaults (400) | untouched |
| Dev overlay | 800 | debug only |

- Only `design/z-index.ts` exports values (`window`, `windowMax`, `contextMenu`); everything else relies on the library default. No screen passes `zIndex` for a menu, modal, tooltip, toast, or lightbox.
- Ordering that must hold and is asserted in `z-index.test.ts`: windows (149) < menu/popover (300) < toast/lightbox/spotlight (400). Windows must therefore never be portalled to `document.body` (F-11).
- Windows render in a dedicated `window-layer` element that is a sibling of the shell regions, `position:absolute; inset:0; pointer-events:none`, with each window re-enabling pointer events. No ancestor of that layer may set `overflow:hidden` or a lower stacking context.
- Menus and popovers opened inside a window portal to `document.body` (never `withinPortal={false}`), so they paint above the window regardless of the window's own stacking context.
- Equal-value layers (toast, lightbox, spotlight) resolve by mount order; the lightbox and spotlight mount after the notifications container, which is the desired order. Documented, not fought with numbers.

### 6.8 Test hooks (`data-ui-*`)

- Required attributes (I-38): `data-ui-surface="<surface-id>"` on the shell root and every rail panel, window, page, and popout root this plan renders; `data-ui-state="<state>"` on every state-kit block; `data-ui-ready="surface"` on a surface root once it is mounted and its first data frame is painted (P6 P-4 measures at it).
- `data-ui-contrast`, `data-shell-class`, and `data-ui-prose` are styling attributes, not test hooks; tests do not treat arbitrary `data-ui-*` names as selectors.
- A missing hook is a defect in the surface that owns it. E2E never falls back to a Mantine class or a text selector.
- P3A/P3B/P4A/P4B/P5 add the same three attributes to their own surface roots; P6 consumes them unchanged.

## 7. Shell

### 7.1 Region model and geometry

| Region | Owner | Sizing |
|---|---|---|
| Main bar | `ShellFrame` | height 52 (compact 48, overlay 44), `min-width:0`, no wrap, actions via `OverflowToolbar` |
| Context bar | `ChatContextBar` (P3A renders content; P2 owns the bar) | height 40, one line, middle truncation |
| Left rail | `SplitWorkspace` pane 0 | 220-420 px, default by class, 56 collapsed |
| Center | `SplitWorkspace` pane 1 | flexible, `min="560px"` |
| Right rail | `SplitWorkspace` pane 2 | 260-480 px, default by class, 56 collapsed |
| Job dock | `JobDockShell` (fixed) | `clamp(18rem,24vw,24rem)`, offset `--ui-dock-offset` |
| Overlay drawers | `ShellFrame` (`overlay` class only) | `min(320px, 86vw)`, one open at a time |

- App root `height:100dvh`, `overflow:hidden`; every region owns its own scrolling.
- Splitter handle: 8px hit area, `lineSize` 1, `data-orientation`, `aria-label` "Resize left rail" / "Resize right rail".

### 7.2 `layout` row (`namespace=layout`, `key=shell`, `scope=ui`)

```json
{
  "lastClass": "wide",
  "xl":   { "left": 300, "right": 340 },
  "wide": { "left": 260, "right": 300, "lastExpanded": { "left": 260 } }
}
```

- Classes are top-level keys of the row: a merge patch replaces the value at each key it names, so `{ "wide": { "left": 260, "right": 300 } }` changes one class without resending the row ([ui-state-store.md](ui-state-store.md) 6).
- Sparse: a class appears only after the user changes something in it. `size: 56` means collapsed; `lastExpanded` holds the width restored on expand.
- Effective size for class `C` = `layout[C].left ?? CLASS_DEFAULTS[C].left`, clamped to that class's bounds; then the 560 center guard runs.
- Writer: `layout-state.ts` only. 300 ms debounce, deep-equal skip, flush on `pagehide` and route change; one patch naming only the changed class, so a second window editing another class is not clobbered.
- Migration ([ui-state-store.md](ui-state-store.md) 15 runs the first write): `config.layout.partyWidth -> layout[guess].left`, `activityWidth -> layout[guess].right`, `imagesCollapsed -> prefs/imagesCollapsed`, where `guess` is the shell class computed from the first-run window width. `promptHeight` is dropped (the vertical composer splitter is retired, spec 1.4). Legacy values are clamped to the new bounds (left 200 -> 220, right 520 -> 480).
- `resetLayout()` deletes the class keys (Settings -> Appearance/Layout and the global menu action both call it).

### 7.3 Responsive ladder

| Class | Container width | Left default | Right default | Center | Composer |
|---|---|---|---|---|---|
| `xl` | >= 1440 | 300 | 340 | >= 560 | full utility row |
| `wide` | 1200-1439 | 260 | 300 | >= 560 | full |
| `laptop` | 1080-1199 | 260 | 56 | >= 560 | labels collapse for secondary controls |
| `compact` | 960-1079 | 56 | 56 | >= 560 | icon-only secondary controls |
| `overlay` | < 960 | drawer | drawer | full | compact, two-row |

- `useShellClass()` = `ResizeObserver` on the shell root + integer px thresholds; no CSS media queries drive sizes.
- Class change: recompute defaults, apply the class key's override if present, clamp; never expand what the class default collapses.
- `overlay` renders no `Splitter` at all (drawers), so the 560 guard cannot be violated by pane arithmetic.

### 7.4 Resize guard (pure, tested)

`guardSizes(proposed, ctx)` in `shell/split-guard.ts`:

1. Clamp each rail to its class bounds; `size < 160` snaps that rail to 56 and records `lastExpanded`.
2. `size == 56` is collapsed; expanding uses `lastExpanded` (default class width).
3. If `containerWidth - left - right - 16 < 560`: collapse the rail on the dragged side to 56 and re-check.
4. Assert, do not branch: with both rails at 56 the arithmetic needs a container >= 688, and the `overlay` class already takes over below 960, so a 560 violation is impossible while `Splitter` is mounted. The guard returns the collapsed result and a dev-only warning if it ever fires (defensive, not a code path).
5. Keyboard steps: 12 px, Shift 40 px, Home/End min/max (mapped from `useSplitter` `step`/`shiftStep`; the handle owns the keys).
6. Double-click resets the two adjacent panes to their class defaults (`resetOnDoubleClick`).

- `SplitWorkspace` drives `Splitter` with **controlled** `sizes`; `onSizeChange` runs `guardSizes` and writes the store. `collapsible` and `collapse` are never used (C-03).
- Pane units: rails `"<n>px"`, center `"100%"` with `min: "560px"`. Phase 1 verifies mixed-unit behavior; fallback is all-px sizes recomputed on container resize (records the decision in this page).
- Rail header chevron and the context-bar toggles call `setRail(class, side, 56 | lastExpanded)`; `Ctrl+B` / `Ctrl+Shift+B` do the same.

### 7.5 Rail composition

| Piece | Contract |
|---|---|
| `Rail` | `side`, `tabs` from registry, `active`, `onActivate`, `onClose`, `onToggleCollapse` |
| `RailTabStrip` | horizontal `Tabs.List` with icon + label + count/dirty/live badge; close on hover (always visible on coarse pointers); overflow into a `Menu`; never wraps |
| `IconRail` (56px) | vertical stack, 44px targets, tooltips, count badges, active marker; click expands to `lastExpanded` |
| `RailPanelHeader` | icon, title, count, search slot, filter slot, refresh, actions `Menu`; at container < 280 collapses to icon + count |
| `RailPanelBody` | the only scroll owner inside the rail |

- Left default tabs: Party, Lore & Notes, Queue. Right default tabs: Notifications, Media/Activity (spec 1.10). P3/P4/P5 supply the panels; P2 supplies the shells and the empty-rail state ("No tabs open" + `EmptyStateBlock` + tab picker).
- Panel body components are lazy: a rail panel mounts on first activation, stays mounted (`display-none`), and unmounts when closed.

## 8. TabRegistry

```ts
type TabHost = "left" | "right" | "window" | "page" | "popout";
interface TabDef {
  id: string;                       // `${kind}:${instanceKey}`
  kind: string;
  title: string;
  icon: ReactNode;
  render: () => ReactNode;
  defaultHost: TabHost;
  defaultSize?: { width: number; height: number };  // wins over the P5 kind table until P5 lands
}
class TabRegistry {
  register(def: TabDef): void;
  open(id: string, host?: TabHost): void;
  activate(id: string): void;
  close(id: string, opts?: { force?: boolean }): Promise<void>;
  move(id: string, host: TabHost): Promise<void>;
  isOpen(id: string): boolean;
  hasVisited(id: string): boolean;
  subscribe(fn: () => void): () => void;
}
```

- **Single instance:** `open` on an existing id activates and focuses the current host; it never creates a second instance or a second window.
- **Lazy:** `visited: Set<string>`; `Tabs.Panel keepMounted={registry.hasVisited(id)}` under `Tabs keepMounted={false}` (C-05).
- **Keep-alive:** `keepMountedMode="display-none"` so scroll, filters, selection, and expanded rows survive tab switches; state lives in Zustand keyed by `tab.id`, not in the panel component.
- **Move:** `move` updates `tabs/rails` (order/active/pinned) and `windows/registry` (host map) in one debounce window, then re-renders the hosts. Instance state is untouched.
- **Dirty guard:** `registerDirtyPredicate(id, isDirty)` and `registerSaveHandler(id, save)`; P4A supplies both. `close`/`move`/host transfer call `assertCanLeave(id)` -> `discardGuard` dialog (Save / Discard / Stay). `P2` owns the dialog, not the save.
- `tabs/rails` row:

```json
{
  "rails": {
    "left":  { "order": ["party:main", "lore:main"], "active": "party:main", "pinned": ["party:main"] },
    "right": { "order": ["notifications:main"], "active": "notifications:main", "pinned": [] }
  }
}
```

- Tab ids are opaque strings inside the value; the store never parses or normalizes them. The P1 dotted/entry-key convention is retired, and no key grammar applies to value contents.
- Closing the last tab in a rail records an empty order; the rail renders its empty state, not a blank panel.
- Keyboard: Arrow/Home/End move focus inside the strip, Enter activates, `Alt+W` closes the active tab, middle-click closes a clean tab. Suppressed inside editable elements.

## 9. OverflowToolbar

```ts
interface ToolbarItem {
  id: string;
  tier: 0 | 1 | 2;                  // spec 2.1 frequency tier
  required?: boolean;               // hard pin: never compressed, never in the overflow menu
  icon: ReactNode;
  label: string;
  compactLabel?: string;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  hidden?: boolean;
  onSelect(): void;
}
```

- Two groups, one visual row. `required` items render in a plain `Group` (never compressed, icon-only below the compact breakpoint). Everything else goes to `OverflowList` sorted by `tier` then declaration order, with `getItemKey={(i) => i.id}`, `collapseFrom="end"`, `maxRows={1}`.
- `renderItem`: `Button` (icon + label) above the compact breakpoint, `ActionIcon` + `Tooltip` below; disabled items keep a tooltip explaining why; danger items get the danger treatment, never color alone.
- `renderOverflow`: a `Menu` (default) or `Popover` (when the compressed content is richer than menu items, e.g. a variant strip) with the same order, icons, labels, shortcuts (`Kbd`), disabled reasons, and danger styling as the visible items.
- Pinning is explicit: a caller that must never lose an action marks it `required`. There is no heuristic floor, no `maxVisibleItems` guess, and no reordering at runtime.
- Contract with P3B: Send/Stop is a `required` item and never an overflow candidate. Contract with P3A: the turn action row uses `required` for copy and kebab, tiered items for the rest.
- Overflow rules from spec 2.10 apply to every action bar: no wrap, no horizontal scroll, no clipped hit area.

## 10. Menus and context menus

**Default: one native `Menu` per target.** Mantine 9.9.1 ships `Menu.ContextMenu` (verified): wrapping the target makes right-click open the parent menu at the cursor, suppresses the native menu, long-presses on touch (500 ms), and honors `disabled`. No extra library, no second portal, native focus/Escape/keyboard.

```ts
type MenuKind = "turn" | "tab" | "row" | "stream" | "window";
interface MenuAction {
  id: string;
  label: string;
  icon?: ReactNode;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean | (() => boolean);
  hidden?: boolean | (() => boolean);
  children?: MenuAction[];
  run(target: unknown): void | Promise<void>;
}
registerMenuSource(kind: MenuKind, resolver: (target: unknown) => MenuAction[]): void;
useSurfaceMenu(kind: MenuKind, target: unknown): {
  menu: ReactNode;                  // <Menu> with items, opened state, and Menu.ContextMenu wrapper
  onKeyDown: (e: KeyboardEvent) => void;   // Shift+F10 / ContextMenu key -> open at element
};
```

- `MenuAction[]` is the only vocabulary: the kebab button, the right-click menu, and the overflow menu render the same array through `renderMenuItems(actions)`.
- Shift+F10 / the context-menu key sets the controlled `opened` state; the menu opens anchored to the focused element. Pointer right-click goes through `Menu.ContextMenu`. One component, one focus path.
- **`mantine-contextmenu` (F-10a) is the exception**, allowed only when one menu instance serves many rows: virtualized data tables, long dynamic lists, and similar cases where per-row `Menu` instances would multiply portals or remount during scroll. In that case the provider is mounted once at `zIndex: 300` and the items come from the same `MenuAction[]`.
- Turn/tab/row/window actions are registered by P3/P4/P5; P2 ships the registry, the item renderer, and the `Menu.ContextMenu` wrapper so a screen cannot add a second menu vocabulary.
- Destructive actions always come with `confirm` (F-14) and state the blast radius in the dialog body.

## 11. WindowManager

```ts
type WindowKey = string;            // normalized surface key; also the `windows/<surfaceKey>` key
interface WindowRecord {
  key: WindowKey;
  tabId: string;
  host: TabHost;                    // "window" | "rail" | "page" | "popout"
  collapsed: boolean;
}
interface Geometry { x: number; y: number; width: number; height: number; }
```

| Row | Contents | Writer |
|---|---|---|
| `windows/registry` | `{ open: WindowKey[], host: Record<WindowKey, TabHost> }` (open set + host, no z-order) | `window-manager.ts`; written on open/close/host change only |
| `windows/<surfaceKey>` | `{ x, y, width, height, collapsed }` | the window itself (drag/resize end, 300 ms debounce) |

- Focus/raise order is runtime only (`Window.Group zIndexStrategy="normalize"`); it is never persisted, so focusing a window does not rewrite a row.
- Splitting geometry into `windows/<surfaceKey>` keeps one writer per row and prevents a drag from 409-ing a host change ([ui-state-store.md](ui-state-store.md) 12).
- **Chrome:** `Window` supplies title bar, 8 resize handles, `dragBounds`, `keepInBounds` (default true), keyboard resize (10/50 px, Home/End). Title bar renders icon, title, status badge, then Dock, Pop out, Expand, Tools, Close.
- **Z-order:** `Window.Group id="main"`, `withinPortal={false}`, `initialZIndex={Z.window}`, `maxZIndex={Z.windowMax}`, `zIndexStrategy="normalize"`; each `Window` gets the same numbers, `withinPortal={false}`, and `persistState={false}`. The group mounts in the shell `window-layer` (6.7), never inside a scrolling region.
- **Sizing:** default `clamp(360px,34vw,560px)` x `clamp(320px,50dvh,640px)` until P5's kind table lands; `minWidth={320}`, `minHeight={240}`, `maxWidth="92vw"`, `maxHeight="88dvh"`.
- **Cascade:** new window at last geometry + 16 px, clamped into the shell; max 5 in-app windows, then `ConfirmSheet` offering "Dock the oldest" or "Replace".
- **Host transfer:** `dock(key, rail)` -> `TabRegistry.move(tabId, rail)`; `expand(key)` -> `move(tabId, "page")` via the P1 route; `popout(key)` -> `popoutRegistry.open({ kind, chatId, tab })`, on `"opened"` set `host="popout"` and keep the record so "Focus popout" replaces "Pop out"; `focus(key)` -> `popoutRegistry.focus(key)`. On `POPOUT_CLOSED` restore the previous host; master-initiated close is `popoutRegistry.requestClose(key)`, never `win.close()`. P2 never touches the child document (P1 9.2).
- **Esc stack:** a window closes on `Esc` only when `overlayStack.top()` is that window (F-20); an open menu, popover, dialog, lightbox, or spotlight inside it closes first.
- **Restore:** clamp on mount and on container resize; a window with < 64 px visible moves to the cascade origin. Reduced motion: no transition on position restore.
- `Window.Group` layout commands (snap left/right, fill, columns, rows, tile) are wired to the Tools menu; the Tools button (`withToolsButton`) is disabled so there is one layout vocabulary.
- `withScrollArea={false}` for every surface that owns scrolling (stream, 3-pane, list); `true` only for short form windows.

## 12. LiveTailBorder

```tsx
<LiveTailBorder state="pending|streaming|failed|final" progress={{ steps: 3, done: 1 }} />
```

| State | `variant` | `animate` | Mounted |
|---|---|---|---|
| `pending` (no token yet) | `beam` | true unless reduced motion | yes |
| `streaming` | `draw` with `progress = steps === 0 ? 0 : min(done/steps, 0.99)` | true unless reduced motion | yes |
| `failed` | none (static danger ring from the turn card) | false | no |
| `final` | none | false | unmounted |

- `respectReducedMotion` stays at its verified default (theme `respectReducedMotion`) and is additionally forced by `prefers-reduced-motion`; reduced motion renders the static 2px accent ring.
- Only the live tail is wrapped; historical turns and sealed tail groups never import this component (lint-level rule: `live-tail-border` may only be imported by the current-tail module).
- The wrapper must not add layout height: it renders an absolutely positioned border over the existing card box (`offset=-1`, `borderWidth={2}`, `radius` from the theme).
- Progress comes from P3A's stage contract `{steps, done}` ([ui-chat-stream.md](ui-chat-stream.md) 5): `steps` = stages present in the annotation, `done` = stages whose candidate is committed. P2 renders the ratio and the clamp; it owns no pipeline knowledge and never counts rows or slots.

## 13. State kit, dialogs, Spotlight, job dock, kitchen sink

### 13.1 State kit

| Block | Base | Contract |
|---|---|---|
| `EmptyStateBlock` | `EmptyState` + `EmptyState.Actions` | `icon`, `title`, `description?`, `action?`; `minHeight` default 180; copy from spec 3.10 |
| `ErrorBlock` | `Alert color="red"` | `title`, `message`, `retry?`, `requestId?` (copyable); inline only, never toast-only |
| `SkeletonBlock` | `Skeleton` | `variant: "rows" \| "panel" \| "media"`; 3-5 rows; same height as the loaded block |

- Every wrapper accepts `minHeight` and is tested for height parity across empty/loading/error/content (spec 5.2 last bullet).
- No new illustrations, spinners, or copy style; icon set is `@tabler/icons-react` only.

### 13.2 Dialog family

| Helper | Composition | Options |
|---|---|---|
| `confirm({title, body, confirmLabel, destructive?, requireText?})` | `modals.openConfirmModal` | `closeOnClickOutside: !destructive`, danger button |
| `prompt({title, label, initial?, validate?})` | `modals.open` + `TextInput` | Save disabled until valid; Enter submits |
| `discardGuard({onSave?, onDiscard, onStay?})` | `modals.openConfirmModal` | Save / Discard / Stay; Save disabled when `onSave` is absent or validation fails |

- All three use Mantine's default modal z-index (6.7); `centered`, `withCloseButton`, and body copy follow spec 1.8. No local `Modal` usage outside this module.
- `discardGuard` is the only guard UI; P4A calls it from every close path (route, tab, window dock, UI switch, `beforeunload`).

### 13.3 Spotlight

- `<SpotlightShell>` renders `<Spotlight shortcut={null} tagsToIgnore={["input","textarea","select","[contenteditable]"]} triggerOnContentEditable={false} />` at Mantine's default z-index; `Ctrl/Cmd+K` is registered by `KeyScope` (P2 opens it, P3/P4 add scopes) so there is one hotkey owner.
- `registerSpotlightActions(group, actions)` appends to one registry; P2 registers: open Settings, Switch UI, Toggle left/right rail, Reset layout, Reopen last closed tab, Shortcut help, Kitchen sink (dev only).
- Actions that navigate use the P1 URL helpers, not `location.href` strings.
- Help sheet renders from the same registry plus the key scope registry (no hand-written shortcut list).

### 13.4 JobDock shell

```tsx
<JobDockShell
  activeCount={number} worstStatus={"queued"|"running"|"failed"|"done"}
  items={ReactNode[]} total={number}
  collapsed={boolean} onToggle={() => void} onOpenFeed={() => void}
/>
```

- Fixed bottom-right, `width: clamp(18rem,24vw,24rem)`, `bottom: calc(var(--ui-dock-offset) + 12px)`, `z-index: 20` (below the window layer, above content); renders 3 cards plus `+N`, or a pill with count + worst status.
- `Ctrl+J` toggles; `Esc` does not (it belongs to the overlay stack); survives rail collapse, changes of class, and route changes.
- Never covers the composer's Send: the shell sets `--ui-dock-offset` to the composer height and the dock adds its own margin.
- The shell owns layout, focus order, and `aria-live="polite"` announcements hooks; P3B owns the store, cards, toasts, thumbnails, filters, and retry.

### 13.5 Kitchen sink

- `dev/kitchen-sink.tsx` at `/<ui>/dev/kitchen-sink` (DEV only) renders every primitive: theme/preset/scheme matrix, splitter at every class, tab registry with 3 lazy tabs, overflow toolbar at 6 widths, context menu (pointer + keyboard), window with 2 instances + dock/popout stubs, live border in all 4 states, state kit triple, dialogs, spotlight, job dock, z-index probe.
- It replaces the Lit `?window=ui-kit` example and is the manual test bed for spec 5.7 viewport and container matrices.
- `docs/generated/ui-components.md` regeneration is a P6 dependency (docsgen does not read `app-react` yet); this page records it, P2 does not fix it.

## 14. Client state kit

One reactive graph of row stores, three boundaries. Zustand is the client cache (not a server concern); the server only stores rows.

| Layer | Owner | What it is |
|---|---|---|
| Transport | P1 `UIStateClient` ([ui-state-store.md](ui-state-store.md) 13) | REST calls + revision/conflict/debounce/caps. No React, no cache, no notify loop |
| Reactive cache | P1 `host/ui-state-row.ts`, created by `bootstrapHost` | one `zustand/vanilla` store per `(namespace, key, scope)`, rehydrated before first paint; P2 only selects |
| Components | screens | `useRow(store, selector)` over `HostContext.rows`; a component never subscribes to a persisted row directly |
| Server data | P3-P5 | TanStack Query, keyed separately |

- Hydration order: each row store is created with `skipHydration` -> `rehydrate()` synchronously (localStorage, pre-paint) -> apply theme tokens -> render -> the batch read resolves -> rows merge by revision -> a failed read keeps the mirror. No copy step and no manual notify path.
- Writes: component action -> `store.setState` (instant, reactive) -> 300 ms per-row `UIStateClient.put`/`patch` -> `UI_STATE_CHANGED` -> other windows re-read one row and `setState`. One writer per row, one cache per row.
- **Settings are not polled.** Read once at boot, refreshed only by `UI_STATE_CHANGED` or an explicit reset. No interval, no `refetchOnWindowFocus` for UI state.
- `zustand/persist` appears only in P1's one-row adapter behind the mirror (`chronicles.ui-state.<ui>.<namespace>.<key>.<scope>`, `profileName` stamp, `pending` flag) and, if a P2 surface needs one, a per-window `sessionStorage` store (e.g. last focused tab across a popout reload). P2 never adds a `persist` key for a durable row.
- Forbidden: a merged store with a splitter adapter, a component-local `useState` copy of a persisted row, a hand-written subscribe/notify wrapper, and any `useMutation` that writes UI state (P1 8.10).

## 15. Phases

### Phase 0 - Playwright base harness (P2 owns)

**Status:** COMPLETE (2026-12-12). Landed: `webui/playwright.config.ts` (`serve:assemble` first, then `e2e/workers/serve.mjs`); two worker servers (4930/4931) each with a fresh data dir and companion autolaunch off, `-webui-root` at the assembled `webui/.serve/`; `e2e/fixtures/` templates incl. the persistent-only `states` fixture; `e2e/workers/ports.ts`; `scripts/e2e/mock-provider.mjs`; `e2e`/`e2e:ui`/`e2e:install` + `@playwright/test`. Verification: 2 workers boot `/react/` with `data-ui-surface="host"` and `data-ui-ready="surface"`, open the fixture chat, and prove isolation through `layout/shell.wide.left`; React entry chunk 120 KB gzip. Seeds `theme/active`, `layout/shell`, and `prefs/safeMode`; isolation via `layout/shell.wide.left`.

**Files.** `webui/playwright.config.ts` (base runner: projects, `webServer`, `UI_BASE`), `webui/e2e/fixtures/` (global templates, incl. the persistent-only `states` fixture), `webui/e2e/workers/` (per-worker materialization helper), `webui/scripts/e2e/mock-provider.mjs` (transient states driven live), `webui/package.json` scripts `e2e`, `e2e:ui`, `e2e:install` plus the `@playwright/test` dev dependency.

- `webServer` depends on `serve:assemble`: its command runs `npm run serve:assemble` before starting the Go server, so `StaticRoot` is `webui/.serve/` and never the repo `webui/` ([ui-host.md](ui-host.md) H-16). The config fails with the build command when `.serve/<ui>/index.html` is absent instead of serving a stale folder.
- `webServer` starts the Go server with a per-worker data directory under that worker's temp root, and `UI_BASE` points at the assembled folder (`/react/`, trailing slash kept).

**Invariants.**

- One base runner. P3A/P3B/P4A/P4B/P5/P6 add specs and projects; none adds a second runner or its own `webServer` (I-33).
- `webServer` starts the real Go server with `StaticRoot` at the assembled `webui/.serve/` that `serve:assemble` produced ([ui-host.md](ui-host.md) H-16) and a fresh per-worker data directory; the repo `webui/` is never the static root (I-34).
- Global fixtures are templates; each worker materializes a fresh copy, so no mutable fixture is shared across workers.
- The `states` fixture contains persistent states only. Transient states (`pending`, `streaming`, `running`, `saving`) are driven live through the mock provider (I-35).
- `UI_BASE` is normalized with a trailing slash (`/react/`, `/default/`); assertions never concatenate a bare base (I-40).
- Selectors are the F-21 `data-ui-*` hooks, never Mantine classes.
- P6 consumes this harness at cutover; it does not invent one.

**Exit.** Two workers run in parallel against separate data directories with no cross-talk; `npm run serve:assemble` produces `webui/.serve/{default,react}` and the server log names that root; a spec boots the React build at `/react/`, opens a fixture chat, and asserts a `data-ui-surface` root.

### Phase 1 - Theme base and design tokens

**Status:** COMPLETE (2026-12-12). Landed: `webui/app-react/src/design/{layers.css,ui-config.ts,theme-adapter.ts,custom-css.ts,z-index.ts,tokens.css,app.css,mantine-provider.tsx,notifications.tsx}` + 5 test files; `src/test/setup.ts`; `main.ts` mounts `AppProviders` inside the `bootstrapHost` mount seam; `react`/`react-dom`/`@mantine/{core,hooks,modals,notifications,spotlight}`/`@tabler/icons-react`; tsconfig JSX. Verification: 87 design tests (3 schemes x 3 presets x 2 font extremes in happy-dom, zero writes), 167 total React tests, `build:react` emits `webui/react/`; custom CSS confined to `ui-overrides` and emptied under safe mode; missing row/envelope renders shipped defaults with zero writes. `docs/subsystems/ui.md` and `docs/ARCHITECTURE.md` updated.

**Files.** `webui/app-react/src/design/{layers.css, theme-adapter.ts, ui-config.ts, custom-css.ts, z-index.ts, tokens.css, app.css, mantine-provider.tsx, notifications.tsx, z-index.test.ts, theme-adapter.test.ts, ui-config.test.ts, custom-css.test.ts}`; `webui/app-react/src/main.ts` (modified) mounts `AppThemeProvider` + `Notifications` + `ModalsProvider` + `Spotlight` placeholder around the landed `bootstrapHost` mount (the `mantine-contextmenu` provider is not mounted; F-10a mounts it per screen if ever needed).

**Server facts this phase consumes (landed, not restated).**

- `server/src/themeid` is the single owner of the id grammar (`Valid`) and reserved set (`Reserved`, `ReservedSegments`); `httpapi/static.go` and `uistate` both call it. The TypeScript check in `webui/app-react/src/host/uiid.ts` is a boot-time sanity check on the static host segment only: no reserved list, no second grammar.
- `GET /ui-version` is unauthenticated and returns `{apiVersion, version}`; the handshake compares it with `ui.json.apiVersion` and blocks mount only on a numeric mismatch.
- `GET /uis` returns `[{id, name, version, apiVersion, entry, hasMetadata}]`, sorted `default` first, including metadata-less folders; `apiVersion` is omitted when `ui.json` does not declare it.
- `theme/active` is addressed `(ui_id="<folder>", namespace="theme", key="active", scope="ui")`: the folder segment `resolveUiId` returned at boot. There is no global row and no per-scheme row.

**Invariants.**
- `buildMantineTheme` is pure and total: any normalized `UiConfig` yields a theme; no `undefined` color reaches Mantine.
- `applyUiCssVars` writes only `--ui-*`; the resolver maps only documented names.
- Layer order is declared before any layered import; no unlayered app CSS.
- `safeMode` empties the custom style element and the row keeps the CSS text.
- `theme/active` is rehydrated from its mirror key before first paint; the adapter resolves `themes[activeId].config` or the shipped defaults, and a missing row renders defaults with zero writes.
- The root element carries `data-shell-class` and the appearance surface the F-21 hooks before any test selects on them.

**Exit:** unit tests green; a scratch page renders Button/Text/Input/Panel/Alert in all three schemes x three presets with both font settings at their extremes; computed styles show the `--ui-*` values; custom CSS applies inside `ui-overrides` and stops when safe mode is on.

### Phase 2 - Shell, splitter, tabs

**Status:** COMPLETE (2026-12-12). Landed: `webui/app-react/src/shell/{app-shell.tsx, split-workspace.tsx, split-guard.ts, responsive.ts, layout-state.ts, rail.tsx, overflow-toolbar.tsx, menu.tsx, key-scope.ts}`, `src/shell/tabs/{registry.ts, tab-strip.tsx, dirty-guard.ts}`, `src/state/rows.ts`, a test per module (`split-guard` 43, `layout-state` 19, `tabs/registry` 19, `tabs/dirty-guard` 13, `overflow-toolbar` 7, `menu` 9, `key-scope` 19, `app-shell` 7, `state/rows` 5), `src/test/rows.ts` fixtures, and the real `tabs/rails` catalog default. `findRowStore`/`useRowValue` moved out of `design/mantine-provider.tsx` into `state/rows.ts` (one owner; the provider re-exports for `main.ts`). `vitest.config.ts` now collects `.test.tsx`. Verification: `npm run test:react -- src/shell src/state` 141 pass; full `npm run test:react` 308 pass (23 files); `npm run build:react` exit 0 with a 123.02 KB gzip entry chunk; `tsc --noEmit` clean. Not mounted in `main.ts` yet -- Phase 3 (windows/overlays) and Phase 5 (routes) mount it, so the Phase 0 `/react/` harness still sees the host scaffold. **Superseded 2026-12-13:** the mount is still absent from the tree (`shell/app-shell.tsx` center is an empty div; only the popout route and the library page mount a layer), so this status is not a signoff on 6.7. The single per-document layer is R1 of [ui-integration-remediation.md](ui-integration-remediation.md).

**Files.** `webui/app-react/src/shell/{app-shell.tsx, split-workspace.tsx, split-guard.ts, responsive.ts, layout-state.ts, rail.tsx, tabs/registry.ts, tabs/tab-strip.tsx, tabs/dirty-guard.ts, overflow-toolbar.tsx, menu.tsx, key-scope.ts, split-guard.test.ts, layout-state.test.ts, tabs/registry.test.ts, overflow-toolbar.test.ts, menu.test.tsx, app-shell.test.tsx}`; `webui/app-react/src/state/rows.ts` (typed `useRow`/`getRow` selectors over `HostContext.rows`; owns no transport, mirror, or persistence).

- `state/rows.ts` is the only P2 module that touches a row store, and it only selects from the stores `bootstrapHost` already created and rehydrated.

**Interface lock (2026-12-12; consumed by Phases 3-5).** Signatures below are the P2 contract; later phases extend them and never fork a second registry, menu vocabulary, or guard.

| Module | Exported contract |
|---|---|
| `state/rows.ts` | `findRowStore(rows, ns, key, scope?)`, `getRow<T>(ctx, ns, key, scope?)`, `useRowValue<T>(store)`, `useRow<T>(ctx, ns, key, scope?)`; selects only, never writes, never invents a default |
| `shell/responsive.ts` | `ShellClass`, `shellClassForWidth`, `clampRailSize`, `RAIL_COLLAPSED` 56, `RAIL_BOUNDS`, `CENTER_MIN` 560, `SPLITTER_CHROME` 16, `CLASS_DEFAULTS`, `useShellMetrics(ref) -> {shellClass, width}` (one ResizeObserver -> `documentElement[data-shell-class]`); `useShellClass` delegates to it |
| `shell/split-guard.ts` | `guardSizes({left,right}, {containerWidth, shellClass, side?, lastExpanded?}) -> {left,right,lastExpanded,collapsed,warning?}`, `toPixels`; pure |
| `shell/layout-state.ts` | `LayoutRow`, `resolveRailSizes(row, cls)`, `createLayoutWriter({store}) -> {apply(cls, patch), flush, dispose}`, `bindLayoutLifecycle(writer)`; 300 ms debounce, deep-equal skip, pagehide/popstate flush |
| `shell/tabs/dirty-guard.ts` | `registerDirtyPredicate`, `registerSaveHandler`, `isTabDirty`, `clearTabGuards`, `setLeaveGuard`, `assertCanLeave(id)` |
| `shell/tabs/registry.ts` | `TabHost`, `TabDef`, `RailsRow`, `createTabRegistry({store, guard?})` with `register/open/activate/close/move/isOpen/hasVisited/snapshot/subscribe`; writes `tabs/rails` only, host map stays runtime until Phase 3 |
| `shell/tabs/tab-strip.tsx` | `RailTabStrip`, `TabPanels`; rendered inside `Tabs keepMounted={false} keepMountedMode="display-none"`, panel `keepMounted={visited}` |
| `shell/rail.tsx` | `Rail`, `IconRail`, `RailPanelHeader`, `RailPanelBody`; the module derives its own `narrow` header from `width < 280`, so the shell's single observer is the only measurement |
| `shell/overflow-toolbar.tsx` | `ToolbarItem`, `splitToolbarItems`, `OverflowToolbar`; `required` renders outside `OverflowList` |
| `shell/menu.tsx` | `MenuKind`, `MenuAction` (incl. `disabledReason?`), `registerMenuSource`, `createMenuRegistry`, `renderMenuItems`, `SurfaceMenu`/`useSurfaceMenu(kind, target)` with controlled `opened` |
| `shell/key-scope.ts` | `chordsMatch`, `createKeyRegistry`, `KeyScope`, `shellBindings({toggleRail, toggleSpotlight, closeActiveTab})` |
| `shell/app-shell.tsx` | `AppShell({context, registry?})`; one `SplitWorkspace` for both rails; `data-ui-surface="shell"`, `data-ui-ready="surface"` |

- `Splitter` in 9.9.1 has no per-pane `size` and no `defaultSizes`: `SplitWorkspace` drives controlled `sizes` as **all-px** `[left, center, right]` with the center recomputed from the container width. This is the U-1 fallback; mixed units stay unverified and unpicked. `collapsible`/`collapse` are never passed (C-03).
- `Menu.ContextMenu` takes exactly one ref-accepting child and ships no keyboard handler: Shift+F10 / the ContextMenu key dispatch a synthetic `contextmenu` at the focused element, then flip the controlled `opened`. Both paths render `renderMenuItems(actions)`.
- Defaults write nothing: a missing `layout/shell` or `tabs/rails` row resolves to class defaults and the empty-rail state with zero PUT requests. `lastClass` is read-only until the migration owner lands.

**Invariants.**
- One `SplitWorkspace` for both rails; no second splitter implementation.
- Rails never render below 56; the center never renders below 560 while `Splitter` is active.
- Class change never expands a rail the class collapses and never writes a value it did not receive from the user.
- `layout` writes are debounced, merge-only, and flushed on `pagehide`.
- The row stores are P1's `host/ui-state-row.ts` instances, created and rehydrated once by `bootstrapHost`; `state/rows.ts` only selects from them. No P2 module creates a store, mirror, or transport, and no component subscribes to a persisted row directly.
- A tab has one host; `open` twice focuses once; panels mount on first activation only.
- `required` toolbar items never enter the overflow menu.
- The shell root and every rail panel carry `data-ui-surface`; ready boundaries carry `data-ui-ready="surface"` (6.8).

**Exit:** `guardSizes` table tests at 960/1024/1080/1280/1440/1920 pass; shell renders 5 classes; layout restores across reload and mirrors in a second window via `UI_STATE_CHANGED`; tab registry tests cover single instance, lazy, keep-alive, move, dirty guard delegation; `Menu.ContextMenu` opens on right-click and on Shift+F10 with identical items.

**Resolved in Phase 2.**

- U-1 -> **all-px sizes**: rails `[left, center, right]` in px with `center = containerWidth - left - right - 16`, recomputed on container resize. The guard table yields centres 832/896/748/704/784/1264 at 960/1024/1080/1280/1440/1920, and mixed units stay unverified and unused.
- `Splitter` handle labels are safe: the ESM spreads caller handle props before the hook's own, and the hook never sets `aria-label`, so `Resize left/right rail` survives with role, tabindex, Arrow/Home/End, and double-click reset intact.
- `overlay` drawers render the rail **expanded** (`lastExpanded ?? bounds.min`), never the 56 px icon column; a 56 px drawer would be an unusable sliver of icons. Rail toggles in `overlay` open one drawer at a time and persist nothing.
- RFC 7396 deletes `active: null` on the wire, so `readRails` maps a missing `active` back to `null` and "close the last tab" round-trips to the empty-rail state.
- `MenuAction.disabledReason` was added: the overflow dropdown needs the same disabled hint the visible path shows through a `Tooltip`/`title`.
- `Tabs.keepMountedMode="display-none"` is confirmed in this version: an inactive kept panel gets an inline `display: none`, so scroll, filters, and selection survive a tab switch; `Tabs.Panel` calls its render callback only once it is visited.
- Class transitions write nothing. `lastClass` stays read-only, the tab registry emits one `tabs/rails` merge patch per operation naming only the rails that changed, and every layout write is 300 ms debounced with a deep-equal skip and a `pagehide`/`popstate` flush.

### Phase 3 - Windows, menus, overlays, terminal surfaces

**Status:** COMPLETE (2026-12-12). Landed: `src/windows/{window-geometry.ts, window-manager.ts, window-host.tsx, live-tail-border.tsx}` (`readGeometry`/`defaultGeometry`/`cascadeGeometry`/`clampGeometry`; `createWindowManager` + `createGeometryPort` owning `windows/registry` open-set+host and the lazily created `windows/<surfaceKey>` geometry rows; `WindowLayer` = `Window.Group` at `Z.window..Z.windowMax`, `withinPortal={false}`, `persistState={false}`, `zIndexStrategy="normalize"`, one `overlayStack.bind()`); `src/shell/{overlay-stack.ts, dialogs.tsx, spotlight.tsx, job-dock.tsx}`; `src/panels/state-blocks.tsx`; `src/dev/kitchen-sink.tsx`; `windows/registry` value `{open:[],host:{}}` plus `WINDOW_GEOMETRY_DEFAULT` and the dynamic `windows/<surfaceKey>` fallback in `host/ui-state-catalog.ts`; the two missing extension layer sheets in `main.ts`; `@gfazioli/mantine-window@3.4.10` and `@gfazioli/mantine-border-animate@3.2.3` installed. Verification: `test:react -- src/windows src/shell src/panels src/design` 301 pass (22 files), full 388 pass (33 files); `tsc --noEmit` and `build:react` clean (123.03 KB gzip entry, kitchen sink dev-only and absent from the bundle); `docs/subsystems/ui.md` extended at 80 lines. No server change, no `webui/app/**` edit.

**Files.** `webui/app-react/src/windows/{window-manager.ts, window-host.tsx, window-geometry.ts, live-tail-border.tsx, window-manager.test.ts, window-geometry.test.ts, live-tail-border.test.ts}`; `webui/app-react/src/shell/{overlay-stack.ts, overlay-stack.test.ts, menu.test.tsx (extended with pointer/keyboard context-menu cases), dialogs.tsx, spotlight.tsx, job-dock.tsx, dialogs.test.ts, job-dock.test.tsx, spotlight.test.ts}`; `webui/app-react/src/panels/state-blocks.tsx`; `webui/app-react/src/dev/kitchen-sink.tsx`; `webui/app-react/src/design/z-index.test.ts` (extended).

**Invariants.**
- Windows never exceed `Z.windowMax`; normalize strategy only; `persistState` false; geometry only through `windows/<surfaceKey>`.
- Host transfer never clones a tab; popout handoff never reads the child document.
- `LiveTailBorder` is imported by one module only; history never animates.
- One dialog implementation, one spotlight registry, one menu vocabulary.
- `Esc` closes exactly one layer: the top of `overlay-stack`, never a window behind an open menu.
- State blocks keep height parity across states.
- Window, panel, and dialog roots carry `data-ui-surface`; every state-kit block carries `data-ui-state` (6.8).

**Exit:** window tests cover open/focus/cascade/max-5/clamp/restore/dock/popout/close; z-index order test green; kitchen sink manual matrix passes at 320-1920; live border stops on finalize and under reduced motion.

**Resolved in Phase 3.**

- U-3 -> **`overlay-stack` is the only Esc owner**: windows push `{kind:"window", onEsc}`; dialogs/spotlight/lightbox push entries with no `onEsc` and return `"self"`, so the window entry stays on top. Menus/popovers are not pushed; a `[role="menu"]`/`[data-ui-esc-blocker]` predicate returns `"blocked"` and closes nothing, so the first Esc closes the menu and the second closes the window. One `bind()` call site, mounted by `WindowLayer`.
- U-2 -> **geometry-side clamp is tested, the group-rect clamp is manual**: `clampGeometry`/`cascadeGeometry`/`boundsChanged()` keep `MIN_VISIBLE` 64 px inside the container and sizes inside `minWidth 320`/`92vw` x `minHeight 240`/`88dvh`; happy-dom has no layout, so a real drag at 960/1280/1920 (U-2's 3 classes) stays in the Phase 4 manual matrix.
- `Window.Group` `zIndexStrategy="normalize"` derives z from stack order inside 100-149; focus/raise writes nothing, and `z-index.test.ts` now asserts the band is exactly 50 wide and strictly below menus (300) and toasts/lightbox/spotlight (400).
- Registry semantics fixed in code and tests: `open` holds only surfaces hosted as an in-app window (`host[key]="window"`) or handed to a popout (`host[key]="popout"`); dock/expand delete both entries; `open` at `MAX_WINDOWS = 5` returns `"limit"` with no write; `open`/`restore` focus instead of duplicating a tab.
- Geometry persistence is drag/resize-end only with a deep-equal skip, and one patch names only `open` or `host`, so a drag cannot 409 a host change ([ui-state-store.md](ui-state-store.md) 12).
- `live-tail-border.test.ts` enforces the single-importer rule by scanning `src/**` (its own module, its test, and the `src/dev/kitchen-sink.tsx` demo excepted).

**Recorded gaps (Phase 4 scope).**

- Collapse write-back: `@gfazioli/mantine-window@3.4.10` exposes `collapsed` as an initial value with no collapse callback, so `windows/<surfaceKey>.collapsed` is a seed only; a header collapse is session-local.
- `POPOUT_CLOSED` restore-to-previous-host: **closed in Phase 4** - `window-manager` keeps a runtime origin per popout, restores with one `{host}` patch plus `tabs.open`, and treats an explicit close-intent as removal on the message. The child-side emit is P1 `host/host-boot.ts` and remains unwired.
- `design/mantine-provider.tsx` mounted the empty `<Spotlight>` placeholder: **closed in Phase 4** - `AppProviders` mounts `SpotlightShell` with `shortcut={null}`, and `KeyScope` stays the only hotkey owner.

### Phase 4 - States, edges, verification, docs

**Status:** COMPLETE (2026-12-12). Landed: `design/ui-config.ts` (`copyThemeItem`/`deleteThemeItem`: 12-item cap checked first, active/last undeletable, deep-clone copy), `design/theme-commit.ts` (`themeEnvelopeBytes`, `trimCssToBytes`, `saveThemeEnvelope`: 20 KiB pre-trim, one halved-CSS retry only on `stale && !pending`, two-write ceiling), `design/mantine-provider.tsx` (`SpotlightShell` replaces the placeholder, `shortcut={null}`), `shell/overlay-stack.ts` (kind rank `window` 0 < `dialog`/`lightbox` 1 < `spotlight` 2, latest-push tie-break, capture-phase bind), `shell/dialogs.tsx` + `shell/spotlight.tsx` (one pushed entry each; `onEsc` closes that layer only), `windows/window-manager.ts` (runtime `popoutOrigin`/`closing`, `POPOUT_CLOSED` restore with one `{host}` patch + `tabs.open`, `dispose()`), `windows/window-host.tsx` (`sync` dep + dispose on unmount), `shell/split-guard.ts` (`latchShellClass`, `finalizeDrag`), `shell/split-workspace.tsx` + `shell/app-shell.tsx` (`onResize` carries the class, so no write can name the old one). Verification: `build:react` exit 0 (entry 124.00 kB gzip); full `test:react` 35 files / 443 tests pass; `tsc --noEmit` clean; `git status` shows no `webui/app/**` and no Phase 4 server file. `docs/subsystems/ui.md` at 80 lines. **Amended by P4A Phase 2 (A-17):** `saveThemeEnvelope` is removed; the Appearance channel is the caller and writes through `putThemeEnvelope` (revision-conditional, same 20 KiB pre-trim and one halve).

**Edge coverage (implemented and tested).**

| Edge | Seam | Evidence |
|---|---|---|
| P1 layout conflict from a second window | `shell/layout-state.ts` + P1 row store | `shell/layout-conflict.test.ts` over real `createRowStore`/`UIStateClient`: first PUT patches only `wide`, the 409 retry carries merged `xl` + `wide`, a second 409 ends `stale`/`pending:true` keeping the local class |
| `413` / `customCss` trim path | `design/theme-commit.ts` | pre-trim to the 20 KiB policy cap before the write; retry once with halved CSS only on `stale && !pending`; two writes maximum |
| Missing theme row, dangling `activeId` | `resolveThemeEnvelope` | shipped defaults for a missing row, first item plus `missing-active-item` for a dangling id; zero writes, no throw |
| 13th theme copy refused | `copyThemeItem` | cap checked before any clone; input envelope untouched; `11 -> 12` accepted |
| Corrupt mirror | row store + mirror | `theme-matrix.test.ts`: garbage at the theme mirror key boots shipped defaults, zero writes |
| Class change during a drag | `latchShellClass`/`finalizeDrag` | guards and writes use the start class; one live-class patch on resize end; other-class values never written |
| Tab closed while dirty | `tabs/registry.ts` + `dirty-guard.ts` (unchanged) | dirty close blocked with zero writes; the dialog guard answers Escape without reaching the layer below (the save-predicate installer stays P4A) |
| Window opened while overlay | overlay rank + `window-host.test.tsx` | a later window is not `top()` behind a dialog; Esc closes the dialog and the window stays |
| Popout closed while a record exists | `window-manager.ts` | one `{host}` patch restores `window` and `tabs.open` re-hosts; an explicit close-intent removes the record on the message |
| Spotlight opened inside a modal | rank + pushed entries | spotlight ranks above dialog; only the top layer closes |
| Context menu on a scrolled windowed row | `shell/menu.test.tsx` | per-row `Menu` after `scrollTop` resolves the live target, re-targets while open on a recycled slot, and anchors Shift+F10 at the post-scroll rect |

**Manual matrix (not run: no browser in this phase).** z-index probe with window + menu + modal + toast + lightbox + spotlight at once; splitter at every class; 200% zoom; reduced motion; contrast scheme; safe mode; U-2 window edge drag at 960/1280/1920; real pointer-capture drag geometry and `@tanstack/react-virtual` recycling (P3A).

**Resolved in Phase 4.**

- U-5 -> **resolved without operator data**: the build is pre-1.0 and undeployed (root `AGENTS.md`, versioning), so no installed operator can depend on the shipped 520 px right rail; the migration clamp `520 -> 480` is deterministic and lossless at or below 480.
- U-2 -> **still open as a manual probe**: `clampGeometry`/`cascadeGeometry`/`boundsChanged` keep `MIN_VISIBLE` 64 inside the group rect in tests, but a real edge drag at 960/1280/1920 needs a browser; it stays in the manual matrix above.
- `@mantine/spotlight` 9.9.1 exports `spotlight`/`createSpotlight`/`createSpotlightStore`/`useSpotlight` but not the internal `spotlightStore`; open/close tracking rides the public `<Spotlight onSpotlightOpen/onSpotlightClose>` callbacks instead of a deep import.
- Mantine `Modal` answers Escape at window capture before any shell listener, so a dialog's stack entry is removed one microtask after `onClose`; the single overlay-stack listener still keeps that Escape from closing the layer beneath.
- The class latch closes the "write lands on the new class" failure without a second splitter: `SplitWorkspace` reports `(class, side, patch)` and `AppShell` forwards the class to the writer unchanged.

**Recorded gaps (next phases).**

- Child-side popout emit: `host/host-boot.ts` never calls `publishPopoutClosed`/`publishPopoutCloseRequest`, and the product `createPopoutRegistry` has no `onCloseRequest`; the master half is wired and tested against the message contract (P1).
- `AppShell`, `WindowLayer`, `KeyScope`, the tab registry, and the rails are still unmounted in `main.ts`; `AppProviders` mounts theme, modals, notifications, and the spotlight only (P5 mount). (Stale: `ShellLayout` now mounts `AppShell`, which mounts `KeyScope` and the rails; only `WindowLayer` is absent -- R1 of [ui-integration-remediation.md](ui-integration-remediation.md).)
- `registerDirtyPredicate`/`registerSaveHandler`/`setLeaveGuard` still have no product caller, so a dirty tab refuses close until P4A installs them.
- `copyThemeItem`/`deleteThemeItem`/`saveThemeEnvelope` have no UI caller until the P4A Appearance surface lands. **Superseded in part (P4A Phase 2, A-17):** the Appearance channel consumes `copyThemeItem`/`deleteThemeItem` and writes through `putThemeEnvelope` (revision-conditional); `saveThemeEnvelope` was removed as a second, unconsumed writer.

- Scope: the twelve edges listed in the evidence table above; the browser-only remainder is the manual matrix (795).
- Commands executed this phase: `build:react`, scoped `test:react`, full `test:react`, `tsc --noEmit`, `git status` audit. `build` (Lit), `serve:assemble`, and `e2e` were not run: Lit is untouched and no browser is available in this phase.

```powershell
cd webui
cmd /c npm run build            # Lit build unchanged; serve:assemble copies default/
cmd /c npm run build:react      # app-react -> webui/react/ (runs tsc --noEmit first)
cmd /c npm run serve:assemble   # webui/.serve/{default,react} = the harness webServer root
cmd /c npm run test:react -- src/design src/shell src/windows src/panels
cmd /c npm run e2e -- --grep "@smoke"      # Phase 0 harness, React build at /react/
```

- Docs (same change): `docs/subsystems/ui.md` carries the React owner row (`design`, `shell`, `windows`, `panels`, `state/rows.ts`), the `data-ui-*` hook contract, the P2-owned Playwright harness, and the Phase 4 invariants (theme writer/trim, overlay rank, popout restore, drag latch, spotlight mount) at 80 lines; `docs/ARCHITECTURE.md` already carries the React theme-pipeline line from Phase 1; `docs/subsystems/ui-styling.md` layer + custom-CSS policy update stays deferred to P6 (P1 recorded the storage move and the shadow-DOM retirement). Lit docs unchanged.
- No server build or test commands run in this phase: the gate evidence in 2.2 was signed before Phase 1, and a new server change is a P1 defect.

## 16. State coverage

| Surface | States |
|---|---|
| Theme | defaults / missing row / missing active item / 12 items / 13th copy refused / delete last or active item / mirror hit / mirror miss / conflict / too large / safe mode on / contrast / light / dark / migration from `user.config.ui` |
| Client cache | mirror only (offline boot) / server only (fresh browser) / both agree / both disagree / pending write / rehydrate before read / read failure |
| Layout | first run / class default / per-class override / collapsed / restore last expanded / reset / class change while dragging / second window writes / offline pending |
| Rail | expanded / icon / empty / one tab / many tabs / overflow / pinned dirty / panel loading / panel error / panel empty |
| Tab | unvisited / visited hidden / active / moved rail / moved window / moved page / popout / dirty close blocked / close last tab |
| Overflow | 320 / 480 / 640 / 960 / 1280 / 1600 / required pin / nothing required / all disabled / danger item / menu vs popover overflow |
| Window | closed / open / focused / unfocused / collapsed / cascaded / max reached / clamped / restored / docked / expanded / popped out / popout closed / Esc with inner layer |
| Menu | pointer / keyboard / submenu / disabled / danger / virtualized row / menu inside a window |
| Overlay stack | empty / window only / window + dialog / window + menu (Esc closes menu, window stays) / lightbox over dialog |
| Live border | pending / streaming / failed / final / reduced motion / animation disabled |
| State kit | empty / loading / error / content / height parity |
| Dialogs | confirm / destructive / typed confirm / prompt invalid / discard guard save-discard-stay |
| Spotlight | open / empty query / no results / action executed / suppressed in editable |
| Job dock | none / 1 / 3 / 50 / collapsed pill / keyboard toggle / focus after completion |

## 17. Risks

| Risk | Mitigation |
|---|---|
| Mixed Splitter units (`px` rails + `%` center with a `px` min) behave differently than assumed | Phase 1/2 spike first; fallback: all-px sizes recomputed on `ResizeObserver`; decision recorded here before Phase 3 |
| `Splitter` collapse is not 56px | Never use `collapse`; 56 is a controlled size (C-03) |
| `zustand` optional peer `use-sync-external-store` missing at runtime | Verify the resolved entry at install; add `use-sync-external-store@^1.6` explicitly if imported. If unwanted, F-18 fallback store |
| Window layer paints under menus/modals | Only `window`/`windowMax`/`contextMenu` are exported; relative order asserted in `z-index.test.ts` (C-04) |
| `Tabs.keepMounted` default mounts every panel | Parent `false` + per-panel `visited` (C-05); test asserts mount count |
| Portals + document-level custom CSS reach every overlay | Safe mode, sanitizer, documented loss of isolation |
| A narrow toolbar loses a required action | `required` items live outside `OverflowList` and never enter the menu (F-09); Send/Stop is required |
| Per-scheme palettes diverge from spec 8.1 wording | Amendment A-1 recorded below (accepted direction); if rejected, fall back to one palette |
| Window geometry writes 409 while a host change writes `windows/registry` | Geometry per `windows/<surfaceKey>`; the registry row holds only open set/host |
| Focus changes rewrite the `windows` row | z-order is runtime only; the registry row is written on open/close/host change |
| Layout autosave fights the Lit UI on the same profile | the Lit-owned `user.config.layout` values remain until the v23 cutover migration; React writes only `ui_state` rows ([ui-state-store.md](ui-state-store.md) 15) |
| Theme flash before the mirror read | Provider mounts after `bootstrapHost`; `defaultColorScheme` seeded from the rehydrated `theme/active` row |
| `persist` rehydration racing the boot read | `persist` is created with `skipHydration` and rehydrated synchronously before paint; the boot read merges per row by revision afterwards, and a failed read leaves the mirror in place. Test both orders |
| Double resize affordance from `AppShell` | AppShell header only; no navbar/aside config, no `resizeHandle` (F-06) |
| Playwright workers interfere through a shared fixture or server | `webServer` starts the real server against a per-worker data directory; global fixtures are templates copied per worker (Phase 0, I-34) |
| A P2 chunk exceeds the adopted bundle budget | 5.3 caps recorded here; a P2 change that crosses one is a P2 defect, and P6 installs the failing gate |

## 18. Amendments requested and resolved decisions

| ID | Item | State |
|---|---|---|
| A-1 | Spec 8.1 lists a single `UiConfig.colors`. Implementation needs one palette per concrete scheme so switching light/dark/contrast does not discard edits. | **Accepted by review**; `auto` dropped. Amend 8.1: `palettes: { light, dark, contrast }`, `colors` is the active palette, scheme enum is `light|dark|contrast`. |
| A-2 | Spec 0.5 ties the preset to the "spacing/font scale". | **Accepted by review**: presets change component size + spacing only; add two independent font settings, `fontBody` (UI) and `fontChat` (chat prose). Amend the 0.5 and 8.1 rows. |
| A-3 | Spec 2.5 claims `mantine-contextmenu` handles Shift+F10. | Record C-01: the default path is native `Menu.ContextMenu`; `mantine-contextmenu` is the shared-imperative exception. |
| A-4 | Spec 1.2 rail bounds (220-420 / 260-480) differ from the shipped Lit bounds (200-460 / 220-520). | Accept the spec; migration clamps. Confirm no operator relies on 520. |
| Q-1 | Composer minimum height as a layout constant vs fully content-driven? | P3B owns it; P2 exposes `--ui-dock-offset` and sets no composer height. |

P1 edits (R-1 to R-5) are resolved in section 2.1: R-1/R-2 upstream in [ui-state-store.md](ui-state-store.md), R-3/R-4/R-5 as catalog and cap corrections there. They are not design-spec amendments.

- The `theme/active` named-theme envelope is P4A A-11 ([ui-editor-shell.md](ui-editor-shell.md) 12), applied in 6.1 and recorded as integration-lock A-18 upstream; P2 does not restate it.
- The bundle budget in 5.3 is P6 P-5 and closes P6's A-2. It is a different item from the design-spec A-2 in the table above.

## 19. Residual unknowns (accepted, with a probe in the phase)

| # | Unknown | Probe / fallback | Phase |
|---|---|---|---|
| U-1 | `Splitter` mixed units (`px` rails + `%` center with a `px` min) may not redistribute as assumed | **Resolved in Phase 2: all-px sizes**, centre recomputed from the container width; mixed units are unused | 2 |
| U-2 | `Window withinPortal={false}` + `keepInBounds` must clamp to the window layer, not the document | Geometry-side clamp is tested (`clampGeometry`/`boundsChanged`, `MIN_VISIBLE` 64); a real edge drag at 960/1280/1920 remains a manual probe in Phase 4's matrix - not run, no browser | 3-4 |
| U-3 | A Mantine `Menu` inside a window may let Esc reach the window | `overlay-stack` test: open menu, press Esc, assert window stays open | 3 |
| U-4 | `zustand/persist` with `createJSONStorage(localStorage)` hydrates synchronously | Assert first paint uses the persisted theme (no default flash) in the kitchen sink | 2 |
| U-5 | Whether any operator relies on the shipped 520px right rail | **Resolved in Phase 4: no installed base** - pre-1.0 undeployed build (root `AGENTS.md`), so the migration clamp `520 -> 480` is deterministic and lossless at or below 480 | 4 |
| U-6 | P3A must feed `LiveTailBorder` its stage counts | Contract fixed by [ui-chat-stream.md](ui-chat-stream.md) 5 as `{steps, done}`; P3A owns the pipeline, P2 renders the ratio | resolved |
| U-7 | The dev-only kitchen-sink route is outside P1's URL grammar | P1 acknowledges the DEV-only constant, or P6 deletes it before cutover | 1 |
| U-8 | A migrated profile with custom Lit colors lands on the `dark` palette unless it matches a preset exactly | Documented in the migration note; user can copy colors per scheme | 1 |
| U-9 | `--ui-font-chat` only takes effect where P3A applies it to turn prose | P3A reads the token; P2 defines it and the kitchen sink proves it | P3A |

## 20. Next session

**P3A (chat stream)** reads [ui-chat-stream.md](ui-chat-stream.md) brief plus this page's sections 6 (tokens), 7 (shell regions), 8 (tabs), 12 (live border), 13.1 (state kit). **P4A (editor shell)** reads sections 7, 8 (dirty guard delegation), 13.2 (dialog family), 13.3 (spotlight). Neither re-plan the theme, shell, tab, window, or z-index contracts.
