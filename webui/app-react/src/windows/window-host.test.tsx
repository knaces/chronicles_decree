// @vitest-environment happy-dom
// The window layer renders one `Window` per open key and delegates Esc to the
// overlay stack. happy-dom has no layout, so geometry is a fixed stub supplied
// by the fake manager.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { AppProviders } from "../design/mantine-provider";
import { resetFocusReturn } from "../a11y/focus-return";
import { createRowStore } from "../host/ui-state-row";
import type { RowStore } from "../host/ui-state-row";
import type { UIStateClient } from "../host/ui-state-client";
import { registerSurface } from "../surfaces";
import type { SurfaceKind } from "../surfaces";
import { clearTabGuards, registerDirtyPredicate, setLeaveGuard } from "../shell/tabs/dirty-guard";
import { createTabRegistry } from "../shell/tabs/registry";
import type { TabHost, TabRegistry, TabRegistrySnapshot } from "../shell/tabs/registry";
import { createOverlayStack } from "../shell/overlay-stack";
import { WindowLayer } from "./window-host";
import type { OverlayEntryLike, OverlayStackLike } from "./window-host";
import { documentWindows } from "./document-windows";
import { createWindowManager } from "./window-manager";
import type { WindowManager } from "./window-manager";
import { showWindowLimit } from "./window-limit";
import { frameMinSize } from "./window-surface";

// The layer resolves a key's kind through `src/surfaces`; the seeded table owns
// every production kind, so this file registers only a synthetic one whose floor
// differs from the bundle minimum, which is what `frameMinSize` must prefer.
registerSurface({
  kind: "test-frame" as SurfaceKind,
  title: "Test frame",
  hosts: ["window"],
  defaultHost: "window",
  route: false,
  popout: false,
  instance: "transient",
  transient: true,
  defaultSize: { width: 400, height: 300 },
  minSize: { width: 400, height: 300 },
  transfers: [],
  load: async () => ({ default: () => null }),
});

const EMPTY_SNAPSHOT: TabRegistrySnapshot = {
  rails: {
    left: { order: [], active: null, pinned: [] },
    right: { order: [], active: null, pinned: [] },
  },
  hosts: {},
  visited: [],
};

const TABS = {
  register: () => () => {},
  defs: () => [],
  def: () => undefined,
  snapshot: () => EMPTY_SNAPSHOT,
  subscribe: () => () => {},
  open: () => {},
  activate: () => {},
  close: async () => {},
  move: async () => {},
  isOpen: () => false,
  hasVisited: () => false,
} as unknown as TabRegistry;

function fakeManager(
  initial: string[],
  hostKinds: Record<string, "window" | "popout"> = {},
) {
  let state = {
    open: [...initial],
    host: Object.fromEntries(
      initial.map((key) => [key, hostKinds[key] ?? ("window" as const)]),
    ) as Record<string, "window" | "popout">,
  };
  const listeners = new Set<() => void>();
  const closed: string[] = [];
  // The frame's collapse/expand path re-renders through the snapshot, not a
  // remount; the fake tracks it so focus stability can be asserted.
  let collapsed = false;
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  const manager: WindowManager = {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => state,
    open: () => "opened",
    close: async (key) => {
      closed.push(key);
      state = { open: state.open.filter((entry) => entry !== key), host: {} };
      notify();
    },
    dock: async () => {},
    expand: async (key) => {
      void key;
      collapsed = !collapsed;
      notify();
    },
    popout: () => "opened",
    focusPopout: () => {},
    restore: () => {},
    geometryOf: (key) =>
      state.open.includes(key)
        ? { x: 16, y: 16, width: 400, height: 300, collapsed }
        : undefined,
    setGeometry: () => {},
    boundsChanged: () => {},
    focus: () => {},
    closeAll: () => {},
    dispose: () => {},
  };
  return { manager, closed };
}

function fakeOverlay() {
  const entries = new Map<string, OverlayEntryLike>();
  let next = 0;
  let adds = 0;
  let removes = 0;
  const overlay: OverlayStackLike = {
    push: (entry) => {
      next += 1;
      const id = `entry-${next}`;
      entries.set(id, entry);
      return id;
    },
    remove: (id) => {
      entries.delete(id);
    },
    bind: () => {
      adds += 1;
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        removes += 1;
      };
    },
  };
  return { overlay, entries, adds: () => adds, removes: () => removes };
}

function fakeContext(): { rows: Map<string, RowStore> } {
  return { rows: new Map() };
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

function mount(element: ReactElement): Mounted {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<AppProviders>{element}</AppProviders>);
  });
  return {
    container,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

afterEach(() => {
  resetFocusReturn();
});

describe("WindowLayer", () => {
  it("renders the window-layer surface and one window root per open key", async () => {
    const { manager } = fakeManager(["alpha", "beta"]);
    const { overlay } = fakeOverlay();
    const view = mount(
      <WindowLayer context={fakeContext()} tabs={TABS} manager={manager} overlay={overlay} />,
    );
    await flush();

    expect(view.container.querySelector('[data-ui-surface="window-layer"]')).not.toBeNull();
    expect(view.container.querySelectorAll('[data-ui-surface="window-layer"]')).toHaveLength(1);
    expect(view.container.querySelectorAll('[data-ui-surface="window:alpha"]')).toHaveLength(1);
    expect(view.container.querySelectorAll('[data-ui-surface="window:beta"]')).toHaveLength(1);
    expect(view.container.querySelectorAll('[aria-label="Close window"]')).toHaveLength(2);

    await view.unmount();
    expect(document.querySelector('[data-ui-surface="window-layer"]')).toBeNull();
  });

  it("pushes one Esc entry per window and removes it on unmount", async () => {
    const { manager } = fakeManager(["alpha", "beta"]);
    const { overlay, entries } = fakeOverlay();
    const view = mount(
      <WindowLayer context={fakeContext()} tabs={TABS} manager={manager} overlay={overlay} />,
    );
    await flush();

    expect(entries.size).toBe(2);
    for (const entry of entries.values()) expect(entry.kind).toBe("window");

    await view.unmount();
    expect(entries.size).toBe(0);
  });

  it("binds one Esc listener on mount, disposes on unmount, and drops the entry when the window closes", async () => {
    const { manager } = fakeManager(["alpha"]);
    const { overlay, entries, adds, removes } = fakeOverlay();
    const view = mount(
      <WindowLayer context={fakeContext()} tabs={TABS} manager={manager} overlay={overlay} />,
    );
    await flush();

    // The layer, not the window frame, owns the one document listener.
    expect(adds()).toBe(1);
    expect(removes()).toBe(0);
    expect(entries.size).toBe(1);

    const entry = [...entries.values()][0];
    await act(async () => {
      entry.onEsc?.();
    });
    await flush();

    expect(entries.size).toBe(0);
    expect(removes()).toBe(0);

    await view.unmount();
    expect(removes()).toBe(1);
  });

  it("closes the window from its chrome close button", async () => {
    const { manager, closed } = fakeManager(["alpha"]);
    const { overlay, entries } = fakeOverlay();
    const view = mount(
      <WindowLayer context={fakeContext()} tabs={TABS} manager={manager} overlay={overlay} />,
    );
    await flush();

    const root = view.container.querySelector('[data-ui-surface="window:alpha"]');
    const button = root?.querySelector<HTMLButtonElement>('[aria-label="Close window"]');
    expect(button).not.toBeNull();
    await act(async () => {
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();

    expect(closed).toEqual(["alpha"]);
    expect(entries.size).toBe(0);

    await view.unmount();
  });

  it("closes the window when its Esc entry fires", async () => {
    const { manager, closed } = fakeManager(["alpha"]);
    const { overlay, entries } = fakeOverlay();
    const view = mount(
      <WindowLayer context={fakeContext()} tabs={TABS} manager={manager} overlay={overlay} />,
    );
    await flush();

    const entry = [...entries.values()][0];
    await act(async () => {
      entry.onEsc?.();
    });
    await flush();

    expect(closed).toEqual(["alpha"]);

    await view.unmount();
  });

  it("keeps a window below a dialog that was opened first", async () => {
    const stack = createOverlayStack({ hasOpenMenu: () => false });
    const dialogEsc = vi.fn();
    const { manager, closed } = fakeManager(["alpha"]);
    const dialogId = stack.push({
      kind: "dialog",
      onEsc: () => {
        dialogEsc();
        stack.remove(dialogId);
      },
    });

    const view = mount(
      <WindowLayer context={fakeContext()} tabs={TABS} manager={manager} overlay={stack} />,
    );
    await flush();

    // The window entry was pushed last but ranks below the dialog.
    expect(stack.top()?.kind).toBe("dialog");
    expect(stack.isTop(dialogId)).toBe(true);
    expect(stack.size()).toBe(2);

    await act(async () => {
      expect(stack.handleEscape()).toBe("closed");
    });
    await flush();

    expect(dialogEsc).toHaveBeenCalledTimes(1);
    expect(closed).toEqual([]);
    expect(stack.top()?.kind).toBe("window");

    await view.unmount();
    expect(stack.size()).toBe(0);
  });
});

/** A tab registry that really moves tabs, so dock and restore can succeed. */
function statefulTabs(initialHosts: Record<string, TabHost> = {}) {
  const hosts = new Map<string, TabHost>(Object.entries(initialHosts));
  const calls: string[] = [];
  const snapshot = (): TabRegistrySnapshot => ({ ...EMPTY_SNAPSHOT, hosts: Object.fromEntries(hosts) });
  const tabs = {
    register: () => () => {},
    defs: () => [],
    def: () => undefined,
    snapshot,
    subscribe: () => () => {},
    open: (id: string, host?: TabHost) => {
      calls.push(`open:${id}`);
      if (!hosts.has(id)) hosts.set(id, host ?? "window");
    },
    activate: () => {},
    close: async (id: string) => {
      calls.push(`close:${id}`);
      hosts.delete(id);
    },
    move: async (id: string, host: TabHost) => {
      calls.push(`move:${id}:${host}`);
      hosts.set(id, host);
    },
    isOpen: (id: string) => hosts.has(id),
    hasVisited: () => false,
  } as unknown as TabRegistry;
  return { tabs, hosts, calls };
}

/** The real `windows/registry` row store, with a no-op transport. */
function registryRow(initial: unknown): RowStore {
  const client = {
    get: async () => undefined,
    queue: () => {},
    flush: async () => {},
  } as unknown as UIStateClient;
  const store = createRowStore({ uiId: "ui", namespace: "windows", key: "registry", client });
  store.set(initial);
  return store;
}

const NO_GEOMETRY = { get: () => undefined, load: async () => {}, save: () => {} };
const BOUNDS = { width: 1024, height: 768 };

function managerOver(registry: RowStore, tabs: TabRegistry, onLimit?: (key: string) => void) {
  return createWindowManager({
    registry,
    tabs,
    geometry: NO_GEOMETRY,
    bounds: () => BOUNDS,
    onLimit,
  });
}

describe("WindowLayer surface defs", () => {
  it("titles a window from the surface def when the tab registry has no entry", async () => {
    const { manager } = fakeManager(["party:one"]);
    const view = mount(
      <WindowLayer
        context={fakeContext()}
        tabs={TABS}
        manager={manager}
        overlay={fakeOverlay().overlay}
      />,
    );
    await flush();

    const root = view.container.querySelector<HTMLElement>(
      '[data-ui-surface="window:party:one"]',
    );
    // No tab def is registered, so the def's title stands in for the key.
    expect(root?.getAttribute("role")).toBe("dialog");
    expect(root?.getAttribute("aria-modal")).toBe("false");
    // The accessible name comes from the hidden title span, never a duplicate
    // `aria-label` alongside `aria-labelledby`.
    expect(root?.getAttribute("aria-label")).toBeNull();
    const labelledBy = root?.getAttribute("aria-labelledby") ?? "";
    expect(labelledBy).not.toBe("");
    expect(document.getElementById(labelledBy)?.textContent).toBe("Party");

    await view.unmount();
  });

  it("feeds the def minSize to the frame and falls back to MIN_SIZE", () => {
    expect(frameMinSize("test-frame:one")).toEqual({ width: 400, height: 300 });
    expect(frameMinSize("alpha")).toEqual({ width: 320, height: 240 });
  });

  it("floors the rendered width at min(def width, 92vw)", async () => {
    const { manager } = fakeManager(["alpha", "test-frame:one"]);
    const view = mount(
      <WindowLayer
        context={fakeContext()}
        tabs={TABS}
        manager={manager}
        overlay={fakeOverlay().overlay}
      />,
    );
    await flush();

    const bare = view.container.querySelector<HTMLElement>('[data-ui-surface="window:alpha"]');
    expect(bare?.style.minWidth).toBe("min(320px, 92vw)");
    const def = view.container.querySelector<HTMLElement>(
      '[data-ui-surface="window:test-frame:one"]',
    );
    expect(def?.style.minWidth).toBe("min(400px, 92vw)");

    await view.unmount();
  });
});

describe("WindowLayer focus", () => {
  function trigger(): HTMLButtonElement {
    const element = document.createElement("button");
    element.textContent = "Open party";
    document.body.appendChild(element);
    element.focus();
    return element;
  }

  it("focuses the frame on open and returns focus to the opener on close", async () => {
    const opener = trigger();
    const { manager } = fakeManager(["alpha"]);
    const view = mount(
      <WindowLayer
        context={fakeContext()}
        tabs={TABS}
        manager={manager}
        overlay={fakeOverlay().overlay}
      />,
    );
    await flush();

    const root = view.container.querySelector<HTMLElement>('[data-ui-surface="window:alpha"]');
    expect(root?.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(root);

    await view.unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("keeps focus inside the frame across a collapse/expand repaint", async () => {
    const { manager } = fakeManager(["alpha"]);
    const view = mount(
      <WindowLayer
        context={fakeContext()}
        tabs={TABS}
        manager={manager}
        overlay={fakeOverlay().overlay}
        renderSurface={() => <button data-inner="true">Inside</button>}
      />,
    );
    await flush();

    const inner = view.container.querySelector<HTMLButtonElement>("[data-inner]");
    await act(async () => {
      inner?.focus();
    });
    expect(document.activeElement).toBe(inner);

    await act(async () => {
      await manager.expand("alpha");
    });
    await flush();

    expect(document.activeElement).toBe(inner);
    expect(document.activeElement).not.toBe(document.body);

    await view.unmount();
  });
});

describe("WindowLayer host isolation", () => {
  it("renders only in-app window hosts and never a key handed to a popout", async () => {
    const { manager } = fakeManager(["alpha", "beta"], { beta: "popout" });
    const view = mount(
      <WindowLayer
        context={fakeContext()}
        tabs={TABS}
        manager={manager}
        overlay={fakeOverlay().overlay}
      />,
    );
    await flush();

    expect(view.container.querySelectorAll('[data-ui-surface="window:alpha"]')).toHaveLength(1);
    expect(view.container.querySelectorAll('[data-ui-surface="window:beta"]')).toHaveLength(0);

    await view.unmount();
  });

  it("renders only the pinned popout key even when the shared registry lacks it", async () => {
    const tabs = statefulTabs();
    const manager = managerOver(registryRow({ open: [], host: {} }), tabs.tabs);
    const view = mount(
      <WindowLayer
        context={fakeContext()}
        tabs={tabs.tabs}
        manager={manager}
        overlay={fakeOverlay().overlay}
        onlyKey="party@chat:1"
      />,
    );
    await flush();

    expect(view.container.querySelectorAll('[data-ui-surface="window:party@chat:1"]')).toHaveLength(1);
    expect(view.container.querySelectorAll("[data-ui-surface^='window:']")).toHaveLength(1);

    // A master open window in the same shared row is never rendered by the popout.
    const otherTabs = statefulTabs();
    const otherManager = managerOver(
      registryRow({ open: ["party@chat:2"], host: { "party@chat:2": "window" } }),
      otherTabs.tabs,
    );
    const other = mount(
      <WindowLayer
        context={fakeContext()}
        tabs={otherTabs.tabs}
        manager={otherManager}
        overlay={fakeOverlay().overlay}
        onlyKey="party@chat:1"
      />,
    );
    await flush();
    expect(other.container.querySelectorAll('[data-ui-surface="window:party@chat:1"]')).toHaveLength(1);
    expect(other.container.querySelectorAll('[data-ui-surface="window:party@chat:2"]')).toHaveLength(0);

    await other.unmount();
    await view.unmount();
    manager.dispose();
    otherManager.dispose();
  });

  it("adopts the pinned popout key's tab def through the document port", async () => {
    const client = {
      get: async () => undefined,
      queue: () => {},
      flush: async () => {},
    } as unknown as UIStateClient;
    const railsStore = createRowStore({ uiId: "ui", namespace: "tabs", key: "rails", client });
    const tabs = createTabRegistry({ store: railsStore });
    const manager = managerOver(registryRow({ open: [], host: {} }), tabs);
    const view = mount(
      <WindowLayer
        context={fakeContext()}
        tabs={tabs}
        manager={manager}
        overlay={fakeOverlay().overlay}
        onlyKey="party@chat:1"
      />,
    );
    await flush();

    expect(tabs.def("party@chat:1")?.kind).toBe("party");
    expect(
      view.container.querySelector('[data-ui-surface="window:party@chat:1"]'),
    ).not.toBeNull();

    await view.unmount();
    manager.dispose();
  });

  it("renders no frame for a popout route with no resolvable key", async () => {
    const { manager } = fakeManager(["alpha"]);
    const view = mount(
      <WindowLayer
        context={fakeContext()}
        tabs={TABS}
        manager={manager}
        overlay={fakeOverlay().overlay}
        onlyKey={null}
      />,
    );
    await flush();

    expect(view.container.querySelectorAll("[data-ui-surface^='window:']")).toHaveLength(0);
    await view.unmount();
  });
});

describe("WindowLayer document port", () => {
  it("publishes the effective manager and tab registry and clears on unmount", async () => {
    const { manager } = fakeManager([]);
    const overlay = fakeOverlay();
    const view = mount(
      <WindowLayer
        context={fakeContext()}
        tabs={TABS}
        manager={manager}
        overlay={overlay.overlay}
      />,
    );
    await flush();
    expect(documentWindows()).toEqual({ manager, tabs: TABS });

    await view.unmount();
    expect(documentWindows()).toBeUndefined();
  });
});

describe("WindowLayer window limit", () => {
  it("renders the limit sheet and docks the oldest before opening", async () => {
    const tabs = statefulTabs();
    let manager!: WindowManager;
    const registry = registryRow({ open: [], host: {} });
    manager = createWindowManager({
      registry,
      tabs: tabs.tabs,
      geometry: NO_GEOMETRY,
      bounds: () => BOUNDS,
      onLimit: (key) => showWindowLimit({ manager, key }),
    });
    const view = mount(
      <WindowLayer
        context={fakeContext()}
        tabs={tabs.tabs}
        manager={manager}
        overlay={fakeOverlay().overlay}
      />,
    );
    await flush();

    for (const suffix of ["a", "b", "c", "d", "e"]) {
      await act(async () => {
        manager.open(`party:${suffix}`);
      });
    }
    await flush();
    expect(manager.snapshot().open).toHaveLength(5);

    let result = "";
    await act(async () => {
      result = manager.open("party:f");
    });
    await flush();
    expect(result).toBe("limit");

    const dock = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Dock oldest",
    );
    expect(dock).not.toBeUndefined();
    await act(async () => {
      dock?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();

    // The oldest docked first, then the refused window opened.
    expect(tabs.calls).toContain("move:party:a:right");
    expect(manager.snapshot().open).toContain("party:f");
    expect(manager.snapshot().open).not.toContain("party:a");

    await view.unmount();
  });

  it("offers Replace oldest as the third action", async () => {
    const tabs = statefulTabs();
    let manager!: WindowManager;
    manager = createWindowManager({
      registry: registryRow({ open: [], host: {} }),
      tabs: tabs.tabs,
      geometry: NO_GEOMETRY,
      bounds: () => BOUNDS,
      onLimit: (key) => showWindowLimit({ manager, key }),
    });
    const view = mount(
      <WindowLayer
        context={fakeContext()}
        tabs={tabs.tabs}
        manager={manager}
        overlay={fakeOverlay().overlay}
      />,
    );
    await flush();

    for (const suffix of ["a", "b", "c", "d", "e"]) manager.open(`party:${suffix}`);
    await act(async () => {
      manager.open("party:f");
    });
    await flush();

    const replace = document.querySelector("[data-ui-window-limit-replace]");
    expect(replace).not.toBeNull();
    await act(async () => {
      replace?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();

    expect(tabs.calls).toContain("close:party:a");
    expect(manager.snapshot().open).toContain("party:f");

    await view.unmount();
  });
});

describe("WindowLayer restore", () => {
  it("re-opens the persisted tabs once and reads the row", async () => {
    const tabs = statefulTabs();
    const manager = managerOver(
      registryRow({ open: ["party:one"], host: { "party:one": "window" } }),
      tabs.tabs,
    );
    const view = mount(
      <WindowLayer
        context={fakeContext()}
        tabs={tabs.tabs}
        manager={manager}
        overlay={fakeOverlay().overlay}
        restoreOnMount
      />,
    );
    await flush();

    expect(tabs.calls).toEqual(["open:party:one"]);
    expect(view.container.querySelector('[data-ui-surface="window:party:one"]')).not.toBeNull();

    await view.unmount();
  });

  it("does not restore when the mount does not ask for it", async () => {
    const tabs = statefulTabs();
    const manager = managerOver(
      registryRow({ open: ["party:one"], host: { "party:one": "window" } }),
      tabs.tabs,
    );
    const view = mount(
      <WindowLayer
        context={fakeContext()}
        tabs={tabs.tabs}
        manager={manager}
        overlay={fakeOverlay().overlay}
      />,
    );
    await flush();

    expect(tabs.calls).toEqual([]);

    await view.unmount();
  });

  it("hosts a window when the boot row arrives after mount, then runs the dirty close guard", async () => {
    const KEY = "settings@global";
    const client = {
      get: async () => undefined,
      queue: () => {},
      flush: async () => {},
    } as unknown as UIStateClient;
    const railsStore = createRowStore({ uiId: "ui", namespace: "tabs", key: "rails", client });
    railsStore.set({
      rails: {
        left: { order: [], active: null, pinned: [] },
        right: { order: [], active: null, pinned: [] },
      },
    });
    const tabs = createTabRegistry({ store: railsStore });
    const windows = registryRow({ open: [], host: {} });
    const manager = managerOver(windows, tabs);
    const overlay = fakeOverlay();
    const releaseDirty = registerDirtyPredicate(KEY, () => true);
    let decision: "stay" | "leave" = "stay";
    const guardIds: string[] = [];
    const releaseGuard = setLeaveGuard(async (context) => {
      guardIds.push(context.id);
      return decision;
    });
    let view: Mounted | null = null;
    try {
      view = mount(
        <WindowLayer
          context={fakeContext()}
          tabs={tabs}
          manager={manager}
          overlay={overlay.overlay}
          restoreOnMount
        />,
      );
      await flush();
      // The initial restore saw the empty row; the boot read lands afterwards.
      expect(tabs.snapshot().hosts[KEY]).toBeUndefined();

      await act(async () => {
        windows.set({ open: [KEY], host: { [KEY]: "window" } });
      });
      await flush();
      expect(tabs.snapshot().hosts[KEY]).toBe("window");
      expect(view.container.querySelector(`[data-ui-surface="window:${KEY}"]`)).not.toBeNull();

      const stayEntry = [...overlay.entries.values()][0];
      await act(async () => {
        stayEntry?.onEsc?.();
      });
      await flush();
      expect(guardIds).toEqual([KEY]);
      expect(manager.snapshot().open).toEqual([KEY]);
      expect(tabs.snapshot().hosts[KEY]).toBe("window");
      expect(view.container.querySelector(`[data-ui-surface="window:${KEY}"]`)).not.toBeNull();

      decision = "leave";
      const leaveEntry = [...overlay.entries.values()][0];
      await act(async () => {
        leaveEntry?.onEsc?.();
      });
      await flush();
      expect(guardIds).toEqual([KEY, KEY]);
      expect(manager.snapshot().open).toEqual([]);
      expect(tabs.snapshot().hosts[KEY]).toBeUndefined();
      expect(view.container.querySelector(`[data-ui-surface="window:${KEY}"]`)).toBeNull();
    } finally {
      releaseGuard();
      releaseDirty();
      clearTabGuards(KEY);
      await view?.unmount();
      manager.dispose();
    }
  });
});

