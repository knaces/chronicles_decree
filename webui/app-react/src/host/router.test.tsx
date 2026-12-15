// @vitest-environment happy-dom
// The router contract (ui-host.md 7, ui-editor-shell.md 4.7/5.3): basepath
// stripping, the five-pattern grammar, the replace-to-`/` edges, and the one
// navigation-blocker seam. TanStack Router only consults blockers when
// `document` exists, so this file needs a DOM; Back / Forward is exercised
// through a stub window because happy-dom's `history.back()` navigates the
// whole frame instead of firing `popstate`.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { createBrowserHistory } from "@tanstack/react-router";
import { bootstrapHost } from "./host-boot";
import type { HostContext } from "./host-boot";
import type { HostSync } from "./sync";
import type { UIStateClient } from "./ui-state-client";
import {
  registerNavigationBlocker,
  routerBasePath,
  mountRouter,
  useNavigationBlocker,
} from "./router";
import { workspaceReturnPath, resetWorkspaceReturnPathForTests } from "./return-path";
import type { AppRouterOptions, MountedRouter } from "./router";
import { normalizeLegacyRoute } from "./url";
import { createThemeEnvelope } from "../design/ui-config";
import { clearTab, peekTab } from "../surfaces/instance-tab";
import { fakeRowStore, fakeRows } from "../test/rows";
import { waitUntil } from "../test/wait-for";

// The popout host and the shell layer resolve kinds through `src/surfaces`, whose
// shipped table (`surfaces/index.ts`) registers every production kind; this file
// adds none. `guided` is the one seeded `route: false` kind, so it pins the
// "programmatic only" answer below.

// `/chat/<id>` now mounts the chat page, which opens the session/turn queries,
// the sync SSE stream, and the job poller. These cases are about the route
// grammar and the shell identity, so the page module is stubbed to its root
// marker: no chat fetch or stream is issued here (the page's own test covers the
// composition and the one-poller rule).
vi.mock("../chat/host/chat-page", () => ({
  ChatPage: ({ chatId }: { chatId: string }) => (
    <div data-ui-surface="chat-page" data-ui-chat-id={chatId} />
  ),
}));

// The shipped library registry is empty until P4B lands its first surface, so
// the route test registers one kind. Only the router's overlay mount is under
// test here; the library page's own behavior is covered beside it.
vi.mock("../library/registry", () => {
  const surfaces = new Map([
    [
      "lorebook",
      {
        id: "lorebook",
        title: "Lorebook",
        render: () => null,
      },
    ],
  ]);
  return {
    LIBRARY_SURFACES: surfaces,
    librarySurfaceFor: (kind: string) => surfaces.get(kind),
    registeredLibraryKinds: () => [...surfaces.keys()],
  };
});

// The settings host resolves its tab from an async read, and the shared
// `waitUntil` budget is 10 s; keep the per-file budget above it.
vi.setConfig({ testTimeout: 20_000 });

const LIMITS = { rowsPerUI: 65536, bytesPerUI: 8 << 20, bytesPerProfile: 64 << 20 };

function flush(times = 3): Promise<void> {
  const run = async (): Promise<void> => {
    for (let index = 0; index < times; index += 1) {
      // eslint-disable-next-line no-await-in-loop
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
  };
  return run();
}

function fakeHost(overrides: Partial<HostContext> = {}): HostContext {
  // The real boot always ships the `theme/active` row; the settings page
  // modules read it (a missing row is a structural error, not a test case).
  const themeStore = fakeRowStore(
    { namespace: "theme", key: "active" },
    createThemeEnvelope(),
    { revision: 1 },
  );
  return {
    uiId: "react",
    client: {} as UIStateClient,
    rows: fakeRows(themeStore),
    sync: { subscribe: () => () => {}, close: () => {} } as unknown as HostSync,
    profileName: "Ann",
    chatId: null,
    read: async () => {},
    ...overrides,
  };
}

/** The same host with one persisted window already open (`party:1`). */
function hostWithWindows(): HostContext {
  const themeStore = fakeRowStore(
    { namespace: "theme", key: "active" },
    createThemeEnvelope(),
    { revision: 1 },
  );
  const windowStore = fakeRowStore(
    { namespace: "windows", key: "registry" },
    { open: ["party:1"], host: { "party:1": "window" } },
  );
  return fakeHost({
    rows: fakeRows(themeStore, windowStore),
    // The geometry port reads rows; a no-op transport keeps the test offline.
    client: { get: async () => undefined } as unknown as UIStateClient,
  });
}

/** A host with the booted `windows/registry` row a direct popout route reads. */
function hostForWindowRoute(
  registry: { open: string[]; host: Record<string, "window" | "popout"> } = { open: [], host: {} },
): HostContext {
  const themeStore = fakeRowStore(
    { namespace: "theme", key: "active" },
    createThemeEnvelope(),
    { revision: 1 },
  );
  const railsStore = fakeRowStore(
    { namespace: "tabs", key: "rails" },
    {
      rails: {
        left: { order: [], active: null, pinned: [] },
        right: { order: [], active: null, pinned: [] },
      },
    },
  );
  const windowStore = fakeRowStore({ namespace: "windows", key: "registry" }, registry);
  return fakeHost({
    rows: fakeRows(themeStore, railsStore, windowStore),
    client: { get: async () => undefined } as unknown as UIStateClient,
  });
}

interface Mounted {
  mounted: MountedRouter;
  container: HTMLDivElement;
}

async function mount(
  url = "/react/",
  opts: AppRouterOptions = { basepath: "/react" },
  host: HostContext = fakeHost(),
): Promise<Mounted> {
  window.history.replaceState(null, "", url);
  const container = document.createElement("div");
  document.body.appendChild(container);
  let mounted!: MountedRouter;
  await act(async () => {
    mounted = mountRouter(container, host, opts);
  });
  await flush();
  return { mounted, container };
}

function shellChatId(container: HTMLElement): string | null {
  return container.querySelector('[data-ui-surface="shell"]')?.getAttribute("data-ui-chat-id") ?? null;
}

function routePath(mounted: Mounted): string {
  return mounted.mounted.router.state.location.pathname;
}

const live: Mounted[] = [];

afterEach(async () => {
  while (live.length > 0) {
    const entry = live.pop();
    if (!entry) continue;
    await act(async () => {
      entry.mounted.unmount();
    });
    entry.container.remove();
  }
  document.body.innerHTML = "";
  window.history.replaceState(null, "", "/");
  for (const key of ["chat-settings@chat:1", "chat-settings@chat:abc"]) clearTab(key);
});

beforeEach(() => {
  vi.restoreAllMocks();
  // The remembered workspace route is per-document module state; a route gate
  // reads it to keep the chat, so each case starts from the landing route.
  resetWorkspaceReturnPathForTests();
});

async function mountTracked(url?: string, opts?: AppRouterOptions, host?: HostContext): Promise<Mounted> {
  const entry = await mount(url, opts, host);
  live.push(entry);
  return entry;
}

describe("routerBasePath", () => {
  it("strips the trailing slash of the build base", () => {
    expect(routerBasePath("/react/")).toBe("/react");
    expect(routerBasePath("/react")).toBe("/react");
    expect(routerBasePath("/")).toBe("/");
    expect(routerBasePath("")).toBe("/");
    expect(routerBasePath(undefined)).toBe("/");
    expect(routerBasePath("/deep/ui/")).toBe("/deep/ui");
  });
});

describe("route grammar", () => {
  it("renders the shell on the landing route", async () => {
    const entry = await mountTracked("/react/", { basepath: routerBasePath("/react/") });
    expect(routePath(entry)).toBe("/");
    expect(entry.container.querySelector('[data-ui-surface="shell"]')).not.toBeNull();
    expect(shellChatId(entry.container)).toBeNull();
  });

  it("matches the basepath with and without its trailing slash", async () => {
    const withSlash = await mountTracked("/react/");
    expect(withSlash.container.querySelector('[data-ui-surface="shell"]')).not.toBeNull();
    const withoutSlash = await mountTracked("/react");
    expect(withoutSlash.container.querySelector('[data-ui-surface="shell"]')).not.toBeNull();
  });

  it("resolves the chat id into the shell", async () => {
    const entry = await mountTracked("/react/chat/5");
    expect(routePath(entry)).toBe("/chat/5");
    expect(shellChatId(entry.container)).toBe("5");
    // Phase 2c: the route body paints inside the shell's centre slot, not as a
    // sibling of the shell.
    const page = entry.container.querySelector('[data-ui-surface="chat-page"]');
    expect(page).not.toBeNull();
    expect(entry.container.querySelector('[data-ui-surface="shell"]')?.contains(page)).toBe(true);
  });

  it("decodes an encoded chat id before validating it", async () => {
    const entry = await mountTracked("/react/chat/a%2Db");
    expect(routePath(entry)).toBe("/chat/a-b");
    expect(shellChatId(entry.container)).toBe("a-b");
  });

  it("keeps the route but drops an id the boot grammar rejects", async () => {
    const entry = await mountTracked("/react/chat/bad%20id");
    expect(routePath(entry)).toBe("/chat/bad id");
    // Same answer bootstrapHost gives: the path matches, the id is not a chat.
    expect(shellChatId(entry.container)).toBeNull();
  });

  it("renders the window layer on a popout path and no shell", async () => {
    const entry = await mountTracked("/react/window/party");
    expect(routePath(entry)).toBe("/window/party");
    expect(entry.container.querySelector('[data-ui-surface="window-layer"]')).not.toBeNull();
    expect(entry.container.querySelector('[data-ui-surface="shell"]')).toBeNull();
  });

  it("renders the unavailable body for an unregistered popout kind, never a redirect", async () => {
    const entry = await mountTracked("/react/window/nope");
    await flush();
    expect(routePath(entry)).toBe("/window/nope");
    expect(window.location.pathname).toBe("/react/window/nope");
    expect(entry.container.querySelector('[data-ui-surface="window-unavailable"]')).not.toBeNull();
    expect(entry.container.querySelector('[data-ui-surface="window-layer"]')).toBeNull();
    expect(entry.container.querySelector('[data-ui-surface="shell"]')).toBeNull();
  });

  it("keeps a programmatic-only kind off every URL", async () => {
    // `guided` is seeded with `route: false` (ui-remaining-surfaces.md 5.1): its
    // launcher opens it with a tab def, so a deep link must not mount a body.
    const entry = await mountTracked("/react/window/guided");
    await flush();
    expect(routePath(entry)).toBe("/window/guided");
    expect(entry.container.querySelector('[data-ui-surface="window-unavailable"]')).not.toBeNull();
    expect(entry.container.querySelector('[data-ui-surface="window-layer"]')).toBeNull();
  });

  it("seeds the window key from /window/<kind> and renders that surface directly", async () => {
    const entry = await mountTracked(
      "/react/window/history?chat=1",
      undefined,
      hostForWindowRoute(),
    );
    expect(routePath(entry)).toBe("/window/history");
    expect(
      entry.container.querySelector('[data-ui-surface="window:history@chat:1"]'),
    ).not.toBeNull();
    expect(entry.container.querySelectorAll("[data-ui-surface^='window:']")).toHaveLength(1);
  });

  it("seeds a turn-detail key with and without its turn param", async () => {
    const withTurn = await mountTracked(
      "/react/window/turn-detail?chat=1&turn=3",
      undefined,
      hostForWindowRoute(),
    );
    expect(
      withTurn.container.querySelector('[data-ui-surface="window:turn-detail@chat:1#turn:3"]'),
    ).not.toBeNull();

    const withoutTurn = await mountTracked(
      "/react/window/turn-detail?chat=1",
      undefined,
      hostForWindowRoute(),
    );
    expect(
      withoutTurn.container.querySelector('[data-ui-surface="window:turn-detail@chat:1"]'),
    ).not.toBeNull();
    await waitUntil(
      () => withoutTurn.container.querySelector('[data-ui-surface="turn-detail"]') !== null,
    );
    expect(withoutTurn.container.textContent ?? "").toContain("No turn selected");
  });

  it("seeds a global settings key and the chat-settings tab from the route", async () => {
    const settings = await mountTracked(
      "/react/window/settings?tab=profile",
      undefined,
      hostForWindowRoute(),
    );
    expect(
      settings.container.querySelector('[data-ui-surface="window:settings@global"]'),
    ).not.toBeNull();

    const chatSettings = await mountTracked(
      "/react/window/chat-settings?chat=1&tab=regex",
      undefined,
      hostForWindowRoute(),
    );
    expect(
      chatSettings.container.querySelector('[data-ui-surface="window:chat-settings@chat:1"]'),
    ).not.toBeNull();
    expect(peekTab("chat-settings@chat:1")).toBe("regex");

    await mountTracked(
      "/react/window/chat-settings?chat=1&tab=bogus",
      undefined,
      hostForWindowRoute(),
    );
    expect(peekTab("chat-settings@chat:1")).toBe("general");
  });

  it("renders only its own route key, never an in-app window from the shared row", async () => {
    const entry = await mountTracked(
      "/react/window/history?chat=1",
      undefined,
      hostForWindowRoute({ open: ["party@chat:1"], host: { "party@chat:1": "window" } }),
    );
    expect(
      entry.container.querySelector('[data-ui-surface="window:history@chat:1"]'),
    ).not.toBeNull();
    expect(
      entry.container.querySelector('[data-ui-surface="window:party@chat:1"]'),
    ).toBeNull();
  });

  it("keeps the same shell node across chat -> settings -> chat", async () => {
    const entry = await mountTracked("/react/chat/5");
    const shell = entry.container.querySelector('[data-ui-surface="shell"]');
    expect(shell).not.toBeNull();
    const frame = entry.container.querySelector('[data-ui-surface="shell-frame"]');
    expect(frame?.contains(shell)).toBe(true);

    // The settings route overlays the shell with the real page host; the
    // workspace node must survive the trip.
    await act(async () => {
      void entry.mounted.router.navigate({ to: "/settings/chat-config" });
    });
    await flush();
    expect(entry.container.querySelector('[data-ui-surface="shell"]')).toBe(shell);
    expect(workspaceReturnPath().startsWith("/settings")).toBe(false);

    await act(async () => {
      void entry.mounted.router.navigate({ to: "/chat/7" });
    });
    await flush();
    expect(entry.container.querySelector('[data-ui-surface="shell"]')).toBe(shell);
    expect(shellChatId(entry.container)).toBe("7");
  });

  it("keeps one window layer and one open window across host navigation", async () => {
    const entry = await mountTracked("/react/", { basepath: "/react" }, hostWithWindows());
    const layer = entry.container.querySelector('[data-ui-surface="window-layer"]');
    expect(layer).not.toBeNull();
    expect(entry.container.querySelectorAll('[data-ui-surface="window-layer"]')).toHaveLength(1);
    expect(entry.container.querySelector('[data-ui-surface="window:party:1"]')).not.toBeNull();

    // Route bodies are lazy: each navigation waits for the body it now owns, so
    // the window-layer assertion is not racing the chunk load.
    const steps = [
      { to: "/settings/chat-config", ready: '[data-ui-nav-item="chat-config"]' },
      { to: "/library/lorebook", ready: "[data-ui-editor-root]" },
      { to: "/", ready: '[data-ui-surface="shell"]' },
    ] as const;
    for (const step of steps) {
      // eslint-disable-next-line no-await-in-loop
      await act(async () => {
        void entry.mounted.router.navigate({ to: step.to });
      });
      // eslint-disable-next-line no-await-in-loop
      await waitUntil(() => entry.container.querySelector(step.ready) !== null);
      expect(entry.container.querySelectorAll('[data-ui-surface="window-layer"]')).toHaveLength(1);
      expect(entry.container.querySelector('[data-ui-surface="window:party:1"]')).not.toBeNull();
    }

    // The layer is one node for the document's life, not a per-route remount.
    expect(entry.container.querySelector('[data-ui-surface="window-layer"]')).toBe(layer);
  });
});

describe("settings and library edges", () => {
  /** The first registered, ungated, non-admin row: the redirect target (5.2). */
  const FIRST_VISIBLE = "/react/settings/chat-config";

  /**
   * Mounts `url` and waits for the host to settle on `target`. The tab is
   * resolved from an async auth read, so the URL right after mount is the
   * request, never the answer.
   */
  const settledOn = async (url: string, target: string): Promise<Mounted> => {
    const entry = await mountTracked(url);
    await waitUntil(() => window.location.pathname === target);
    expect(window.location.pathname).toBe(target);
    expect(routePath(entry)).toBe(target.slice("/react".length));
    expect(entry.container.querySelector('[data-ui-surface="shell"]')).not.toBeNull();
    // No error copy: a failed optional read never becomes a page.
    expect(entry.container.textContent ?? "").not.toMatch(
      /not found|unknown|forbidden|unavailable/i,
    );
    return entry;
  };

  /** The nav is the page host's own statement of what exists this session. */
  const navReady = (entry: Mounted): Promise<void> =>
    waitUntil(() => entry.container.querySelector('[data-ui-nav-item="chat-config"]') !== null);

  it("replaces an unknown settings tab to the landing route", async () => {
    await settledOn("/react/settings/bogus", "/react/");
  });

  it("sends a gated settings tab to the first visible page", async () => {
    const entry = await settledOn("/react/settings/compression-server", FIRST_VISIBLE);
    expect(entry.container.querySelector('[data-ui-surface="settings-page"]')).not.toBeNull();
    await navReady(entry);
    // A gated row is absent, so the redirect never names it.
    expect(entry.container.querySelector('[data-ui-nav-item="compression-server"]')).toBeNull();
  });

  it("sends an admin settings tab for a non-admin to the first visible page", async () => {
    const entry = await settledOn("/react/settings/system", FIRST_VISIBLE);
    await navReady(entry);
    // The auth read failed, so the role is absent: fail closed on every admin row.
    expect(entry.container.querySelector('[data-ui-nav-item="system"]')).toBeNull();
    expect(entry.container.querySelector('[data-ui-nav-item="backup"]')).toBeNull();
  });

  it("keeps a visible settings tab and paints it above the live shell", async () => {
    const entry = await settledOn(FIRST_VISIBLE, FIRST_VISIBLE);
    await navReady(entry);
    expect(entry.container.querySelector('[data-ui-surface="settings-page"]')).not.toBeNull();
    expect(entry.container.querySelector('[data-ui-surface="shell"]')).not.toBeNull();
    expect(entry.container.querySelector('[data-ui-nav-item="chat-config"]')).not.toBeNull();
  });

  it("replaces with replaceState, never pushState", async () => {
    const push = vi.spyOn(window.history, "pushState");
    const replace = vi.spyOn(window.history, "replaceState");
    await settledOn("/react/settings/bogus", "/react/");
    expect(replace.mock.calls.some((call) => call[2] === "/react/")).toBe(true);
    expect(push.mock.calls.some((call) => call[2] === "/react/")).toBe(false);
  });

  it("keeps the chat a refused gate was carrying", async () => {
    // R2.2: an unknown tab or kind never loses an existing chat.
    await settledOn("/react/settings/bogus?chat=5", "/react/chat/5");
    await settledOn("/react/library/nope?chat=6", "/react/chat/6");
  });

  it("returns a refused gate to the chat the workspace was on", async () => {
    const entry = await mountTracked("/react/chat/7");
    expect(shellChatId(entry.container)).toBe("7");
    await act(async () => {
      void entry.mounted.router.navigate({ to: "/settings/bogus" });
    });
    await flush();
    expect(window.location.pathname).toBe("/react/chat/7");
    expect(routePath(entry)).toBe("/chat/7");
    expect(shellChatId(entry.container)).toBe("7");
  });

  it("replaces an unregistered library kind to the landing route", async () => {
    await settledOn("/react/library/lore", "/react/");
  });
});

describe("library overlay", () => {
  /** The same wait rule the settings cases use: the host resolves from a read. */
  const settleOn = async (url: string, target: string): Promise<Mounted> => {
    const entry = await mountTracked(url);
    await waitUntil(() => window.location.pathname === target);
    expect(window.location.pathname).toBe(target);
    expect(routePath(entry)).toBe(target.slice("/react".length));
    return entry;
  };

  it("mounts the library page above the live shell for a registered kind", async () => {
    const entry = await mountTracked("/react/library/lorebook");
    await waitUntil(() => entry.container.querySelector("[data-ui-editor-root]") !== null);

    expect(routePath(entry)).toBe("/library/lorebook");
    expect(window.location.pathname).toBe("/react/library/lorebook");
    expect(entry.container.querySelector('[data-ui-surface="library-page"]')).not.toBeNull();
    expect(entry.container.querySelector('[data-ui-surface="shell"]')).not.toBeNull();
    // A library route is an overlay sibling, never the remembered workspace.
    expect(workspaceReturnPath().startsWith("/library")).toBe(false);
  });

  it("replaces an unknown library kind with the landing route", async () => {
    await settleOn("/react/library/nope", "/react/");
  });
});

describe("navigation blockers", () => {
  it("keeps the url and the rendered route when a blocker answers false", async () => {
    const entry = await mountTracked("/react/chat/5");
    const blocker = vi.fn(() => false);
    const release = registerNavigationBlocker(blocker);

    void entry.mounted.router.navigate({ to: "/chat/7" });
    await flush();

    expect(blocker).toHaveBeenCalledWith({ to: "/chat/7" });
    expect(window.location.pathname).toBe("/react/chat/5");
    expect(routePath(entry)).toBe("/chat/5");
    expect(shellChatId(entry.container)).toBe("5");
    release();
  });

  it("navigates when a blocker answers true", async () => {
    const entry = await mountTracked("/react/chat/5");
    const release = registerNavigationBlocker(() => true);

    void entry.mounted.router.navigate({ to: "/chat/7" });
    await flush();

    expect(window.location.pathname).toBe("/react/chat/7");
    expect(routePath(entry)).toBe("/chat/7");
    expect(shellChatId(entry.container)).toBe("7");
    release();
  });

  it("treats a rejecting blocker as a refusal", async () => {
    const entry = await mountTracked("/react/chat/5");
    const release = registerNavigationBlocker(() => Promise.reject(new Error("sheet failed")));

    void entry.mounted.router.navigate({ to: "/chat/7" });
    await flush();

    expect(window.location.pathname).toBe("/react/chat/5");
    expect(shellChatId(entry.container)).toBe("5");
    release();
  });

  it("stops blocking once its disposer runs", async () => {
    const entry = await mountTracked("/react/chat/5");
    const blocker = vi.fn(() => false);
    const release = registerNavigationBlocker(blocker);
    release();

    void entry.mounted.router.navigate({ to: "/chat/7" });
    await flush();

    expect(blocker).not.toHaveBeenCalled();
    expect(routePath(entry)).toBe("/chat/7");
  });

  it("runs the blocker on the popstate path that browser Back uses", async () => {
    const win = fakeWindow("/react/chat/5");
    const entry = await mountTracked("/react/chat/5", {
      basepath: "/react",
      history: createBrowserHistory({ window: win }),
    });

    void entry.mounted.router.navigate({ to: "/chat/7" });
    await flush();
    expect(win.location.pathname).toBe("/react/chat/7");

    const blocker = vi.fn(() => false);
    const release = registerNavigationBlocker(blocker);
    win.pop(-1);
    await flush();

    // Blocked: the pop is rolled back with `history.go` and the route holds.
    expect(blocker).toHaveBeenCalledWith({ to: "/chat/5" });
    expect(win.goCalls).toContain(1);
    expect(win.location.pathname).toBe("/react/chat/7");
    expect(routePath(entry)).toBe("/chat/7");
    expect(shellChatId(entry.container)).toBe("7");
    release();

    win.pop(-1);
    await flush();
    expect(win.location.pathname).toBe("/react/chat/5");
    expect(routePath(entry)).toBe("/chat/5");
    expect(shellChatId(entry.container)).toBe("5");
  });

  it("warns and installs nothing when no router exists yet", async () => {
    const entry = await mountTracked("/react/");
    await act(async () => {
      entry.mounted.unmount();
    });
    live.length = 0;
    entry.container.remove();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(registerNavigationBlocker(() => false)()).toBeUndefined();
    expect(warn).toHaveBeenCalled();
  });

  it("registers for a component lifetime through useNavigationBlocker", async () => {
    const entry = await mountTracked("/react/chat/5");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const probe = createRoot(container);

    function BlockerProbe(): ReactElement | null {
      useNavigationBlocker(() => false);
      return null;
    }

    await act(async () => {
      probe.render(<BlockerProbe />);
    });
    await flush();

    void entry.mounted.router.navigate({ to: "/chat/7" });
    await flush();
    expect(routePath(entry)).toBe("/chat/5");

    await act(async () => {
      probe.unmount();
    });
    void entry.mounted.router.navigate({ to: "/chat/7" });
    await flush();
    expect(routePath(entry)).toBe("/chat/7");
    container.remove();
  });
});

describe("legacy normalization", () => {
  function bootFetch() {
    return async (url: string) => {
      if (url === "/user") {
        return { ok: true, status: 200, json: async () => ({ name: "Ann" }) };
      }
      if (url === "/ui-state/read") {
        return { ok: true, status: 200, json: async () => ({ ui: "react", limits: LIMITS, rows: [] }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };
  }

  it("normalizes once before the first render, not once per mount", async () => {
    window.history.replaceState(null, "", "/react/?chat=5&debug=1");
    const replaceState = vi.spyOn(window.history, "replaceState");
    const root = document.createElement("div");
    root.id = "root";
    document.body.appendChild(root);

    let mounted: MountedRouter | null = null;
    await act(async () => {
      await bootstrapHost({
        baseUrl: "/react/",
        href: window.location.href,
        fetch: bootFetch(),
        document,
        history: window.history,
        mount: (context) => {
          mounted = mountRouter(root, context, { basepath: routerBasePath("/react/") });
        },
      });
    });
    await flush();
    const entry = { mounted: mounted as unknown as MountedRouter, container: root };
    live.push(entry);

    // One replace with no state (the normalizer), not one per render.
    const normalized = replaceState.mock.calls.filter(
      (call) => call[0] === null && typeof call[2] === "string",
    );
    expect(normalized).toHaveLength(1);
    expect(normalized[0][2]).toBe("/react/chat/5?debug=1");

    expect(window.location.pathname).toBe("/react/chat/5");
    expect(window.location.search).toBe("?debug=1");
    expect(shellChatId(root)).toBe("5");
    // A second pass is a no-op, which is why the boot call is the only one.
    expect(normalizeLegacyRoute(new URL(window.location.href), "react")).toBeNull();
  });
});

interface FakeBrowserWindow {
  location: { pathname: string; search: string; hash: string; href: string };
  history: {
    state: unknown;
    length: number;
    pushState(state: unknown, unused: string, url?: string): void;
    replaceState(state: unknown, unused: string, url?: string): void;
    back(): void;
    forward(): void;
    go(delta: number): void;
  };
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
  document: { baseURI: string };
  goCalls: number[];
  pop(delta: number): void;
}

/**
 * The browser-history surface `createBrowserHistory` touches, with a `pop`
 * helper that fires the real `popstate` listener. `go` restores the index the
 * way a browser rolls back a blocked pop.
 */
function fakeWindow(startPath: string): FakeBrowserWindow {
  const origin = "http://localhost";
  const entries: { href: string; state: unknown }[] = [
    { href: `${origin}${startPath}`, state: { __TSR_index: 0 } },
  ];
  let index = 0;
  const listeners = new Map<string, Set<() => void>>();
  const goCalls: number[] = [];
  const current = (): string => entries[index]?.href ?? `${origin}/`;
  const resolve = (url?: string): string => (url ? `${origin}${url}` : current());

  const win = {
    location: {
      get pathname(): string {
        return new URL(current()).pathname;
      },
      get search(): string {
        return new URL(current()).search;
      },
      get hash(): string {
        return new URL(current()).hash;
      },
      get href(): string {
        return current();
      },
    },
    history: {
      get state(): unknown {
        return entries[index]?.state;
      },
      get length(): number {
        return entries.length;
      },
      pushState(state: unknown, _unused: string, url?: string): void {
        entries.length = index + 1;
        entries.push({ href: resolve(url), state });
        index = entries.length - 1;
      },
      replaceState(state: unknown, _unused: string, url?: string): void {
        entries[index] = { href: resolve(url), state };
      },
      back(): void {},
      forward(): void {},
      go(delta: number): void {
        goCalls.push(delta);
        index = Math.min(Math.max(index + delta, 0), entries.length - 1);
        // A real browser fires another popstate after `go`, which the blocked
        // pop's `ignoreNextPop` flag consumes.
        queueMicrotask(() => {
          for (const listener of [...(listeners.get("popstate") ?? [])]) void listener();
        });
      },
    },
    addEventListener(type: string, fn: () => void): void {
      const set = listeners.get(type) ?? new Set<() => void>();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type: string, fn: () => void): void {
      listeners.get(type)?.delete(fn);
    },
    document: { baseURI: `${origin}/` },
    goCalls,
    pop(delta: number): void {
      index = Math.min(Math.max(index + delta, 0), entries.length - 1);
      for (const listener of [...(listeners.get("popstate") ?? [])]) void listener();
    },
  };

  return win as unknown as FakeBrowserWindow;
}
