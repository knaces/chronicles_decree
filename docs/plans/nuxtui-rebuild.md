# Nuxt UI sister UI rebuild (`ui/nuxtui`)

**Status:** planning draft (design seed written; awaiting user review before Phase 1 scaffolding). **Topic:** new sister UI on Nuxt UI v4; `ui/default` remains at `/` until explicit cutover. **Design seed:** [ui/nuxtui/docs/](../../ui/nuxtui/docs/AGENTS.md) ([functional-spec](../../ui/nuxtui/docs/functional-spec.md), [information-architecture](../../ui/nuxtui/docs/information-architecture.md), [surface-composition](../../ui/nuxtui/docs/surface-composition.md), [design-system](../../ui/nuxtui/docs/design-system.md), [blueprint](../../ui/nuxtui/docs/blueprint.md)).

## Decision & goals

- New independent project `ui/nuxtui/`, theme id `nuxtui`, served at `/nuxtui/` (router/assets base `import.meta.env.BASE_URL`) while `ui/default` stays at `/`. No in-place patchwork: fresh presentation/IA/design built from server contracts; `ui/default` untouched as fallback.
- **Carry over the communication layer in behavior** (user decision): SharedWorker real asset, Dexie tables, Pinia stores/facade, outbox, SSE stream parsing/reducer, UI-state client, step-up gate, contract generation and mock tooling ported into `ui/nuxtui/` as its own copy (never imported cross-project). Behavior parity verified by ported tests.
- **Nuxt UI v4 + Tailwind CSS v4** plain Vite Vue SPA (`@nuxt/ui/vite`, `@nuxt/ui/vue-plugin`, `UApp`), explicit vendor imports (no component/auto-import codegen unless scaffold proves otherwise), lucide icons. Presentation only: **no** `ai`/`@ai-sdk/vue` state/transport.
- **Concept art = container skeleton language, not pixel spec:** reusable `AppContainer` (title bar + optional tabs + single-scroll/split body + footer actions with dirty Save highlight) rendered as `PageContainer`, `PanelContainer`, `DialogContainer` (optional draggable), `WindowContainer`; reusable `ListPane`/`SplitPaneLayout`/`EditorShell`/`FormFooter`.
- **Chat session is the heart; flexible, non-overloading:** collapsible App Sidebar for navigation + active-chat Starred quick entry (replaces old A2T scratchpad button); chat workspace = Main Bar (chat menu, panel toggles, Close chat, chat name/universe/scenario) + Context Bar (branch/context usage/status) + one-scroll timeline + current/live `TurnCard` + `ChatComposer` + optional left/right panels (collapsed by default, resizable, click-collapse, state persisted) hosting lazy panel surfaces (Party, Lore, Activity, Media, Context). Panels can hand off to real browser windows (`/popout/:surface`) while chat stays main page; placeholder tile remains in the panel slot. No duplicate chrome/data/controls in a view (ownership matrix in surface-composition).
- **Nuxt UI chat components adopted as presentation shells where useful:** `UChatReasoning` (always precollapsed: `auto-open=false`, `default-open=false`; live-only; no nested scroll), `UChatMessages` (evaluate against scroll contract; do not weaken contract), `UChatMessage` inside `TurnCard`, `UChatPrompt`/`UChatPromptSubmit` as composer shell with our send/stop/Stop&Send/draft/quick-action/slash state, no vendor queue. `UModal` + VueUse `useDraggable` for draggable `DialogContainer` only (overlay stack via `useOverlay`; no in-page floating window manager/resize/z-order; popouts are real windows).
- **Reasoning display:** frozen server contract from [reasoning-display.md](reasoning-display.md) proceeds independently (provider `OnReasoning`, job `reasoning` event/snapshot, memory-only invariants); its UI lane is deferred into this rebuild's chat slice and will use `UChatReasoning` always precollapsed (no auto-open) per design-system.
- **Quality gate:** every slice passes design/ownership audit (no duplicate elements, no nested scroll in turns, no raw palette/hand-rolled primitives) + automated checks + minimal smoke before `[x]`. Phase specs extracted as `docs/plans/nuxtui-<phase>.md` immediately before each phase starts; docs updated when reality diverges.

## Review decisions (confirm or redline before Phase 1)

1. Sidebar navigation (Chats, Library, Connections, Settings; footer Activity/health/account; active-chat Starred quick entry) with no global top menu bar; chat Main Bar owns chat-only menu/toggles/Close/name.
2. Chat panels start collapsed per fresh workspace, persist open tab/width per chat/window; left default tabs Party/Lore, right Activity/Media/Context.
3. `New chat` single primary in sidebar header opening dialog (Chats home header has no duplicate button).
4. `Starred` quick access lives in sidebar -> focuses Lore/Starred section (no composer scratchpad/Starred button); draft token count `~N` stays subtle near submit; context usage lives in Context Bar.
5. Draggable dialogs allowed for `DialogContainer` only (editors/guided/inspector/confirm); panel surfaces "floating" = real browser popout windows; no persistent in-page floating z-order manager unless changed here.
6. Palette defaults: warm neutral paper/ink + restrained violet/indigo accent (tuned in Phase 1 visual proof); system UI fonts only (offline).
7. `UChatMessages`/`UChatPrompt` adoption limited to presentation shells; our scroll owner/send state machine stay authoritative.

## Phase breakdown

### Phase 0 [~] Design freeze (this package)
- Design seed docs in `ui/nuxtui/docs/` + this plan; PLAN/backlog/changelog/reasoning-display reconciliation. User review/redline of decisions above. No code/deps installed.

### Phase 1 [ ] Foundation + internal UI skeletons
- Scaffold `ui/nuxtui/` (`package.json` exact pins, lockfile, vite/vitest/tsconfig, `index.html`, `index.html` isolate, `src/main.ts` with `UApp` + `@nuxt/ui/vue-plugin`, `AGENTS.md` <=25 lines, project `scripts/`).
- Design layer: `theme.css`/tokens (light/dark, semantic aliases, radii/type/spacing), verify Nuxt UI theme colors + color mode stored via `ui.prefs`; explicit component import pattern verified.
- Skeleton components (presentational, slots + variants, no feature logic): `AppContainer` + header/tabs/body/footer, `AppSidebar`, `PanelRegion`, `DialogContainer`/`DraggableDialog` wrapper, `SplitPaneLayout`, `ListPane`, `EditorShell`, `FormFooter`, `DetailEmpty`; dev-only skeleton gallery route for visual review.
- Port contracts/tooling from default communication layer: `contracts/` generation + contract check, `sync/` (SharedWorker/Dexie/outbox/SSE/ui-state/step-up/resync), Pinia data stores/facade, mock API modules + mock smoke adapted to contract; base `/nuxtui/`.
- App shell: router routes (`/`, `/chat/:id`, `/library/:kind?/:id?`, `/connections/:tab?`, `/settings/:tab?`, `/popout/:surface`, auth), auth boot/guards/capability screen, `surfaces/` registry + overlay stack, sidebar registry, root overlays mount.
- Exit: `npm run verify`; build with UI_BASE=/nuxtui/ served by server static host from a themes root; mock smoke; visual proof review (tokens, containers, sidebar, skeleton gallery, light/dark, 320px/200%, focus/a11y baseline); docs updated.

### Phase 2 [ ] Chats home + chat workspace core + reasoning lane
- Chats home list/search/sort/open/delete states; `chats.new` dialog (fields/validation/connection preselection/warnings); chat settings General basic (name).
- Chat workspace: `MainBar`, `ContextBar`, chat history header, `ChatTimeline` single scroll owner (pin/unpin/re-pin/jump pill/anchor/history pager), `TurnCard` committed/current variants (markdown, badges, copy/edit/delete/selection/variants/regenerate/continue/branch/greeting carousel/media anchored renderers), `ChatComposer` (`UChatPrompt` shell; send/stop/Stop&Send; drafts; slash menu + quick replies; Connection Select; menu/quick actions; token count), streaming live tail with events/snapshot/commit dedupe; search strip; inline errors; Activity status pill; inbound server Phase 1 reasoning events + `UChatReasoning` always precollapsed lane (cleared on terminal/commit).
- Exit: live send/cancel/reconnect flows against mock + minimal browser smoke; scroll/live-region/draft/composer state tests; composition/duplication audit for chat; reasoning never rows/history.

### Phase 3 [ ] Chat panels, jobs/media/context, chat settings full
- Optional panels (`PanelRegion` on both sides, collapsed default, resize/click collapse persisted, popout placeholders): `chat.party` (roster/settings, guided launch maybe contextual later), `chat.lore` (Starred via sidebar entry focus + chat lorebooks + shared `EntryEditor` foundation), `chat.activity` (global + chat, Active/Completed, cancel/open rules, media notifications), `chat.media` (turn-grouped gallery + `media.lightbox`), `chat.context` (context inspector/payload preview/extension data viewer/diagnostics links).
- `chat.settings` dialog full (General/History/Images/Regex; no Party tab; read-only connection summary), `media.inspector` ops, chat image row actions/anchors/moves/group delete; card extensions viewer; starred note quick-create/promotion; guided launch entry wiring later phases.
- Exit: panel/popout/render tests; no nested scrolls; ownership audit; mock smoke additions; minimal browser smoke.

### Phase 4 [ ] Library container, editors, imports, guided
- Library container (`/library/:kind?/:id?`) with kind tabs, `SplitPaneLayout` list/detail + Lorebook 3-level books/entries/editor; collection list panes (search/filter/sort/virtual/selection states); `EditorShell`/`FormFooter` draft/guard/conflict system shared with all editors.
- Universe/Character/Promptbook/Quick replies editors per contract incl. shared entry editor insertion foundation (priority-only order, triggers/recursion/surfaces/transient/ignore-budget, Form/JSON); galleries (entity upload/tags/note/delete/entity image job); bundle/archive export/import, templates dialog, SillyTavern preview/import dialog; guided launch buttons contextually wired.
- `guided.dialog`: stepper/inputs/requests/preview-fit/host bindings/stale guard/merge targets/diagnostics/job recovery.
- Exit: editor draft/guard/conflict/import/guided tests; mock smoke; visual/dup audit for library; browser smoke minimal.

### Phase 5 [ ] Connections container + defaults
- `/connections/:tab?`: Connections master-detail (Secrets/APIs/Connections list panes with own search/filter/scroll, create/test/delete guards, cache grouping toggle), Defaults tab (role defaults + profile defaults/attachments/guided/party/overrides with inherit/reset/advanced/save), Global Queue tab, Images tab; detail editors + contract validation; no duplicate selectors elsewhere.
- Exit: scoped tests, mock smoke, composition/dup audit, minimal browser smoke.

### Phase 6 [ ] Settings, account/admin, auth screens, debug
- Settings PageContainer tabs registry (Appearance/Scroll/Compression/Regex/Shared/Account/Admin/Debug/About; admin gating; redirect rules); profile config forms with stored/effective/seed badges/clear-to-inherit/raw JSON; regex whole-set editor; shared read-only files; Account (derived status/password/sessions/profile reset keep options); Admin (System/Companion/Compression server/Backup incl. pending banner/Users incl. invitations & actor-password/last-admin/Audit); Debug (toggles/health/diagnostics).
- Auth flows (login/setup/invite/step-up screens + global step-up dialog) and derived status parity; outbox recovery/health popover; help/shortcuts/command palette/restore windows dialogs.
- Exit: auth/account/admin contract tests; a11y/focus; mock smoke; audit.

### Phase 7 [ ] Multi-window, keyboard, responsive, visual polish, full duplication/parity audit
- `/popout/:surface` peers, popout placeholders Focus/Dock, window restore, cross-window live sync (liveQuery), route query targeting; keyboard registry + help; container-query responsive sweeps; empty/loading/error/skeleton polish; light/dark contrast; 320px/200% reflow; reduced motion; tour/shortcut help parity decision; performance on long chats.
- Full surface-by-surface composition/ownership audit against `ui/nuxtui/docs/surface-composition.md` + parity checklist vs `functional-spec.md`; fix every duplicate/overlap/nested-scroll/raw-palette/hand-rolled finding; update docs.
- Exit: `npm run verify`, build `/nuxtui/` served, minimal browser smoke full happy path, user visual sign-off.

### Phase 8 [ ] Cutover (only on explicit user sign-off)
- Update root `scripts/build.*` and packaging to build/package the theme folder (`themes/nuxtui/`); choose default theme config (`nuxtui` at `/` vs keep `default`), update root `AGENTS.md`, `docs/layout.md`, `ui/AGENTS.md`, routing docs, default project status (retain sibling or archive per user); verify release build + package smoke; changelog/plan archive.
- Until this phase `ui/default` remains the default at `/` and untouched.

## Verification & standards

- Per phase: project `npm run verify` (typecheck, Vitest, boundary/vendor/design/deps/contract checks, mock smoke), root `scripts/docs.ps1` when contracts change, minimal browser smoke at slice exits, docs updates + changelog; no coverage floors/visual baselines/parity suites.
- Phase specs extracted before execution (`docs/plans/nuxtui-<phase>.md`) with scoped files/acceptance/verification commands; deviations update design pages first.
- Contract sources: server `docs/generated/http-contract.json` + `routes.md`; behavior data shapes per server docs; `docs/generated/*` never hand-edited.

## Non-goals / exclusions

- No in-place rewrite of `ui/default` or sharing presentation components from it; no OpenVue/PrimeVue/React/Lit/Mantine; no AI SDK runtime/state; no generic in-page floating window manager; no app-wide legacy compatibility shims; no speculative unsupported server actions/UI; no duplicate settings/pages/routes for capabilities already owned by a surface in the IA.
