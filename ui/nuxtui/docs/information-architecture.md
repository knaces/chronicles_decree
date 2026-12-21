# Nuxt UI information architecture

**Purpose.** Owns navigation/top bar, container shell model, routes, panel surfaces, and surface hosts for `ui/nuxtui`. Visual rules in [design-system.md](design-system.md); skeletons/ownership in [surface-composition.md](surface-composition.md); behavior in [functional-spec.md](functional-spec.md).

## 1. Global shell: top bar + symmetric chat panels

- **Chat session is the heart:** chrome stays minimal; panels are optional, collapsible, resizable, and never push/overload the chat. The app shell is one shared **container system**; every page/panel/dialog/window reuses it.
- **Top bar** (persistent, slim; hidden on auth/capability screens; no nav sidebar):
  - Left: app-name button -> **Global Dropdown Menu**: destinations Chats (`/`), Library (`/library`), Connections (`/connections`), Settings (`/settings`); `New chat` primary item -> `chats.new`; command palette; Help & shortcuts; Restore windows. The landing-page menu compressed into a dropdown for deep/top-level configuration; config lives in destinations, not inline.
  - Right: status/health popover (connection state, failed outbox writes Retry/Discard, Activity shortcut with active job count) + profile icon menu (account status, sign in/out only; sign out hidden for sole passwordless auto-login). Account/Profile/Admin management stays in Settings tabs; no duplicate pages/menu entries.
- **Page containers** sit in the main region: title bar (`title/context`, contextual actions, optional Close/Back or Open in Window), optional internal tabs, body, optional footer action bar.
- **Chat workspace:** the top bar IS the Main Bar here: brand/global menu at left, then chat-level menu (Search, Branch, Chat settings, Context/Inspect, Export only if route exists, Delete chat), panel toggles, Close chat -> Chats, chat name or Universe/Scenario name; Context Bar, Chat History, timeline, and composer form the center. Opening a panel keeps chat central.
- **Multi-window:** any panel surface opens as a real browser window (`/popout/:surface`) that stays a peer over the shared sync layer while chat remains open in the main page; the panel slot keeps its header, tab switcher/overflow/move actions, and placeholder tile (title, "Popped out", Focus, Dock) while only the popped active tab's body is hidden/inert (other tabs stay selectable with normal bodies). Windows pin context and never retarget; media lightbox/inspector windows key per image (`extra.image`); restore is user-initiated, validates persisted instance keys, and closes stale orphans; popup-blocked opens show a notice and keep records actionable. Popups never self-navigate: Close/Dock await the popup drafts guard, write one `ui.windows` tombstone (`closeIntent` `close`|`dock`), and close the OS window; the main window watches post-hydration open->false transitions (ignoring pre-existing closed rows and suppressed own writes) and owns dock routing/selection/panel activation (`library.editor` -> `/library/<kind>/<id>`, `connection.editor` -> `/connections/connections` + selection, chat -> `/chat/:id`, panel surfaces -> `openPanelSurface` without redundant chat nav); close tombstones only restore the host reactively. Focus focuses the tracked popup, else reopens it from the record context (failure notice, never a silent tombstone).
- **Global overlays** mount once at app root: command palette, shortcuts, dialogs, restore windows via `OverlayHost`/`SelfDialogHost` (flat overlays over Nuxt UI `useOverlay`: each open creates a fresh per-open `destroyOnClose` instance and close events are scoped to the opened state; route `fullPath` changes including query-only navigation dismiss flat overlays; self-dialogs bound to stores/openers over one `SurfaceHost` root; `auth.step-up` is declared-only and owned by the session-bound StepUpDialog + `/step-up` AuthView, never generically hosted), toasts (terminal-only) via `TerminalToasts`. No duplicated chrome/destination/theme/logout controls elsewhere.

## 2. Container system (one reusable shell)

| Variant | Hosts | Header actions | Tabs | Body | Footer |
|---|---|---|---|---|---|
| `PageContainer` | `/`, `/library`, `/connections`, `/settings` | title/context, page context buttons, optional Close/Back, Open in Window | optional internal `UTabs` | single scroll or split panes | optional context action bar (Save highlights when dirty, per-tab buttons) |
| `PanelContainer` | chat left/right panels, overlay/drawer, popout window | tabs own header (sr-only title); compact actions/More menu (Add, Pop Out, tab actions), Collapse/Close | optional lazy tabs | internal scroll + footer target row | optional Save/action bar pinned outside scroll |
| `DialogContainer` | modal/slideover overlay; optional `draggable` | title (drag handle when draggable), Close | optional tabs | internal scroll; min-width + flex/overflow scaling | action bar (Save/Cancel/etc.) |
| `WindowContainer` | `/popout/:surface` real browser window | title + Close/Dock | optional | same surface body | optional |

- Shared `AppContainer` + `ContainerHeader`, `ContainerTabs`, `ContainerBody`, `ContainerFooter` render all variants; surface bodies never know their host.
- Headings/titles: page-root and window-hosted top-level headers render `h1`, panel/nested-detail headers `h2` (panel tab headers keep the heading as an sr-only title because the tab switcher names the active surface); dialog/slideover/drawer visible titles are `aria-hidden` non-heading spans (`ContainerHeader` `titleDecorative`) because the vendor hidden `DialogTitle` is the sole accessible name/heading; `#title` is text-only (actions use `#actions`), `#header` replaces the header without duplicate headings/landmarks; container icon tooltips arm only after explicit pointer/keyboard interaction so open auto-focus never pops them.
- Separators: `PaneResizeHandle` exposes `role="separator"`, orientation, clamped px `aria-valuenow`/`aria-valuemin`/`aria-valuemax`, and `aria-controls` referencing unique pane ids (`PanelRegion` region id; `SplitPaneLayout` adjacent pane ids); hit-slop widens only the pointer area (desktop >=24px, narrow/coarse >=44px).
- Narrow master-detail focus: list -> detail handoff focuses the detail root (`tabindex=-1`) only on user activation (row/Create), keeping the list inert/aria-hidden; close/Back restores the opener or row/Create fallback; nested details own separate frames/layers, while pre-selected/wide/unmount are no-ops. Narrow chat drawer close restores the saved Main Bar trigger/activeElement or matching side toggle selector; side switch and chat switch skip restoration; closed kept-mounted slideover is `display:none` + `data-state=closed`.
- **Sizing:** min-width constraints only; larger widths scale via flex/grid/overflow. Locked viewport height at page level; only panes/list/editor scroll; no nested scroll inside turns/media/reasoning. Footer Save buttons highlight when unsaved changes exist.

## 3. Chat workspace layout and panels
```text
Main Bar: [brand -> global menu] [chat menu: Search, Branch, Chat settings, Context, Delete] .. [panel toggles] [Close chat] [Chat Name or Universe / Scenario]
  Context Bar: branch .. context usage .. status pill .. Search strip | Left Panel (symmetric: Party/Lore/Activity/Media/Context; default Party else Lore)
  SINGLE-scroll Timeline (committed + current/live; bottom-aligned) | Right Panel (symmetric; default collapsed) | popped tiles leave placeholders
  Composer: prompt row (textarea + ~tokens + fixed action cluster with reserved Stop slot) over footer row (menu, commands, Connection Select, quick actions)
```

- Both PanelRegions render the same surface registry; per-chat/window tabs, width, and collapsed state persist (below). Panel surfaces are lazy-loaded registered applications; one definition renders in left/right panel, dialog/overlay, or real window:
  - `chat.party` (default left): party roster/settings.
  - `chat.lore` (default left): Starred notes + chat lorebooks + shared entry editor (Starred lives only in its Starred section).
  - `chat.activity` (default right; also global dialog): active/queued/completed jobs + notifications + media-completion thumbnails with per-job controls; the shared activity opener carries chatId only on the chat route with an active chat, else opens profile-scoped.
  - `chat.media` (default right): chat image gallery grouped by turn + media completion notifications.
  - `chat.context` (default right): context inspector, payload preview, extension data viewer, debug links.
- Panel surface popout leaves a placeholder tile in its panel slot (header, tabs, overflow/move actions, Focus/Dock stay visible; only the popped active tab's body is hidden/inert); "Add/open tab" comes from the registry. No duplicate job/notification panel: Activity is one surface (panel in chat, dialog elsewhere).
- **No nested scrolls in turns:** timeline + current turn share one scroll; `TurnCard`, media, reasoning never own vertical scroll.

## 4. Routes and hosts

| Route (relative to `/`) | Container | Notes |
|---|---|---|
| `/` | Chats PageContainer | chat list/search/sort/open/delete; empty/loading/error |
| `/chat/:id` | Chat workspace | top bar (Main Bar) + optional panels + center + composer |
| `/library/:kind?/:id?` | Library PageContainer | kinds `universes`, `characters`, `lorebooks`, `promptbook`, `quick-replies`; record deep links |
| `/connections/:tab?` | Connections PageContainer | tabs `connections`, `defaults`, `global-queue`, `images` |
| `/settings/:tab?` | Settings PageContainer | registry below; default `appearance` |
| `/popout/:surface?chat=...&tab=...&turn=...&entity_kind=...&entity_id=...` | WindowContainer | real window for a panel/editor/dialog surface; peers over sync (canonical query keys win and are stripped from `extra`; other non-canonical query keys pass through as `extra`) |
| `/login`, `/setup`, `/invite`, `/step-up` | Auth page (no chrome) | derived auth; drift lands on step-up |

- **Settings tabs (registry, admin/capability gated):** Appearance; Scroll; Compression; Regex; Shared; Account; Admin (System, Companion, Compression server, Backup, Users, Audit); Debug; About. Unknown/hidden tab routes to Appearance.
- **Base:** router/assets use `import.meta.env.BASE_URL` (`/` build and dev; `UI_BASE` prefix for a sibling theme); API calls target server origin root; UI-state owner id `nuxtui`.
- **Non-route surfaces:** New chat (dialog), Chat settings (slideover drawer), Guided (dialog), Media lightbox/inspector (dialogs), Command palette/shortcuts/restore windows (dialogs), import/export flows (dialogs).

## 5. Surface registry and hosts

- One definition per surface: `id`, `title(ctx)`, `contexts`, `hosts`, `defaultHost`, `instanceKey(ctx)`, `icon` (required on panel surfaces; panel tabs read it, no separate panel icon map), lazy `load`, `selfDialog`, `declaredOnly`. Instance keys: `singleton` (`profile`), chat (`chat:<id>`), kind+id (`entity:<kind>:<id>`), chat+turn (`chat:<id>:turn:<n>`), media-per-image (`:image:<extra.image>` suffix, base fallback). Entry openers are shared in `surfaces/openers.ts` (`openNewChat` for global menu, palette, and Chats home; `openLibraryImport`; `openActivity` with `activityChatIdFor(routeName, activeChatId)` carrying chatId only on the chat route with an active chat, else profile-scoped); `library.import` flow ids/titles/type are single-owned by `LIBRARY_IMPORT_FLOWS` in `surfaces/library-import.ts` (`context.extra.flow` is the non-canonical selector). `SurfaceHost` resolves bodies through one module-scope cache per surface id (`surfaces/surface-loader.ts`): host remounts reuse the resolved component without a skeleton or loader re-run, concurrent first loads share one Promise, failed/invalid loads stay uncached for Retry, and context/extra changes remount only the keyed body.
- Hosts: `menu` (global dropdown destination entries), `page` (route PageContainer), `panel` (chat panel tab with placeholder on popout), `overlay` (DialogContainer modal/slideover; optional draggable; per-surface frame variant registry-owned via optional `overlayVariant` (`dialog` default; `slideover` = full-height right drawer; `chat.settings` declares slideover)), `window` (real browser `/popout/:surface`). Overlay stack uses `useOverlay` with a fresh per-open `destroyOnClose` instance per open; flat overlays dismiss on route `fullPath` changes (query-only nav included); Esc closes topmost with focus trap/return; closing a window/overlay restores prior host/state. Hostability: `canHostSurface(id, host)` = definition declares `host` and is not `declaredOnly` (self-dialogs declare their owning hosts: media lightbox/inspector overlay+window, guided dialog overlay only, palette overlay only); `isFlatOverlaySurface(def)` = hosts include `overlay` and not `selfDialog`/`declaredOnly` (the `openOverlay` gate).
- **Floating scope:** popout = real browser window (peer, multi-monitor, context-pinned). Draggable `DialogContainer` = overlay placement for transient dialogs/editors (one overlay stack, no global drag/resize/z-order manager outside panels, no persistent global in-page floating windows; panel-local free arrangement on side panels is under the unscheduled backlog). Adding overlay as a host to a panel surface is a deliberate registry + composition change, never improvised.
- **"Rail" wording:** framing docs (root AGENTS.md, DESIGN.md) say surfaces run in "rail/panel, overlay, page, or window"; there is no `rail` `SurfaceHost` value - "rail" maps to the `panel`/`menu`/`inline` host family (chat rail tabs = `panel`, global destination rail = `menu`, in-body strips = `inline`).

| Surface id | Contexts | Default host | Allowed hosts | Purpose |
|---|---|---|---|---|
| `chats.new` | profile | overlay (dialog) | overlay | new chat form |
| `chat.settings` | chat | overlay (slideover) | overlay, window | General/History/Images/Regex |
| `chat.search` | chat | inline strip | inline | in-chat search strip |
| `chat.party` | chat | panel tab | panel, window, overlay | party roster/settings |
| `chat.lore` | chat | panel tab | panel, window, overlay | Starred + chat lorebooks + entry editor |
| `chat.activity` | profile/chat | panel tab (chat) / overlay (global) | panel, overlay, window | jobs/queue/notifications |
| `chat.media` | chat | panel tab | panel, window | chat images + media completion notifications |
| `chat.context` | chat | panel tab | panel, window, overlay | context/payload/extension/preview diagnostics |
| `chat.turn-info` | chat | overlay (dialog) | overlay, window | per-turn metadata/context; optional anchored row in `extra.row` |
| `media.lightbox` | chat/entity | overlay | overlay, window | fullscreen media/variant viewer |
| `media.inspector` | chat image | overlay | overlay, window | image metadata/anchor/move/delete/regenerate |
| `guided.dialog` | host-bound | overlay (fullscreen dialog) | overlay only | overlay-only self-dialog: stepper + request cards + merge |
| `library.editor` | kind+id | page pane | page, window | record editor body inside Library container |
| `library.import` | library | overlay | overlay | bundle/archive/SillyTavern/templates flows |
| `connection.editor` | kind+id | page pane | page pane, window | record editor body inside Connections container |
| `app.command-palette` | profile | overlay (self-dialog) | overlay | command palette/spotlight (navigation/actions/profile search) |
| `app.shortcuts` | profile | overlay | overlay | shortcut registry help |
| `app.restore-windows` | profile | overlay | overlay | restore previously open windows |
| `auth.step-up` | app | overlay or route | declared only (overlay, route) | drifted-session verification owned by StepUpDialog + `/step-up` AuthView; never generically hosted |
