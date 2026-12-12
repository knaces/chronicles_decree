// @vitest-environment happy-dom
// The window layer renders one `Window` per open key and delegates Esc to the
// overlay stack. happy-dom has no layout, so geometry is a fixed stub supplied
// by the fake manager.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { AppProviders } from "../design/mantine-provider";
import type { RowStore } from "../host/ui-state-row";
import type { TabRegistry, TabRegistrySnapshot } from "../shell/tabs/registry";
import { createOverlayStack } from "../shell/overlay-stack";
import { WindowLayer } from "./window-host";
import type { OverlayEntryLike, OverlayStackLike } from "./window-host";
import type { WindowManager } from "./window-manager";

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

function fakeManager(initial: string[]) {
  let state = {
    open: [...initial],
    host: Object.fromEntries(initial.map((key) => [key, "window" as const])),
  };
  const listeners = new Set<() => void>();
  const closed: string[] = [];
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
    expand: async () => {},
    popout: () => "opened",
    focusPopout: () => {},
    restore: () => {},
    geometryOf: (key) =>
      state.open.includes(key)
        ? { x: 16, y: 16, width: 400, height: 300, collapsed: false }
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

describe("WindowLayer", () => {
  it("renders the window-layer surface and one window root per open key", async () => {
    const { manager } = fakeManager(["alpha", "beta"]);
    const { overlay } = fakeOverlay();
    const view = mount(
      <WindowLayer context={fakeContext()} tabs={TABS} manager={manager} overlay={overlay} />,
    );
    await flush();

    expect(view.container.querySelector('[data-ui-surface="window-layer"]')).not.toBeNull();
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
