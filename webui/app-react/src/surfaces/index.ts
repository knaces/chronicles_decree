// The one seeded surface table (ui-remaining-surfaces.md section 6, Phase 1).
// Import this module for its side effect: it is the only production module that
// calls `registerSurface`, and every consumer (window manager, window route, rail
// defaults, alias lookup) reads the result instead of keeping its own list.
//
// Rows are in table order, which is the order `listSurfaces` and
// `defaultRailTabs()` project. A row carries only data: hosts, default host, route
// permission, popout permission, instance rule, sizes (from `sizes.ts`, the only
// size table), the manager's `transfers`, and one lazy body module. A later phase
// adds a surface by adding a row here plus its component -- no router, tab,
// window, popout, menu, or rail edit.
//
// Bodies: `guided` keeps its real adapter (`bodies/guided.tsx`, R3.1), `party`
// loads its Phase 2 panel (`./party/party-panel`, P5.2a), `lore`, `queue`, and
// `notifications` load their P5.2b panels, `media` loads the Phase 3 gallery panel
// (`./media/media-panel`, P5.3b), `history` and `turn-detail` load their Phase 4
// readers (`./history/history-browser`, `./turn-detail/turn-detail`, P5.4a),
// `context` loads its Phase 4 inspector (`./context/context-inspector`, P5.4b),
// `starred` loads its Phase 4 list (`./starred/starred-panel`, P5.4b),
// `chat-settings` loads its six-tab host (`./chat-settings/chat-settings-body`,
// P5.5), `lorebook` loads the chat-pinned library host (`./bodies/lorebook`,
// P5.7), and `settings` still loads the shared placeholder, whose phase and
// interface notes live on its row below. `dev` is dev-only and is registered by
// the kitchen-sink entry (`dev/kitchen-sink.tsx`), not here.

import { registerSurface } from "./registry";
import { sizeFor } from "./sizes";

const loadPlaceholder = () => import("./bodies/placeholder");

// Phase 2 (P5.2a) body: the roster query, the member dialog, and the add picker
// live in `./party/**`; the def stays data-only (section 9.1).
const loadParty = () => import("./party/party-panel");

// Phase 2 (P5.2b) bodies: each panel is its own chunk; the rail panel is a thin
// specialization over P3B jobs or the shared lorebook query (sections 9.2-9.4).
const loadLore = () => import("./lore/lore-panel");
const loadQueue = () => import("./queue/queue-panel");
const loadNotifications = () => import("./notifications/notifications-panel");

// Phase 3 (P5.3b) body: the one infinite images gallery, its turn groups, and the
// session-memory collapse store live in `./media/**` (sections 9.5, 13).
const loadMedia = () => import("./media/media-panel");

// Phase 4 (P5.4a) bodies: the window-native readers. `history` projects the one
// turns query into a searchable index; `turn-detail` fetches one committed row
// from its instance key (sections 9.6-9.7, D-4a-1/D-4a-4).
const loadHistory = () => import("./history/history-browser");
const loadTurnDetail = () => import("./turn-detail/turn-detail");

// Phase 4 (P5.4b) bodies: the read-only context inspector over one payload read
// (D-4b-3, D-4b-9) and the starred list over one favorites read with the
// insert/reorder writes (D-4b-4/D-4b-7).
const loadContext = () => import("./context/context-inspector");
const loadStarred = () => import("./starred/starred-panel");

// Phase 5 (P5.5) body: the six-tab host over one draft, one channel per tab.
const loadChatSettings = () => import("./chat-settings/chat-settings-body");

// Phase 7 (P5.7) body: P4B's three-pane book workspace, chat-pinned from the
// instance key through the shared library surface host (sections 9.10, D-7-3).
const loadLorebook = () => import("./bodies/lorebook");

registerSurface({
  kind: "party",
  title: "Party",
  legacy: "party-manager",
  hosts: ["rail-left", "window", "popout"],
  defaultHost: "rail-left",
  route: true,
  popout: true,
  instance: "chat",
  ...sizeFor("party"),
  transfers: ["left", "popout"],
  load: loadParty,
});

registerSurface({
  kind: "lore",
  title: "Lore",
  hosts: ["rail-left", "window", "popout"],
  defaultHost: "rail-left",
  route: true,
  popout: true,
  instance: "chat",
  ...sizeFor("lore"),
  transfers: ["left", "popout"],
  load: loadLore,
});

registerSurface({
  kind: "queue",
  title: "Queue",
  hosts: ["rail-left", "window", "popout"],
  defaultHost: "rail-left",
  route: true,
  popout: true,
  instance: "chat",
  ...sizeFor("queue"),
  transfers: ["left", "popout"],
  load: loadQueue,
});

registerSurface({
  kind: "notifications",
  title: "Notifications",
  legacy: "activity",
  hosts: ["rail-right", "window", "popout"],
  defaultHost: "rail-right",
  route: true,
  popout: true,
  instance: "chat",
  ...sizeFor("notifications"),
  transfers: ["right", "popout"],
  load: loadNotifications,
});

registerSurface({
  kind: "media",
  title: "Media",
  legacy: "media-rail",
  hosts: ["rail-right", "window", "popout"],
  defaultHost: "rail-right",
  route: true,
  popout: true,
  instance: "chat",
  ...sizeFor("media"),
  transfers: ["right", "popout"],
  load: loadMedia,
});

registerSurface({
  kind: "history",
  title: "History",
  legacy: "chat-history",
  hosts: ["window", "popout"],
  defaultHost: "window",
  route: true,
  popout: true,
  instance: "chat",
  ...sizeFor("history"),
  transfers: ["popout"],
  load: loadHistory,
});

// The only `chat+turn` instance: its key carries `#turn:<n>` so two detail windows
// can coexist (D-4). The popout key gains the same segment in P5.1b (R-1).
registerSurface({
  kind: "turn-detail",
  title: "Turn details",
  legacy: "turn-detail",
  hosts: ["window", "popout"],
  defaultHost: "window",
  route: true,
  popout: true,
  instance: "chat+turn",
  ...sizeFor("turn-detail"),
  transfers: ["popout"],
  load: loadTurnDetail,
});

registerSurface({
  kind: "context",
  title: "Context",
  legacy: "context",
  hosts: ["window", "popout"],
  defaultHost: "window",
  route: true,
  popout: true,
  instance: "chat",
  ...sizeFor("context"),
  transfers: ["popout"],
  load: loadContext,
});

registerSurface({
  kind: "starred",
  title: "Starred",
  legacy: "chat-starred",
  hosts: ["window", "popout"],
  defaultHost: "window",
  route: true,
  popout: true,
  instance: "chat",
  ...sizeFor("starred"),
  transfers: ["popout"],
  load: loadStarred,
});

// Phase 7 host, P4B body: the lorebook book workspace, chat-pinned from the
// instance key; the global library stays at `/library/lorebook`, so this kind
// has no page host.
registerSurface({
  kind: "lorebook",
  title: "Lorebook",
  legacy: "chat-lorebook",
  hosts: ["window", "popout"],
  defaultHost: "window",
  route: true,
  popout: true,
  instance: "chat",
  ...sizeFor("lorebook"),
  transfers: ["popout"],
  load: loadLorebook,
});

// One draft, one Save, six channels; `usesDraft` registers the dirty predicate and
// save handler that block the popout while dirty (section 9.11, P4A E-06).
registerSurface({
  kind: "chat-settings",
  title: "Chat settings",
  legacy: "chat-settings",
  hosts: ["window", "popout"],
  defaultHost: "window",
  route: true,
  popout: true,
  instance: "chat",
  ...sizeFor("chat-settings"),
  transfers: ["popout"],
  usesDraft: true,
  load: loadChatSettings,
});

// Phase 5 definition only (section 9.12): P4A's settings page replaces this
// placeholder and reads the `?tab=` param; the page route is `transfers.expand`.
registerSurface({
  kind: "settings",
  title: "Settings",
  legacy: "settings",
  hosts: ["page", "window", "popout"],
  defaultHost: "page",
  route: true,
  popout: true,
  instance: "global",
  ...sizeFor("settings"),
  transfers: ["page", "popout"],
  load: loadPlaceholder,
});

// A dynamic import keeps the main bundle out of `src/guided/**`; this is the one
// row whose body is a feature adapter. Transient: no route, no popout, no restore.
registerSurface({
  kind: "guided",
  title: "Guided generation",
  hosts: ["window"],
  defaultHost: "window",
  route: false,
  popout: false,
  instance: "transient",
  transient: true,
  ...sizeFor("guided"),
  transfers: [],
  load: () => import("./bodies/guided"),
});

export {
  clearSurfaces,
  defaultRailTabs,
  listSurfaces,
  registerSurface,
  surfaceByLegacy,
  surfaceFor,
  surfaceKindOf,
  validateSurface,
} from "./registry";
export type { SurfaceDef, SurfaceKind, SurfaceProps, SurfaceSize } from "./types";
