# Nuxt UI information architecture

**Purpose.** Owns navigation/top bar, container shell model, routes, panel surfaces, and surface hosts for `ui/nuxtui`. Visual rules in [design-system.md](design-system.md); skeletons/ownership in [surface-composition.md](surface-composition.md); behavior in [functional-spec.md](functional-spec.md).

## 1. Global shell: top bar + symmetric chat panels

- **Chat session is the heart:** chrome stays minimal; panels are optional, collapsible, resizable, and never push/overload the chat. Reuse surface definitions/content across standard Nuxt UI page, panel, dialog, and real browser window hosts; do not require universal host chrome or a browser-window layout manager (see [design-system.md](design-system.md)).
- **Top bar** (persistent, slim; hidden on auth/capability screens; no nav sidebar):
  - Left: brand = subtle router-link button to `/` (Chats home; no menu role/dropdown), then destination nav (outside a chat): Chats (`/`), Library (`/library`), Connections (`/connections`), Settings (`/settings`) and, for administrators, Server (`/server`) inline at `md+` as soft-filled buttons with primary-subtle active state (`data-app-nav-item`); below `md` exactly one soft-filled hamburger (`data-app-nav-toggle`) with a `UDropdownMenu` of the same destinations showing the same active state. No quick actions in the top bar: `New chat`, command palette, Keyboard shortcuts, and Restore windows are reached via the command palette/hotkeys (New chat primary also lives in the Chats home header).
  - Right cluster (outline icon triggers): mute for all sound of the browser ([composer](composer.md)), ThemeToggle (the Display menu, a popover that stays open while choosing: chat and app text size, message width in a chat, light/dark/system, the look, and a link to Settings > Appearance; writes `ui.prefs` `theme`, `look` and `appearance`), status/health popover (trigger carries a live health dot from the health store: `bg-success`/`bg-warning`/`bg-error`; popover holds connection state, failed outbox writes Retry/Discard, link to the Activity page, which the menu leaves out; outside a chat the trigger shows running and failed work), profile button (initials; username + derived auth summary header, "Account settings" -> settings account tab, "Help / Guide" -> the [guide](guide.md) over the page, Log in or Log out, or "Clear this browser's data" for the sole passwordless account), in the same corner on every page and in a chat. Password/sessions and Account/Profile/Admin management live only in the Settings account/admin tabs; never duplicated in the profile menu.
- **Page containers** sit in the main region: title bar (`title/context`, contextual actions, optional Close/Back or Open in Window), optional internal tabs, body, optional footer action bar.
- **Chat workspace:** self-contained. The top bar is the Main Bar here and has no destination nav: a red Close chat -> Chats, chat menu (what acts on the whole chat), context usage and one button, "Library & settings" (a Tools menu with the panels too below `md`). The side panels need no buttons there: their tabs are on both sides from the start. The app's pages open in one dialog over the chat, which keeps running. Timeline and composer form the center; opening a panel keeps chat central.
- **Multi-window:** any panel surface opens as a real browser window (`/popout/:surface`) that stays a peer over the shared sync layer while chat remains open in the main page; the panel slot keeps its header, tab switcher/overflow/move actions, and placeholder tile (title, "Popped out", Focus, Dock) while only the popped active tab's body is hidden/inert (other tabs stay selectable with normal bodies). Windows pin context and never retarget; media lightbox/inspector windows key per image (`extra.image`); restore is user-initiated, validates persisted instance keys, and closes stale orphans; popup-blocked opens show a notice and keep records actionable. Popups never self-navigate: Close/Dock await the popup drafts guard, write one `ui.windows` tombstone (`closeIntent` `close`|`dock`), and close the OS window; the main window watches post-hydration open->false transitions (ignoring pre-existing closed rows and suppressed own writes) and owns dock routing/selection/panel activation (`library.editor` -> `/library/<kind>/<id>`, `connection.editor` -> `/connections/connections` + selection, chat -> `/chat/:id`, panel surfaces -> `openPanelSurface` without redundant chat nav); close tombstones only restore the host reactively. Focus focuses the tracked popup, else reopens it from the record context (failure notice, never a silent tombstone).
- **Global overlays** mount once at app root: command palette, shortcuts, dialogs, restore windows via `OverlayHost`/`SelfDialogHost` (flat overlays over Nuxt UI `useOverlay`: each open creates a fresh per-open `destroyOnClose` instance and close events are scoped to the opened state; route `fullPath` changes including query-only navigation dismiss flat overlays; self-dialogs bound to stores/openers over one `SurfaceHost` root; `auth.step-up` is declared-only and owned by the session-bound StepUpDialog + `/step-up` AuthView, never generically hosted), toasts (terminal-only) via `TerminalToasts`. No duplicated chrome/destination/theme controls elsewhere; theme lives only in the top-bar toggle.

## 2. Host-specific composition

| Variant | Hosts | Header actions | Tabs | Body | Footer |
|---|---|---|---|---|---|
| `PageContainer` | `/`, `/library`, `/connections`, `/settings`, `/server` | title/context, page context buttons, optional Close/Back, Open in Window | optional internal `UTabs` | single scroll or split panes | optional context action bar (Save highlights when dirty, per-tab buttons) |
| `PanelContainer` | chat left/right panels, retained chat drawer | tabs own header (sr-only title); compact actions/More menu (Add, Pop Out, tab actions), Collapse/Close | optional lazy tabs | internal scroll + footer target row | optional Save/action bar pinned outside scroll |
| `DialogContainer` | modal/slideover overlay | title (moves a modal from md up), Close | optional tabs | internal scroll; min-width + flex/overflow scaling | action bar (Save/Cancel/etc.) |
| UMain / UPage | `/popout/:surface` real browser window | UPageHeader title + Close/Dock in links | optional editor tabs | same surface body in UPageBody | optional sibling pinned footer |

- The authenticated frame owns one `UMain` landmark and `UHeader` (via AppTopBar); Chats and Settings compose `UPage`, `UPageHeader` and `UPageBody` directly. Chats scrolls its page body; Settings keeps route tabs outside the non-scrolling body and each SettingsTabPanel owns its scroll and sibling footer. Auth and boot/error screens use bounded vendor layouts without the authenticated header. Ordinary popouts and window-hosted editors/media use the page composition without the app bar or simulated modal. Overlay hosts use vendor modal/slideover slots; in-page panels and splits have their own components.
- Headings/titles: page-root and window-hosted top-level headers render `h1`, panel/nested-detail headers `h2` (panel tab headers keep the heading as an sr-only title because the tab switcher names the active surface); standard dialogs and slideovers use the visible vendor DialogTitle; retained chat drawers use hidden DialogTitle plus decorative visible title. `#title` is text-only (actions use `#actions`); custom headers must preserve the accessible title without duplicating headings/landmarks; container icon tooltips arm only after explicit pointer/keyboard interaction so open auto-focus never pops them.
- Separators: `USplitter` owns master/detail and chat rail sizing; percent ARIA values and `aria-controls` refer to the leading pane (center on the right chat handle); SplitPaneLayout adds orientation and labels, routing Enter to the adjacent collapsible rail. See design-system for hit targets.
- Narrow master-detail focus: list -> detail handoff focuses the detail root (`tabindex=-1`) only on user activation (row/Create), keeping the list inert/aria-hidden; close/Back restores the opener or row/Create fallback; nested details own separate frames/layers, while pre-selected/wide/unmount are no-ops. Narrow chat drawer close restores the saved Main Bar trigger/activeElement, else the Tools button; side switch and chat switch skip restoration; closed kept-mounted slideover is `display:none` + `data-state=closed`.
- **Sizing:** min-width constraints only; larger widths scale via flex/grid/overflow. Locked viewport height at page level; only panes/list/editor scroll; no nested scroll inside turns/media/reasoning. Footer Save buttons highlight when unsaved changes exist; surfaces of one chat save themselves ([design-rules.md](design-rules.md)).

## 3. Chat workspace layout and panels
```text
Main Bar: [Close chat] [Chat Name + Universe / Scenario = chat menu: Rename, Chat settings, Change scenario, Export, Delete] [context usage] [status pill, when not synced] .. [Library & settings] [mute|display|status, when something is wrong]
  Left Panel (Party, Card, Lore; opens on Party)
  SINGLE-scroll Timeline (committed + current/live; bottom-aligned) | Right Panel (Activity, Gallery, Prompts, Connection, Search; opens on Activity; collapsed panels are icon rails) | popped tiles leave placeholders
  Composer: quick replies above; textarea row over control row (menu, commands, Connection Select .. ~tokens, Stop, primary)
```

- Both PanelRegions render the same surface registry; per-chat/window tabs, width, and collapsed state persist (below). Panel surfaces are lazy-loaded registered applications; one definition renders in left/right panel, dialog/overlay, or real window:
  - `chat.party` (default left): party roster/settings.
  - `chat.card` (default left): the universe card and scenario of the chat.
  - `chat.lore` (default left): starred entries of the chat and of its party members, and the way to `chat.lorebooks`.
  - `chat.activity` (default right; also dialog and the Activity page): active/queued/completed jobs of this chat + notifications + media-completion thumbnails with per-job controls; without a chat (Activity page, Mod+J outside a chat) it lists the work of everything.
  - `chat.media` (default right): chat image gallery grouped by turn + media completion notifications.
  - `chat.prompts`, `chat.connection` (default right): switches for the instructions and promptbook entries, and the connection this chat uses; details and the choice of entries are in Chat settings (`?tab=prompts`).
  - `chat.search` (default right): search in this chat.
  - `chat.state` (default right; in the Tools menu while the card tracks something): stored card records as cards or tables, with buttons that write into the message box.
  - `chat.context` (the context bar opens it on the right): context inspector, full prompt of the next reply, extension data viewer, debug link.
- Panel surface popout leaves a placeholder tile in its panel slot (header, tabs, overflow/move actions, Focus/Dock stay visible; only the popped active tab's body is hidden/inert); "Add/open tab" comes from the registry. No duplicate job/notification panel: Activity is one surface (the chat's own work in its panel, all work on the Activity page).
- **No nested scrolls in turns:** timeline + current turn share one scroll; `TurnCard`, media, reasoning never own vertical scroll.

## 4. Routes and hosts

| Route (relative to `/`) | Container | Notes |
|---|---|---|
| `/` | Chats PageContainer | resume card; chat cards with search, filters, sort, pins; empty/loading/error |
| `/chat/:id` | Chat workspace | top bar (Main Bar) + optional panels + center + composer |
| `/chat/:id/settings` | Chat settings | a dialog of its own over that chat |
| `/chat/:id/lorebooks?entry=` | Lorebooks of the chat | the same |
| `/library/:kind?/:id?` | Library PageContainer | kinds `universes`, `characters`, `lorebooks`, `promptbook`, `quick-replies`; record deep links; `/library/music` is the user's own tracks |
| `/connections/:tab?` | Connections PageContainer | tabs `connections`, `defaults`, `global-queue`, `images` |
| `/settings/:tab?` | Settings PageContainer | registry below; default `new-chats` |
| `/popout/:surface?chat=...&tab=...&turn=...&entity_kind=...&entity_id=...` | UMain / UPage | real window for a panel/editor/dialog surface; peers over sync (canonical query keys win and are stripped from `extra`; other non-canonical query keys pass through as `extra`) |
| `/login`, `/setup`, `/invite`, `/step-up` | Auth page (no chrome) | derived auth; drift lands on step-up |

- **Settings tabs (registry):** New chats; Prompts; Scroll; Compression; Regex; Shared; Appearance; Account; Debug; About. **Server page tabs (administrators only):** System; Other devices; Companion; Compression server; Backup; Users; Audit. Appearance has its picture settings (portraits, pictures in a turn, backgrounds) in a section of their own, apart from Text and spacing, each with its own reset. Theme and look are only in the top-bar Display menu; an unknown tab routes to the first one (New chats, System). Tab bodies use `SettingsTabPanel` (single scroll owner) + the collapsible `FormSection`; Regex uses the panel without section cards (nested strips own headers).
- **Base:** router/assets use `import.meta.env.BASE_URL` (`/<project folder>/` in a build, `/` in dev); API calls target server origin root; UI-state owner id is the folder name (`shared/ui-id.ts`). An address without a UI is answered by the server with the same path under the landing UI; `app/landing.ts` takes off its `landing` mark and goes on to the account's own UI after the login.
- **Non-route surfaces:** New chat (dialog), Guided (dialog), Media lightbox/inspector (dialogs), Command palette/shortcuts/restore windows (dialogs), import/export flows (dialogs).

## 5. Surface registry and hosts

- One definition per surface: `id`, `title(ctx)`, `contexts`, `hosts`, `defaultHost`, `instanceKey(ctx)`, `icon` (required on panel surfaces; panel tabs read it, no separate panel icon map), lazy `load`, `selfDialog`, `declaredOnly`. Instance keys: `singleton` (`profile`), chat (`chat:<id>`), kind+id (`entity:<kind>:<id>`), chat+turn (`chat:<id>:turn:<n>`), media-per-image (`:image:<extra.image>` suffix, base fallback). Entry openers are shared in `surfaces/openers.ts` (`openNewChat` for palette and Chats home; `openLibraryImport`; `openActivity` with `activityChatIdFor(routeName, activeChatId)` carrying chatId only on the chat route with an active chat, else profile-scoped); `library.import` flow ids/titles/type are single-owned by `LIBRARY_IMPORT_FLOWS` in `surfaces/library-import.ts` (`context.extra.flow` is the non-canonical selector). `SurfaceHost` resolves bodies through one module-scope cache per surface id (`surfaces/surface-loader.ts`): host remounts reuse the resolved component without a skeleton or loader re-run, concurrent first loads share one Promise, failed/invalid loads stay uncached for Retry, and context/extra changes remount only the keyed body.
- Hosts: `menu` (top-bar destination entries: inline nav at `md+`, hamburger dropdown below `md`), `page` (route PageContainer), `panel` (chat panel tab with placeholder on popout), `overlay` (DialogContainer modal/slideover), `window` (real browser `/popout/:surface`). Overlay stack uses `useOverlay` with a fresh per-open `destroyOnClose` instance per open; flat overlays dismiss on route `fullPath` changes (query-only nav included); Esc closes topmost with focus trap/return; closing a window/overlay restores prior host/state. Hostability: `canHostSurface(id, host)` = definition declares `host` and is not `declaredOnly` (self-dialogs declare their owning hosts: media lightbox/inspector overlay+window, guided dialog overlay only, palette overlay only); `isFlatOverlaySurface(def)` = hosts include `overlay` and not `selfDialog`/`declaredOnly` (the `openOverlay` gate).
- **Floating scope:** popout = real browser window (peer, multi-monitor, context-pinned). Floating panel = a chat side panel's tab as a window inside the chat workspace, by "Float over the chat" in the tab's menu or by dropping the tab on the chat. It is saved with the chat's panel layout and can be part of the layout for new chats; it still belongs to its side, where Put back returns it, and on a phone it is a tab there. A side can be emptied ("Close all tabs here" under +) and stays open as room for windows; empty, it offers the tabs that are open nowhere. Popped out while floating, it shows as popped out on its side and floats again when that window closes. There are no in-page windows outside the chat workspace. Adding overlay as a host to a panel surface is a deliberate registry + composition change, never improvised.
- **"Rail" wording:** framing docs (root AGENTS.md, DESIGN.md) say surfaces run in "rail/panel, overlay, page, or window"; there is no `rail` `SurfaceHost` value - "rail" maps to the `panel`/`menu` host family (chat rail tabs = `panel`, global destination rail = top-bar destination nav (`menu` entries)).

| Surface id | Contexts | Default host | Allowed hosts | Purpose |
|---|---|---|---|---|
| `chats.new` | profile | overlay (wide dialog) | overlay | universe browser, then the new chat form |
| `chat.settings` | chat | page (over the chat) | page, window | General/History/Images/Sound/Regex |
| `chat.search` | chat | panel tab | panel, window | search in the chat |
| `chat.card` | chat | panel tab | panel, window | universe card and scenario |
| `chat.prompts` | chat | panel tab | panel, window | quick switches of instructions and promptbook entries |
| `chat.connection` | chat | panel tab | panel, window | connection in use |
| `chat.party` | chat | panel tab | panel, window, overlay | party roster/settings |
| `chat.lore` | chat | panel tab | panel, window, overlay | Starred: this chat, then each party member |
| `chat.lorebooks` | chat | page (over the chat) | page, window | lorebooks of the chat, entries, entry editor |
| `chat.activity` | profile/chat | panel tab (chat) / Activity page (all) | panel, overlay, window | jobs/queue/notifications |
| `chat.media` | chat | panel tab | panel, window | chat images + media completion notifications |
| `chat.state` | chat | panel tab | panel, window, overlay | tracked card state; a window can hold one display (`display` in the query) |
| `chat.context` | chat | panel tab | panel, window, overlay | context/payload/extension/preview diagnostics |
| `chat.turn-info` | chat | overlay (dialog) | overlay, window | per-turn metadata/context; optional anchored row in `extra.row` |
| `media.lightbox` | chat/entity | overlay | overlay, window | fullscreen media/variant viewer |
| `media.inspector` | chat image | overlay | overlay, window | image metadata/anchor/move/delete/regenerate |
| `guided.dialog` | host-bound | overlay (fullscreen dialog) | overlay only | overlay-only self-dialog: stepper + request cards + merge |
| `library.editor` | kind+id | page pane | page, window | record editor body inside Library container |
| `lorebook.view` | kind+id | own window (in the app a dialog on top of what opened it) | window | lorebook of the library or of a universe to read; with a chat (`chat`), its switches per entry |
| `character.view` | kind+id | own window (in the app a dialog on top of what opened it) | window | read-only character of a universe (`character` in the query is its key) |
| `library.import` | library | overlay | overlay | bundle/archive/SillyTavern/templates flows |
| `connection.editor` | kind+id | page pane | page pane, window | record editor body inside Connections container |
| `app.guide` | profile | panel tab | panel, window | the [guide](guide.md); its dialog over a page is `GuideDialog`, opened by `openGuide` |
| `app.command-palette` | profile | overlay (self-dialog) | overlay | command palette/spotlight (navigation/actions/profile search) |
| `app.shortcuts` | profile | overlay | overlay | shortcut registry help |
| `app.restore-windows` | profile | overlay | overlay | restore previously open windows |
| `auth.step-up` | app | overlay or route | declared only (overlay, route) | drifted-session verification owned by StepUpDialog + `/step-up` AuthView; never generically hosted |
