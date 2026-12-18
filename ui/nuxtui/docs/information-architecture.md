# Nuxt UI information architecture

**Purpose.** Owns navigation/sidebar, container shell model, routes, panel surfaces, and surface hosts for `ui/nuxtui`. Visual rules in [design-system.md](design-system.md); skeletons/ownership in [surface-composition.md](surface-composition.md); behavior in [functional-spec.md](functional-spec.md). **Status:** proposed seed pending approval.

## 1. Global shell: sidebar + chat-centric containers

- **Chat session is the heart:** chrome stays minimal; panels are optional, collapsible, resizable, and never push/overload the chat. The app shell is one shared **container system**; every page/panel/dialog/window reuses it.
- **App Sidebar** (left, collapsible to icon rail `15rem`/`3.5rem`; becomes a slideover `<md`; visible across destinations, hidden on auth/capability screens):
  - Header: brand/app mark, single `New chat` primary button.
  - Destinations: Chats (`/`), Library (`/library`), Connections (`/connections`), Settings (`/settings`).
  - Active-chat tools: when a chat is active, a `Starred` quick-access entry (badge/count) opens/focuses the chat Lore panel's Starred section for quick lore edits/notes. No composer scratchpad (old A2T) button; no composer/lore editor duplicate.
  - Footer: Activity button (active job count; opens the Activity surface for active/completed jobs/queue/notifications), health/status popover (connection state, failed outbox writes Retry/Discard), account label + user menu (`Help & shortcuts`, `Sign out`, hidden for sole passwordless auto-login). Account/Profile/Admin live in Settings tabs; no duplicate pages/menu entries.
- **Page containers** sit in the main region beside the sidebar: title bar (`title/context`, contextual actions, optional Close/Back or Open in Window), optional internal tabs, body, optional footer action bar. No global top menu bar.
- **Chat workspace** keeps its own Main Bar (chat-level menu options: Search, Branch, Chat settings, Context/Inspect, Export only if route exists, Delete chat; Close chat -> Chats; chat name or Universe/Scenario name) + panel toggles; Context Bar, Chat History, timeline, and composer form the center. Panels default pending/remembered per window/chat; opening one keeps chat central.
- **Multi-window:** any panel surface opens as a real browser window (`/popout/:surface`) that stays a peer over the shared sync layer while chat remains open in the main page; the panel slot shows a placeholder tile (title, "Popped out", Focus, Dock). Windows pin context and never retarget; restore is user-initiated.
- **Global overlays** mount once via Nuxt UI `useOverlay`: command palette, shortcuts, dialogs, toasts (terminal-only), restore windows. No duplicated chrome/destination/theme/logout controls elsewhere.

## 2. Container system (one reusable shell)

| Variant | Hosts | Header actions | Tabs | Body | Footer |
|---|---|---|---|---|---|
| `PageContainer` | `/`, `/library`, `/connections`, `/settings` | title/context, page context buttons, optional Close/Back, Open in Window | optional internal `UTabs` | single scroll or split panes | optional context action bar (Save highlights when dirty, per-tab buttons) |
| `PanelContainer` | chat left/right panels, overlay/drawer, popout window | title + Pop Out, Collapse/Expand, Close | optional lazy tabs | internal scroll | optional Save/action bar |
| `DialogContainer` | modal/slideover overlay; optional `draggable` | title (drag handle when draggable), Close | optional tabs | internal scroll; min-width + flex/overflow scaling | action bar (Save/Cancel/etc.) |
| `WindowContainer` | `/popout/:surface` real browser window | title + Close/Dock | optional | same surface body | optional |

- Shared `AppContainer` + `ContainerHeader`, `ContainerTabs`, `ContainerBody`, `ContainerFooter` render all variants; surface bodies never know their host.
- **Sizing:** min-width constraints only; larger widths scale via flex/grid/overflow. Locked viewport height at page level; only panes/list/editor scroll; no nested scroll inside turns/media/reasoning. Footer Save buttons highlight when unsaved changes exist.

## 3. Chat workspace layout and panels

```text
Sidebar | Main Bar: [chat menu: Search, Branch, Chat settings, Context, Delete] .. [panel toggles] [Close chat] [Chat Name or Universe / Scenario]
        +----------------------+----------------------------------+----------------------+
        | Left Panel (optional)| Context Bar                      | Right Panel (optional)|
        | tabs: Party, Lore    | Chat History [Browse] N Turns btn| tabs: Activity,       |
        | placeholder tiles    | +--------------------------------+ Media, Context        |
        | for popped surfaces  | SINGLE scroll: committed turn     | placeholder tiles     |
        |                      | cards + current/live turn;        | for popped surfaces   |
        |                      | bottom-aligned; no internal scroll|                       |
        |                      +----------------------------------+                       |
        |                      | Composer: textarea + Send/Stop    |                      |
        |                      | row2: menu, Connection Select,    |                      |
        |                      | quick actions, subtle token count |                      |
        +----------------------+----------------------------------+----------------------+
```

- Left/right panel edges are drag sliders (resize) and click-to-collapse/expand; default state remembered per chat/window in `ui.layout` / `ui.surfaces`; panels start collapsed on a fresh workspace so chat stays primary. Main Bar toggles open the panel/tab; no persistent empty rails.
- Panel surfaces are lazy-loaded registered applications; one definition renders in left/right panel, dialog/overlay, or real window:
  - `chat.party` (default left): party roster/settings.
  - `chat.lore` (default left): Starred notes + chat lorebooks + shared entry editor (sidebar Starred entry focuses its Starred section).
  - `chat.activity` (default right; also global dialog): active/queued/completed jobs + notifications + media-completion thumbnails with per-job controls.
  - `chat.media` (default right): chat image gallery grouped by turn + media completion notifications.
  - `chat.context` (default right): context inspector, payload preview, extension data viewer, debug links.
- Panel surface popout leaves a placeholder tile in its panel slot; "Add/open tab" comes from the registry. No duplicate job/notification panel: Activity is one surface (panel in chat, dialog elsewhere).
- **No nested scrolls in turns:** timeline + current turn share one scroll; `TurnCard`, media, reasoning never own vertical scroll.

## 4. Routes and hosts

| Route (relative to `/nuxtui/`) | Container | Notes |
|---|---|---|
| `/` | Chats PageContainer | chat list/search/sort/open/delete; empty/loading/error |
| `/chat/:id` | Chat workspace | sidebar + Main Bar + optional panels + center + composer |
| `/library/:kind?/:id?` | Library PageContainer | kinds `universes`, `characters`, `lorebooks`, `promptbook`, `quick-replies`; record deep links |
| `/connections/:tab?` | Connections PageContainer | tabs `connections`, `defaults`, `global-queue`, `images` |
| `/settings/:tab?` | Settings PageContainer | registry below; default `appearance` |
| `/popout/:surface?chat=...&kind=...&id=...&turn=...` | WindowContainer | real window for a panel/editor/dialog surface; peers over sync |
| `/login`, `/setup`, `/invite`, `/step-up` | Auth page (no chrome) | derived auth; drift lands on step-up |

- **Settings tabs (registry, admin/capability gated):** Appearance; Scroll; Compression; Regex; Shared; Account; Admin (System, Companion, Compression server, Backup, Users, Audit); Debug; About. Unknown/hidden tab routes to Appearance.
- **Base:** router/assets use `import.meta.env.BASE_URL` (`/nuxtui/` sibling build; `/` dev); API calls target server origin root; UI-state owner id `nuxtui`.
- **Non-route surfaces:** New chat (dialog), Chat settings (dialog), Guided (dialog), Media lightbox/inspector (dialogs), Command palette/shortcuts/restore windows (dialogs), import/export flows (dialogs).

## 5. Surface registry and hosts

- One definition per surface: `id`, `title(ctx)`, `contexts`, `hosts`, `defaultHost`, `instanceKey(ctx)`, lazy `load`, `selfDialog`. Instance keys: `singleton`, `chat`, `kind+id`, `chat+turn`.
- Hosts: `sidebar` (destinations), `page` (route PageContainer), `panel` (chat panel tab with placeholder on popout), `overlay` (DialogContainer modal/slideover; optional draggable), `window` (real browser `/popout/:surface`). Overlay stack uses `useOverlay`; Esc closes topmost with focus trap/return; closing a window/overlay restores prior host/state.
- **Floating scope:** popout = real browser window (peer, multi-monitor, context-pinned). Draggable `DialogContainer` = overlay placement for transient dialogs/editors (one overlay stack, no drag/resize/z-order manager, no persistent in-page floating windows). Adding overlay as a host to a panel surface is a deliberate registry + composition change, never improvised.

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
| `media.lightbox` | chat/entity | overlay | overlay, window | fullscreen media/variant viewer |
| `media.inspector` | chat image | overlay | overlay, window | image metadata/anchor/move/delete/regenerate |
| `guided.dialog` | host-bound | overlay (fullscreen dialog) | overlay only | stepper + request cards + merge |
| `library.editor` | kind+id | page pane | page, window | record editor body inside Library container |
| `library.import` | library | overlay | overlay | bundle/archive/SillyTavern/templates flows |
| `connection.editor` | kind+id | page pane | page pane, window | record editor body inside Connections container |
| `app.shortcuts` | profile | overlay | overlay | shortcut registry help |
| `app.restore-windows` | profile | overlay | overlay | restore previously open windows |
| `auth.step-up` | app | overlay or route | overlay, route | drifted-session verification dialog/route |
