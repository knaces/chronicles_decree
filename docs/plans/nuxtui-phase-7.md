# Nuxt UI Phase 7 - Multi-window, keyboard, responsive, polish, full audit

Executable spec for Phase 7 of [nuxtui-rebuild.md](nuxtui-rebuild.md). Entry: all surfaces exist; this phase makes them peers and polishes.

Status: [x] complete - all sub-scopes landed and audit gate passed (verify 165 files / 1627 tests + 1478 mock checks; build green; browser smoke 5 passed incl. restore-windows step; deviations/notes below).

## 1. Popout peers + window restore
- `/popout/:surface?context...` WindowContainer resolves the registry entry + context query (`turn`/`tab`/`chat`/`kind`/`id`); renders the same surface body; page routes open directly in new browser windows.
- Placeholder tile actions Focus (opens/focuses the surface in the main window via query targeting) and Dock (returns the surface to its prior host); closing a window/popout restores the prior panel/page host + state; restore dialog is user-initiated from `ui.windows` records.
- Windows pin context and never retarget.
- Gaps: window record serialization/reuse (port windows tests); deterministic route-query round-trip (port surfaces tests).

## 2. Keyboard registry
- One hotkey registry feeds both the help dialog and the implementations; no hijack while typing; IME composition guard.
- Chat: Alt+Up/Down prev/next turn, Alt+End latest, Alt+Left/Right variants; composer Enter send / Shift+Enter newline / Ctrl+Enter force / `/` menu; editor Ctrl/Cmd+S, Esc guarded; global: command palette, panel toggles, help `?`, Esc closes topmost overlay.

## 3. Responsive sweeps
- Container queries where pane width matters; `<md`: chat panels become overlay drawers from Main Bar toggles; Library/Connections list -> detail as slideover/page preserving state; dialogs full-height; toolbars overflow into menus; touch targets >=44px.

## 4. State, a11y, visual polish
- Empty/loading/error/skeleton parity per surface (skeletons match geometry; stale-while-revalidate).
- Light/dark contrast (>=4.5:1 text, >=3:1 controls/focus); 320px/200% reflow; reduced motion; focus traps + return; deduped live-region announcements (start/commit/stop/fail/saved - never per token); virtualized rows announce setsize/posinset.
- Long-chat performance: virtualized timeline (@tanstack/vue-virtual), streaming zero-shift, history paging stability.

## 5. Full audit (gate for Phase 8)
- Surface-by-surface composition/ownership audit against surface-composition + parity checklist vs functional-spec; fix every duplicate/overlap/nested-scroll/raw-palette/hand-rolled finding; update docs; user visual sign-off.

## Verification
`npm run verify`; `npm run build` served at `/nuxtui/`; minimal browser smoke covering the full happy path including multi-window (open chat -> panels -> popout -> dock -> restore); audit checklist results recorded in the plan.

## Non-goals
Cutover (Phase 8); new capability surfaces.

## Pre-flight deviations & decisions (Phase 7)

Phase 6 residuals triaged: palette Esc close is re-covered by the Phase 7 browser smoke; duplicate dialog title/header is fixed in 7.4 polish; Debug stored-request capture/replay/state dump stays absent (no server routes, functional-spec server-gated); Regex JSON import/export is not in functional-spec (oracle-only, dropped from Phase 7). Phase 7.2 wires the global shortcuts deferred from Phase 6. No guided tour exists or is added; shortcut help remains registry-derived (parity decision).

### 7.1 Popout peers + window restore (decisions)
- Query context canonical keys: `chat`, `tab`, `turn`, `entity_kind`, `entity_id` plus flat extra keys (information-architecture route table; functional-spec `kind`/`id` map to `entity_kind`/`entity_id`; no aliases). Extract `surfaceContextFromQuery` next to `contextQuery` in `surfaces/urls.ts`; PopoutView consumes it; add encode -> decode round-trip tests (extra keys, non-finite turn ignored, array query values take first non-empty string). Context stays pinned from the initial route.
- `ui.windows` record shape stays `{surface, instanceKey, host:'window', context, open, openedAt}`; no new schema field. Panel restore uses persisted `ui.layout` (slot/body state intact) and the window tombstone; overlay/page-hosted windows (`library.editor`, `connection.editor`) Dock to their owning route when entity context exists (`/library/<kind>/<id>`, `/connections/...`), else `/chat/:id` when chat context exists, else `/`. `restoreWindows`/RestoreWindowsDialog stay explicit user actions behind `openWindowCount()`.
- Focus/Dock: Focus focuses the tracked OS popup; if untracked/gone, docks the surface back into the main-window panel slot (record closed; layout/tab preserved) - existing focus-or-dock semantics stay. Dock closes the popup, tombstones the record, and returns the main window to the target route above. Panel placeholder shows for the side's active surface; switching tabs lets the popped window remain a peer and the placeholder returns when reselected. Close via popout Close, window X (`pagehide` non-persisted), or unmount tombstones once (shared guard).
- Popout body host: existing `PopoutView` + AppContainer window variant (single header); `library.editor`/`connection.editor` keep `WINDOW_CHROME_KEY` chrome (EditorShell owns header); `openPageWindow` remains the tracked page-window opener (page routes also load directly in browser windows via router). No new UI openers for window-only host surfaces unless a surface already exposes Pop Out.
- Tests: URL/context round-trip + JSON; windows record/reuse/focus/dock/restore filter; PopoutView tab/turn/extra parsing and editor chrome; RestoreWindowsDialog; panel popped-placeholder edge.

### 7.2 Keyboard registry (decisions)
- Keep `SHORTCUTS` ids/order (one registry feeds help + implementations); update labels to UI vocabulary (`Toggle left panel`, `Toggle right panel`, `Close topmost overlay`). No new help entries for local keys (turn edit Ctrl+Enter/Esc, media zoom/arrows, resize separator arrows, inline Enter submits) - they keep local handlers with IME guards.
- Global handlers in the App shell over its single `useHotkeys`: `global.spotlight`/`global.help` existing; `global.settings` pushes `/settings` (dirty-leave guard authoritative); `global.toggleLeftRail`/`toggleRightRail` active on chat route only -> `chatWorkspace.togglePanel(activeChatId, side)`; `global.toggleJobs` toggles the `chat.activity` flat overlay (`openActivity(activeChatId || undefined)`; if the flat overlay already shows `chat.activity`, `closeOverlay()`).
- `global.escape`: topmost overlay Esc stays owned by Nuxt UI `UModal`/`USlideover` dismiss plus the palette's explicit input-target handler; do NOT add a duplicate window Escape handler (would race vendor dismiss, editable composition, and busy overlay guards). Registry entry remains for help; tests assert Esc closes palette/overlay.
- Chat scope (`ChatWorkspace`): replace the local window keydown with registry scope `'chat'` dispatch via `useHotkeys` calling timeline exposed methods (`stepTurn`, `jumpToLatest`, `stepVariant`); keep editable-target, IME, and open-modal-dialog guards; exact modifiers from `matchesKeyCombo` (Alt+Shift no longer accepted; key aliases normalized).
- Composer: keep the textarea-local handler but source keys from registry helpers (`getShortcut`, `matchesKeyCombo`, `detectPlatform`); guards `defaultPrevented`, `isComposing || composing`; Enter send, Shift+Enter native newline, Mod+Enter force (platform-aware Mod), Escape slash/local error; `/` menu stays draft-caret computed (no keydown hijack).
- Editors (`EntityEditorShell`, `EntryEditor`): source `editor.save`/`editor.escape` keys from registry (platform Mod, IME/defaultPrevented guards), preserving nested `[data-entry-editor]` precedence, dirty/saving guards, and frozen editor behavior.
- One guard owner: extend `isEditableTarget` in `app/hotkeys.ts` to traverse `closest` (input/textarea/select/contenteditable incl. `plaintext-only`) and add a reusable IME composition helper (`isComposing` or keyCode 229) used by local handlers (palette Esc, SearchStrip, SlashMenu, MediaLightbox, editors, inline Enter handlers). Remove duplicate local editable helpers.
- Tests: registry/help labels; global handler wiring (settings, panel toggles route gating, activity toggle, no fire in auth/minimal shell); chat/composer/editor registry parity (Mod platform, IME, editable, modal); existing palette/overlay Esc tests; guard helper matrices.

### 7.3 Responsive sweeps (decisions)
- Breakpoint contract stays `sm 640 / md 768 / lg 1024 / xl 1280`; use `useContainerWidth`/`NARROW_CONTAINER_BREAKPOINT` or CSS container queries (`@container`) where pane width matters; `<md` viewport behavior uses the md media query with existing `useMediaQuery` precedent. No new breakpoints.
- Chat `<md`: PanelRegion renders as overlay drawer/slideover from Main Bar toggles (backdrop + side sheet; dismiss by backdrop/Close/Esc; body stays live), local ephemeral drawer state (not persisted; closed on chat switch or resize to wide); desktop keeps inline panels/resize/collapse persistence. Main Bar compacts: overflow menu keeps chat actions reachable, panel toggles stay compact toggles, Close/name remain reachable, no horizontal overflow at 320px.
- Library/Connections/Lorebook narrow: keep list mounted and state/scroll preserved while detail opens as narrow pane/slideover page with Back; `SplitPaneLayout` stays wide-only; no unmount reset.
- Dialogs `<md`: modal dialogs full-height/full-width (no floating margins); draggable disabled (existing); slideover mode remains available. Dialog chrome/heading dedupe handled with 7.4 polish in the container/chat track.
- Toolbars: ContainerTabs scroll/overflow; Chats table drops low-priority columns or stacks/overflows horizontally; busy action rows wrap; touch targets `>=44px` (`min-h-11 min-w-11`) on interactive controls incl. xs turn action/greeting/media/composer/settings buttons.

### 7.4 State, a11y, visual polish (decisions)
- State parity: fix MediaPanel missing error + Retry; skeleton geometry matches content for ChatView (timeline/composer), ChatsView rows, SettingsTabLoading; stale-while-revalidate keeps loaded content visible with a subtle refresh indicator on reload (first load = skeleton); add missing `aria-busy`/`role=status` labels; busy buttons keep stable width and expose `aria-busy`.
- Dialog heading duplication: inspect vendor `UModal`/`USlideover` `#content` behavior; end with exactly one visible title/close control and one accessible dialog name (vendor hidden title vs DialogSurface header reconciled without double heading/tab-stop); update DialogContainer/DialogSurface/DraggableDialog + tests for heading/close counts and accessible name.
- Live regions: extend ChatWorkspace shared polite region with deduped start/commit/stop/fail (by job/row id, never per token); saved announcements from form/editor save success (deduped, not from dirty watchers alone); keep search count/media ready announcers; virtualized lists use setsize/posinset (ListPane/Regex existing; ChatTimeline in 7.6).
- Focus: vendor overlay owns trap/Esc/scroll lock; verify trigger focus returns on close for DialogContainer/overlay/palette with tests; visible focus rings remain.

### 7.5 Contrast, reflow, motion (decisions)
- Check semantic token pairs light/dark for text >=4.5:1 and controls/focus >=3:1; fix low-contrast bare `text-warning`/`text-success`/`text-error` uses on subtle backgrounds (default/toned text + status icon or tuned theme token, status never color-only); add pure contrast tests if a helper is introduced.
- 320px/200% reflow: eliminate fixed-width overflow (popover/list-pane/main bar/dialog/tabs); ListPane rows measure variable height at 200% (measureElement) or wrap without clipping; tables/toolbars remain reachable.
- Reduced motion: global reduce rule plus existing scroll/caret/lightbox handling; ensure collapse/transition/spinner paths respect it; no required animation.

### 7.6 Long-chat performance (decisions)
- Adopt `@tanstack/vue-virtual` inside `ChatTimeline` for long histories above a threshold (e.g. >60 committed turns; below threshold DOM path stays unchanged so existing contract tests keep meaning) with dynamic `measureElement` for variable TurnCard heights. Preserve the scroll contract: 48px pin, unpin upward mid-stream, send re-pin, jump pill/new count, prepend/load-older anchor preservation, resync snapshot replace, top sentinel older loading, scroll-to-turn including unmounted targets (index map + scrollToIndex; load older if needed), missing-target notice; live/current turn stays integrated (last virtual item) and measured.
- Turn wrappers expose `aria-setsize`/`aria-posinset` when virtualized (and plain list semantics otherwise); `role=log`, aria-busy tail remain.
- Streaming zero-shift: pending skeleton geometry matches first stage, composer footer controls stable widths, busy buttons min-width, caret absolute (existing); add structure/behavior tests for zero-shift-sensitive paths.
- Update blueprint/design docs if threshold policy differs from "used inside ChatTimeline"; no hand-rolled virtualizer.

### Ownership & file contracts (handoff anchors)
- Wave 1 (parallel, disjoint files):
  - P7-1 (7.1): `surfaces/urls.ts`, `views/PopoutView.vue`, `surfaces/windows.ts` (if needed), `components/shell/RestoreWindowsDialog.vue`, `composables/chatWorkspace.ts` (focus/dock), URL/PopoutView/windows/restore tests. No ChatWorkspace.vue/App.vue edits.
  - P7-2 (7.2): `app/hotkeys.ts`, `composables/hotkeys.ts`, `App.vue`, `components/chat/ChatWorkspace.vue` (keydown only), `components/chat/ChatComposer.vue` (keydown/composition only), `components/library/editors/EntityEditorShell.vue`, `components/panels/EntryEditor.vue`, local IME/editable guards in `CommandPaletteDialog.vue`/`SlashMenu.vue`/`SearchStrip.vue`/`MediaLightbox.vue`/`TurnMessage.vue`, new/updated hotkeys tests. No timeline changes.
  - P7-6 (7.6): `components/chat/ChatTimeline.vue`, `composables/scroll.ts`, `ChatTimeline.test.ts`, `scroll.test.ts` (+ minimal wrapper classes in TurnCard only if unavoidable). No ChatWorkspace/App changes.
- Wave 2a (after Wave 1; parallel, disjoint):
  - P7-3a (7.3 chat/container + dialog polish): `ChatWorkspace.vue`, `ChatMainBar.vue`, `PanelRegion.vue`, `ChatView.vue`, `DialogContainer.vue`, `DialogSurface.vue`, `DraggableDialog.vue`, chat turn/composer/media xs touch-target classes, container tests.
  - P7-3b (7.3 library/connections/settings/global responsive): `LibraryView.vue`, `ConnectionsView.vue`, `ConnectionsTab.vue`, `LorebookEditor.vue`, `AppTopBar.vue`, `ContainerTabs.vue`, `ChatsView.vue`, `StatusPopover.vue`, `ListPane.vue`, `SplitPaneLayout.vue`, settings shared/tab touch targets, tests.
- Wave 2b: P7-4/7.5 (state/a11y/contrast/reflow) over remaining view/panel/settings/theme files + tests (after 2a so live-region edits in ChatWorkspace/media panel touch targets from 3a land).
- Wave 3: full composition/ownership + functional-spec parity audit (explore, per section) -> findings recorded in this plan -> one fix pass -> `npm run verify`, `npm run build`, one `npm run smoke:browser` full happy path (chat -> panels -> popout -> dock -> restore + palette Esc), docs/PLAN/changelog, mark Phase 7 `[x]`.

## Implementation notes (Phase 7)

### 7.1 Popout peers + window restore
- `surfaces/urls.ts` adds `surfaceContextFromQuery`; PopoutView consumes shared decode/pinned context and Dock targets (`/library/<kind>/<id>` via library kind mapping, `/connections/connections`, `/chat/<id>`, `/`). Popout roots are `h-dvh`.
- `media.lightbox`/`media.inspector` window hosts render owner-chrome direct body (no nested AppContainer modal; `WINDOW_CHROME_KEY` supplies Dock via DialogContainer actions; close closes popout/window); editors keep own chrome.
- `RestoreWindowsDialog`/`restoreWindows` filter `canHostSurface(surface,'window')`; Focus remains focus tracked popup or dock fallback; tests added for URL round-trip, PopoutView/media chrome, windows/restore, chatWorkspace focus/dock.

### 7.2 Keyboard registry
- Labels aligned (`Toggle left/right panel`, `Close topmost overlay`); `isComposingKeyboardEvent`, `shortcutKeys`, `isEditableTarget` (closest/plaintext-only), `useHotkeys` per-entry `active`. `modalDialogOpen` shared guard suppresses global shortcuts while any open `[role=dialog]` overlay (including vendor dialogs without aria-modal).
- App global handlers: palette/help existing, settings push, left/right panel toggles via `useChatPanelToggle` (narrow drawer vs wide persisted), `chat.activity` overlay toggle; `global.escape` intentionally not window-wired (vendor overlay stack + palette explicit handler). AppTopBar brand button is the sole Global Menu trigger.
- Chat scope registry dispatch; composer/editor use registry combos + platform Mod + IME/defaultPrevented; palette/slash/search/lightbox/edit local handlers use shared IME/editable guards; local non-registry keys stay local with guards.

### 7.3 Responsive sweeps
- Chat `<md`: `USlideover` panel drawers from compact Main Bar toggles (`useChatPanelDrawer`), persisted layout untouched, closed on chat switch/resize-wide; `PanelRegion` `drawer` prop and popped placeholder Close control; dialogs `max-md` full-viewport through `dialog-responsive.ts`. Library/Connections/Lorebook narrow keep list mounted/inert under detail (state/scroll preserved); AppTopBar compact, ContainerTabs scroll, ChatsView low-priority columns dropped, StatusPopover viewport-capped; touch targets 44px across actionable controls.
- `SurfaceHost` adds `flow` (`contentFlow` computed): panel bodies are the single scroll owner and flow surfaces (`PartyPanel`, `LorePanel`, `ActivityPanel`, `MediaPanel`, `ContextPanel`) no longer clip against fixed overflow wrappers; sticky footers reachable.

### 7.4 State, a11y, polish
- Dialog heading dedupe via `ContainerHeader` `titleAs` + `data-container-title`; vendor hidden DialogTitle owns accessible name, one visible title/close; responsive full-height; tests/selectors updated.
- Timeline short lists bottom-aligned (flex-col + `mt-auto`, both plain/virtual); `role=log` keeps `aria-live="off"` (shared ChatWorkspace region owns deduped start/commit/stop/fail); older image prepends classified via `classifyAddedImages`/tail-image seq (preserve anchor, no new-below/pill/auto-follow; only new tail images count).
- Send failures inline through `sendFailureErrors` + `TurnErrorNotice` (message, copyable request id, restored-draft/repair hints, Retry/Discard); `use-save-announcement` + EditorShell Saved status; MediaPanel error/Retry + media-ready `data-media-announcements`; ChatView/ChatsView/SettingsTabLoading skeleton parity.
- Dead `showRaw` pref/control removed from uistate-core/SettingsDebugTab (`payloadPreview` remains). TerminalToasts visibility uses drawer state + popout owner routes. `/step-up` AuthView mirrors StepUpDialog passwordless (empty allowed when `stepUpPasswordRequired` false + hint); Admin section tabs use vendor UTabs; scroll simple-mode share controls really disabled via forwarded `disabled`.

### 7.5 Contrast, reflow, motion
- `theme.css` contrast-tuned token ladder + border-accented; `src/design/__tests__/contrast.test.ts` checks OKLCH ratios over theme/palette; semantic alert text ratios >=5.6 light/subtle and >=5.2 dark; control border >=3.6 dark / >=4.4 light. `opacity-80` metadata -> `text-muted`; warning text uses tokens + wording/icons; reduced-motion global rule zeroes delays.
- ListPane virtual rows use dynamic `measureElement` (estimate fallback); plain rows align `minHeight` geometry; shrinkable widths across controls/panels/tables. Vendor solid/soft hover opacity and switch track contrast noted as vendor-owned residuals.

### 7.6 Long-chat performance
- `VIRTUALIZE_THRESHOLD=60` + `shouldVirtualizeTurns`, `findTurnIndexByTarget`; ChatTimeline uses `useVirtualizer` above threshold on the existing scroller with dynamic `measureElement`, list/listitem + `aria-setsize/posinset`, measured wrappers; preserves pin/unpin/send re-pin/pill/prepend anchor/top sentinel/resync/target scroll/missing-target; below threshold DOM path unchanged. `blueprint.md` single-owner statement now true for ChatTimeline; design-system docs updated (virtualization + hotkey registry wording).

### 7.7 Audit gate (composition/ownership + functional-spec parity)

Audit split shell/chat and non-chat halves against `surface-composition.md` + `functional-spec.md`; all must-fix findings fixed in the consolidated pass:
- Shell/chat: M1 panel body scroll/clipping (SurfaceHost flow), M2 timeline bottom align, M3/G1 popout/media chrome + height, M4 drawer popped Close, M5 inline send failures, M6 global shortcuts over modals, M7 toast visibility narrow/popout, M8 older-image paging, M9 live-region policy + saved/media-ready announcements, M10 brand menu trigger.
- Non-chat: G1 popout height (with M3), G2 44px touch sweep + ListPane row height, G3 dead `showRaw` removed, G4 vendor Admin tabs, G5 passwordless `/step-up`, G6 lorebook book metadata editor/delete (LorebookBookDialog via drafts/CAS/guard/confirm), G7 simple-mode budget shares disabled, N15 invalid-host restore filter.
- Clean spot-checks: no duplicate page header/toolbar/search/import-export/save footers; no nested scroll in turns/media/reasoning; narrow list state preservation via mounted inert list; dialog heading/title/close dedupe tested; semantics tokens only / no direct Reka imports / `components/ui` allowlist empty; server-gated exclusions respected (no invented routes, no Regex JSON import/export, no debug capture/replay/state dump).

Residual notes (accepted non-gating):
- happy-dom has no layout engine, so panel scroll, timeline bottom-align, virtual scrollMargin/measureElement and 320/200% wrap are structural-contract tested; real layout is covered by the browser smoke happy path (not pixel/zoom baselines).
- Vendor-owned button hover/active opacity states and switch track contrast remain vendor theme; no palette recolor beyond token ladder.
- `ProfileFormShell` stale-while-revalidate deferred (loading prop has no refresh signal for loaded values); direct `FormFooter`/`ContainerFooter` consumers without a save-success signal do not announce Saved (EditorShell + Admin System/Compression own feedback announce; no dirty-watcher spam).
- Older-row action bars remain visible on all turns (hover/focus reveal deferred); `EntryEditor` footer uses `ContainerFooter` with pre-existing non-dirty-only Cancel/guard notes; `chat.settings` overlay remains modal (slideover mode exists); breakpoint switch/move-tab remounts panel surface local drafts (persisted layout survives); Activity popout cancellation semantics follow visible-surface rules; `/step-up` throttle-specific wording optional.
- `showRaw` removal changes `ui.prefs.debug` schema (historical Phase 6 notes mention it; present docs generic Debug wording unchanged; unknown persisted keys ignored by merge).
- Browser smoke gate: full verify 165 files / 1627 tests, boundary 264 files 0, vendor 149 files 0, design 435 files 0, mock-smoke 1478; `npm run build` (`UI_BASE=/nuxtui/`) green; browser smoke passed 5/5 (43.4s) including the new restore-windows step and palette Esc close (first attempt failed from leaked UI_BASE env in the smoke dev server; diagnosed via vite config, corrected clean run).
