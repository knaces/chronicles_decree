// TanStack Router contract for the React UI (ui-host.md 7, ui-editor-shell.md
// 4.7/5.3, 9.2.1/A-16). One browser-history router mounted at `BASE_URL` minus
// its trailing slash, one five-pattern route tree, and the single
// navigation-blocker seam that the editor leave guard (close paths 3/4/5) and
// the settings nav call.
//
// Tree: `root` (providers) -> pathless `_shell` -> `/`, `/chat/$chatId`,
// `/settings/$tab`, `/library/$kind`; `/window/$kind` is a direct child of root
// so a popout never renders the shell. `_shell` renders the one `AppShell` and
// keeps it mounted across settings/library navigation: the settings or library
// page paints as an overlay sibling above it (Z.routeSurface), never a
// replacement route.
//
// Owners: `host/url.ts` owns the path grammar, `host/return-path.ts` owns the
// remembered workspace route, `host/host-boot.ts` owns boot order and runs
// `normalizeLegacyRoute` once before `mountRouter` exists, this module owns the
// live router. `host/url.ts` and `host/host-boot.ts` stay React-free.
//
// History: only the master window writes it. Popouts (`/<ui>/window/<kind>`)
// render the landed window layer and nothing in a popout calls `navigate`, so
// `canWriteHistory` stays true for every route this module pushes.

import { Suspense, createContext, lazy, useContext, useEffect, useMemo, useRef } from "react";
import type { CSSProperties, ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { IconAdjustments } from "@tabler/icons-react";
import {
  Outlet,
  RouterProvider,
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
  useRouterState,
} from "@tanstack/react-router";
import type { RouterHistory } from "@tanstack/react-router";
import { ChatQueryProvider } from "../chat/data/query-client";
import { AppProviders } from "../design/mantine-provider";
import { Z } from "../design/z-index";
import { AppShell, EMPTY_REGISTRY } from "../shell/app-shell";
import type { ToolbarItem } from "../shell/overflow-toolbar";
import { useRailChatRebind } from "../shell/tabs/rebind";
import { createTabRegistry } from "../shell/tabs/registry";
import { overlayStack } from "../shell/overlay-stack";
import { isCollectionTab } from "../settings/collections/collection-tabs";
import { findRowStore } from "../state/rows";
import { surfaceFor, surfaceKindOf } from "../surfaces";
import { setTab } from "../surfaces/instance-tab";
import { surfaceInstanceKeyFromRoute } from "../surfaces/instances";
import { openSurface } from "../surfaces/open";
import { WindowLayer } from "../windows/window-host";
import { installIntentHandler } from "../surfaces/intents";
import type { HostContext } from "./host-boot";
import { rememberWorkspacePath, workspaceReturnPath } from "./return-path";
import {
  chatIdFromPath,
  chatIdFromRoute,
  chatSettingsTab,
  isChatId,
  isLibraryRouteKind,
  isSettingsRouteTab,
  uiBasePath,
} from "./url";

/**
 * `/react/` -> `/react`, `/` -> `/`. The build base is the one owner of the UI
 * segment; the router wants it without the trailing slash (ui-host.md 7).
 */
export function routerBasePath(baseUrl: string | undefined = import.meta.env?.BASE_URL): string {
  const trimmed = (baseUrl ?? "/").replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}

/** The boot context reaches route components through this provider. */
const HostContextStore = createContext<HostContext | null>(null);

/** The live host context; every route component reads the same one. */
export function useHost(): HostContext {
  const host = useContext(HostContextStore);
  if (!host) throw new Error("host/router: route rendered without a HostProvider");
  return host;
}

function RootLayout(): ReactElement {
  const host = useHost();
  // D-19: every document binds the intent transport, and only the master
  // subscribes (the check lives in `surfaces/intents.ts`). Root level, so the
  // producer exists in a popout that renders no shell.
  useEffect(() => installIntentHandler(host.sync), [host.sync]);
  return (
    <AppProviders
      themeStore={findRowStore(host, "theme", "active")}
      safeModeStore={findRowStore(host, "prefs", "safeMode")}
    >
      {/* One document Query client: the settings host reads auth/defaults here. */}
      <ChatQueryProvider>
        <Outlet />
      </ChatQueryProvider>
    </AppProviders>
  );
}

const SHELL_FRAME_STYLE: CSSProperties = {
  position: "relative",
  height: "100dvh",
  width: "100%",
  minWidth: 0,
  display: "flex",
  minHeight: 0,
  overflow: "hidden",
};

/** The settings route-surface overlay: above windows, below modal/dialog 200. */
const ROUTE_OVERLAY_STYLE: CSSProperties = {
  position: "absolute",
  inset: 0,
  zIndex: Z.routeSurface,
  background: "var(--ui-bg)",
  minHeight: 0,
  overflow: "hidden",
};

/**
 * The library host overlay shares the route-surface slot but paints below
 * windows (`Z.librarySurface`), so a window launched from the library (guided)
 * floats above the page and receives pointer events.
 */
const LIBRARY_OVERLAY_STYLE: CSSProperties = {
  ...ROUTE_OVERLAY_STYLE,
  zIndex: Z.librarySurface,
};

/**
 * The window layer paints at `Z.window` inside the shell frame. Windows stay
 * below the settings overlay, menus, and modals, and each window root re-enables
 * pointer events over the layer's `pointer-events:none`.
 */
const WINDOW_LAYER_STYLE: CSSProperties = { zIndex: Z.window };

/** A popout document has no shell: the empty state owns the whole document. */
const WINDOW_UNAVAILABLE_STYLE: CSSProperties = {
  padding: "var(--ui-space-4)",
  color: "var(--ui-text)",
  background: "var(--ui-bg)",
  minHeight: "100dvh",
};

/**
 * Pathless shell layout. Rendered once per navigation: the `AppShell` node and
 * its workspace stay mounted while a settings or library surface paints above
 * them (ui-editor-shell.md 4.4/9.2.1). The chat id is derived from the live
 * pathname through the same grammar `bootstrapHost` uses and cached in a ref, so
 * a settings route keeps the chat context the workspace had.
 *
 * The shell owns its centre region: the workspace route element is passed into
 * `AppShell`'s centre slot instead of painting beside the shell, so the chat
 * page never escapes the one sizing/scroll host (ui-remaining-surfaces.md Phase
 * 2c). The settings/library branch keeps its route-surface overlay above the
 * shell and supplies no centre body, so those pages never nest inside a chat
 * workspace.
 *
 * The window layer is the document's only one (ui-integration-remediation
 * RM-1/R1.3): it is a sibling of the shell, outside the settings/overlay branch,
 * and the same tab registry the shell reads, so a window outlives host
 * navigation and no page mounts a second layer.
 */
function ShellLayout(): ReactElement {
  const host = useHost();
  // Router-space pathname (the basepath is already stripped by the router).
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const chatId = chatIdFromPath(`${uiBasePath(host.uiId)}${pathname}`, host.uiId);
  const lastChatId = useRef<string | null>(null);
  if (chatId !== null) lastChatId.current = chatId;
  const settings = pathname.startsWith("/settings/");
  const library = pathname.startsWith("/library/");
  const overlay = settings || library;
  const railsStore = findRowStore(host, "tabs", "rails");
  // One tab registry per document: the shell and the window layer share it, so
  // a window's host is the same record the rails read.
  const registry = useMemo(
    () => (railsStore ? createTabRegistry({ store: railsStore }) : EMPTY_REGISTRY),
    [railsStore],
  );

  // D-17: rail tabs follow the active chat; a window/popout instance pins the
  // chat it opened for and is never in the map.
  useRailChatRebind(registry, chatId);

  // D-5a-11: the main bar carries one chat-scope action, and only on a chat
  // route: the overlay routes keep the chat in `lastChatId` for the workspace,
  // but a settings page offers no chat-settings entry.
  const actions = useMemo<ToolbarItem[]>(() => {
    if (chatId === null) return [];
    return [
      {
        id: "surface.chat-settings",
        tier: 1,
        icon: <IconAdjustments size={16} />,
        label: "Chat settings",
        onSelect: () => void openSurface({ kind: "chat-settings", chatId, tab: "general" }),
      },
    ];
  }, [chatId]);

  useEffect(() => {
    if (!overlay) rememberWorkspacePath(pathname);
  }, [pathname, overlay]);

  return (
    <div data-ui-surface="shell-frame" style={SHELL_FRAME_STYLE}>
      <AppShell
        context={{ rows: host.rows, uiId: host.uiId, chatId: lastChatId.current }}
        registry={registry}
        actions={actions}
        center={overlay ? undefined : <Outlet />}
      />
      {overlay ? (
        <div
          data-ui-surface={library ? "library-page" : "settings-page"}
          style={library ? LIBRARY_OVERLAY_STYLE : ROUTE_OVERLAY_STYLE}
        >
          <Outlet />
        </div>
      ) : null}
      <WindowLayer
        context={host}
        tabs={registry}
        overlay={overlayStack}
        restoreOnMount
        style={WINDOW_LAYER_STYLE}
      />
    </div>
  );
}

/**
 * Route bodies load on demand: the entry ships the shell, the providers, and
 * the window layer only. Each host pulls its own page stack (chat stream +
 * markdown, settings glob registry, collection/library glob registries), so a
 * landing/window document never downloads a route it does not render.
 */
const ChatPage = lazy(() =>
  import("../chat/host/chat-page").then((module) => ({ default: module.ChatPage })),
);
const SettingsPageHost = lazy(() =>
  import("../settings/settings-page").then((module) => ({ default: module.SettingsPageHost })),
);
const SettingsCollectionHost = lazy(() =>
  import("../settings/collections/settings-collection-page").then((module) => ({
    default: module.SettingsCollectionHost,
  })),
);
const LibraryPageHost = lazy(() =>
  import("../library/pages/library-page").then((module) => ({ default: module.LibraryPageHost })),
);

/**
 * Route-level boundary for the lazy bodies: an empty fallback paints no
 * competing `data-ui-*` surface marker (the shell/chrome stays live underneath).
 */
function RouteBody({ children }: { children: ReactElement }): ReactElement {
  return <Suspense fallback={null}>{children}</Suspense>;
}

/**
 * `/` has no route body: `_shell` owns the workspace and the index route paints
 * nothing into the centre slot.
 */
function EmptyRoute(): null {
  return null;
}

/** `/chat/<id>` mounts the chat page; the shell `Outlet` renders it in the centre. */
function ChatRoutePage(): ReactElement {
  const { chatId } = chatRoute.useParams();
  return (
    <RouteBody>
      <ChatPage chatId={chatId} />
    </RouteBody>
  );
}

/**
 * `/<ui>/window/<kind>` is the popout host (ui-integration-remediation R1.4).
 * The kind resolves through the surface registry; an unregistered kind renders
 * the P5 empty state instead of a redirect, so a stale deep link never loses the
 * document. The instance key is derived from the route kind plus `?chat=`/
 * `?turn=` through `surfaces/instances.ts` (`<kind>@chat:<id>[#turn:<n>]`,
 * `settings@global`); the layer renders exactly that key even when the shared
 * `windows/registry` row has no entry, and its adapter adopts the key's tab def
 * (one tab renderer/title/geometry path). A chat-settings route seeds its
 * session tab from `?tab=` into the instance tab store. The popout document
 * keeps its own layer and manager (RM-1) and never renders the master's
 * in-app windows.
 */
function WindowHostPage(): ReactElement {
  const host = useHost();
  const { kind } = windowRoute.useParams();
  const searchStr = useRouterState({ select: (state) => state.location.searchStr });
  const railsStore = findRowStore(host, "tabs", "rails");
  const tabs = useMemo(
    () => (railsStore ? createTabRegistry({ store: railsStore }) : EMPTY_REGISTRY),
    [railsStore],
  );
  const surfaceKind = surfaceKindOf(kind);
  const surface = surfaceKind === undefined ? undefined : surfaceFor(surfaceKind);
  const params = useMemo(() => new URLSearchParams(searchStr), [searchStr]);
  const routeKey = useMemo(
    () =>
      surfaceKind === undefined
        ? undefined
        : surfaceInstanceKeyFromRoute(surfaceKind, {
            chat: params.get("chat"),
            turn: params.get("turn"),
          }),
    [params, surfaceKind],
  );
  // `route: false` is "programmatic only" (ui-remaining-surfaces.md 5.1): guided
  // and the dev sink are opened by their launcher with a tab def, never by a URL,
  // so a stale deep link renders the empty state instead of a bodyless layer.
  if (surface === undefined || surface.route === false) return <WindowUnavailable />;
  // Full popout loads seed the tab in `host-boot.ts`; this covers a router
  // mounted directly at the route. `chatSettingsTab` normalizes a bad/absent tab.
  if (surfaceKind === "chat-settings" && routeKey !== undefined) {
    setTab(routeKey, chatSettingsTab(params.get("tab")));
  }
  return <WindowLayer context={host} tabs={tabs} onlyKey={routeKey ?? null} />;
}

/** The one empty state for a popout kind no surface has registered yet. */
function WindowUnavailable(): ReactElement {
  return (
    <div data-ui-surface="window-unavailable" style={WINDOW_UNAVAILABLE_STYLE}>
      This window is unavailable.
    </div>
  );
}

const rootRoute = createRootRoute({ component: RootLayout });

const shellRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "_shell",
  component: ShellLayout,
});

const indexRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/",
  component: EmptyRoute,
});

const chatRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "chat/$chatId",
  component: ChatRoutePage,
});

const windowRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "window/$kind",
  component: WindowHostPage,
});

/**
 * `/<ui>/settings/<tab>` (ui-editor-shell.md 5.2/5.4). `beforeLoad` is a grammar
 * gate only: an id outside the tab map is not routable. Admin/gated/unregistered
 * resolution runs in the host, because it needs the async auth read. The four
 * collection ids get the collection host (one workspace, one selection); every
 * other id keeps the page host.
 */
function SettingsRoutePage(): ReactElement {
  const { tab } = settingsRoute.useParams();
  return (
    <RouteBody>
      {isCollectionTab(tab) ? <SettingsCollectionHost /> : <SettingsPageHost />}
    </RouteBody>
  );
}

/**
 * The chat-preserving gate fallback (ui-integration-remediation R2.2). A route
 * that refuses its parameter sends the document to the chat it was on, never to
 * a landing page that loses it. `?chat=<id>` wins, because a legacy link carries
 * its own target; otherwise the remembered workspace path supplies the chat.
 */
function refuseRoute(searchStr: string): never {
  const requested = new URLSearchParams(searchStr).get("chat");
  const chat =
    requested !== null && isChatId(requested) ? requested : chatIdFromRoute(workspaceReturnPath());
  if (chat !== null) {
    throw redirect({ to: "/chat/$chatId", params: { chatId: chat }, replace: true });
  }
  throw redirect({ to: "/", replace: true });
}

export const settingsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "settings/$tab",
  beforeLoad: ({ params, location }) => {
    if (!isSettingsRouteTab(params.tab)) refuseRoute(location.searchStr);
  },
  component: SettingsRoutePage,
});

/**
 * `/<ui>/library/<kind>` (ui-collections-guided.md 5.5). `beforeLoad` gates the
 * kind grammar only; the library page host resolves the registry and replaces an
 * unregistered kind with the chat it was on (no copy, so a missing surface is
 * never advertised).
 */
function LibraryRoutePage(): ReactElement {
  return (
    <RouteBody>
      <LibraryPageHost />
    </RouteBody>
  );
}

export const libraryRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "library/$kind",
  beforeLoad: ({ params, location }) => {
    if (!isLibraryRouteKind(params.kind)) refuseRoute(location.searchStr);
  },
  component: LibraryRoutePage,
});

const routeTree = rootRoute.addChildren([
  shellRoute.addChildren([indexRoute, chatRoute, settingsRoute, libraryRoute]),
  windowRoute,
]);

export interface AppRouterOptions {
  /** Defaults to `routerBasePath(import.meta.env.BASE_URL)`. */
  basepath?: string;
  /** Defaults to a `createBrowserHistory()` over the real window. */
  history?: RouterHistory;
}

export function createAppRouter(opts: AppRouterOptions = {}) {
  const router = createRouter({
    routeTree,
    basepath: opts.basepath ?? routerBasePath(),
    history: opts.history ?? createBrowserHistory(),
  });
  activeRouter = router;
  return router;
}

export type AppRouter = ReturnType<typeof createAppRouter>;

/** `to` is the router-space path (basepath stripped), e.g. `/settings/about`. */
export interface NavigationBlockerInfo {
  to: string;
}

/** `true` allows the navigation; `false` or a rejection leaves the URL alone. */
export type NavigationBlocker = (
  info: NavigationBlockerInfo,
) => boolean | Promise<boolean>;

let activeRouter: AppRouter | null = null;

/**
 * Registers one navigation blocker (ui-editor-shell.md 4.7 paths 3/4/5) and
 * returns its disposer. Built on TanStack Router's own blocking surface:
 * `router.history.block({ blockerFn, enableBeforeUnload })`, which is what the
 * framework's `useBlocker` hook wraps; no hook is needed for a module-level
 * guard. It covers `push`/`replace` and the `popstate` branch that browser
 * Back / Forward uses, where a blocked pop is rolled back with `history.go`.
 *
 * `enableBeforeUnload` is false: `editor/unload-guard.ts` owns `beforeunload`,
 * and a second always-on prompt would double-warn.
 */
export function registerNavigationBlocker(blocker: NavigationBlocker): () => void {
  const router = activeRouter;
  if (!router) {
    // No router in this document means no route navigation to guard.
    console.warn("host/router: registerNavigationBlocker ran before a router existed");
    return () => {};
  }
  return router.history.block({
    // `history.block` cancels on a truthy return, so the seam's `true` (may
    // leave) is inverted here. A throwing blocker cancels: fail safe.
    blockerFn: async ({ nextLocation }) => {
      let allowed = false;
      try {
        allowed = await blocker({ to: router.parseLocation(nextLocation).pathname });
      } catch {
        allowed = false;
      }
      return !allowed;
    },
    enableBeforeUnload: false,
  });
}

/**
 * Component adapter for `registerNavigationBlocker`: one registration per
 * mount, and `enabled: false` drops it without unmounting the surface.
 */
export function useNavigationBlocker(blocker: NavigationBlocker, enabled = true): void {
  const latest = useRef(blocker);
  useEffect(() => {
    latest.current = blocker;
  }, [blocker]);
  useEffect(() => {
    if (!enabled) return undefined;
    return registerNavigationBlocker((info) => latest.current(info));
  }, [enabled]);
}

export interface MountedRouter {
  router: AppRouter;
  unmount(): void;
}

/**
 * Builds the router and renders `<RouterProvider>` into `element`. The host
 * provider sits outside the router, the Mantine provider inside the root route,
 * so a route change never remounts the theme pipeline.
 */
export function mountRouter(
  element: Element,
  host: HostContext,
  opts: AppRouterOptions = {},
): MountedRouter {
  const router = createAppRouter(opts);
  const root = createRoot(element);
  root.render(
    <HostContextStore.Provider value={host}>
      <RouterProvider router={router} />
    </HostContextStore.Provider>,
  );
  return {
    router,
    unmount(): void {
      root.unmount();
      router.history.destroy();
      if (activeRouter === router) activeRouter = null;
    },
  };
}
