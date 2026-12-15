// @vitest-environment happy-dom
// The shell composes landed modules; these tests assert the surface hooks, the
// ladder, the restore/mirror path, zero-write defaults, tab hosting, and the
// required toolbar group. happy-dom reports clientWidth 0 (no layout), so the
// ladder falls back to `window.innerWidth` exactly like a detached popout.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import { createRowStore } from "../host/ui-state-row";
import type { QueuedWrite, Row, RowAddress, UIStateClient, WriteSink } from "../host/ui-state-client";
import { AppProviders } from "../design/mantine-provider";
import { fakeContext, fakeRowStore, memoryStorage } from "../test/rows";
import { surfaceHarness } from "../test/surfaces";
import { AppShell } from "./app-shell";
import type { ShellContext } from "./app-shell";
import type { ToolbarItem } from "./overflow-toolbar";
import { createTabRegistry } from "./tabs/registry";
import type { TabRegistry } from "./tabs/registry";

function setViewport(width: number): void {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true });
}

function fakeClient(): {
  client: UIStateClient;
  queued: Array<{ address: RowAddress; write: QueuedWrite; sink: WriteSink }>;
} {
  const queued: Array<{ address: RowAddress; write: QueuedWrite; sink: WriteSink }> = [];
  const client = {
    queue(address: RowAddress, write: QueuedWrite, sink: WriteSink): void {
      queued.push({ address, write, sink });
    },
    async flush(): Promise<void> {},
  };
  return { client: client as unknown as UIStateClient, queued };
}

function layoutRow(value: unknown, revision: number): Row {
  return {
    namespace: "layout",
    key: "shell",
    scope: "ui",
    revision,
    schemaVersion: 1,
    updatedAt: 100,
    bytes: 2,
    value,
  };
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

async function mount(
  context: ShellContext,
  options: {
    registry?: TabRegistry;
    actions?: ToolbarItem[];
    center?: ReactNode;
  } = {},
): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const tree: ReactElement = (
    <AppProviders>
      <AppShell
        context={context}
        registry={options.registry}
        actions={options.actions}
        center={options.center}
      />
    </AppProviders>
  );
  await act(async () => {
    root.render(tree);
  });
  await flush();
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

function layoutStore(value?: unknown) {
  const { client, queued } = fakeClient();
  const store = createRowStore({
    uiId: "react",
    namespace: "layout",
    key: "shell",
    client,
    storage: memoryStorage(),
  });
  if (value !== undefined) store.applyRemote(layoutRow(value, 1));
  return { store, queued };
}

function railsStore() {
  const { client, queued } = fakeClient();
  const store = createRowStore({
    uiId: "react",
    namespace: "tabs",
    key: "rails",
    client,
    storage: memoryStorage(),
  });
  return { store, queued };
}

function shellRoot(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-ui-surface="shell"]');
}

describe("AppShell", () => {
  it("renders the shell hooks with both rail panels inside one split workspace", async () => {
    setViewport(1280);
    const { store } = layoutStore();
    const view = await mount(fakeContext(store));
    try {
      expect(shellRoot(view.container)).not.toBeNull();
      expect(view.container.querySelector('[data-ui-ready="surface"]')).not.toBeNull();
      const splits = view.container.querySelectorAll<HTMLElement>(
        '[data-ui-surface="split-workspace"]',
      );
      expect(splits).toHaveLength(1);
      expect(splits[0].querySelector('[data-ui-surface="rail-left"]')).not.toBeNull();
      expect(splits[0].querySelector('[data-ui-surface="rail-right"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("maps the container width to the five classes and draws no splitter under overlay", async () => {
    const cases: Array<[number, string]> = [
      [960, "compact"],
      [1080, "laptop"],
      [1280, "wide"],
      [1440, "xl"],
      [900, "overlay"],
    ];
    for (const [width, expected] of cases) {
      setViewport(width);
      const { store } = layoutStore();
      const view = await mount(fakeContext(store));
      try {
        expect(shellRoot(view.container)?.dataset.shellClass).toBe(expected);
        expect(document.documentElement.dataset.shellClass).toBe(expected);
        const separators = view.container.querySelectorAll('[role="separator"]');
        if (expected === "overlay") expect(separators).toHaveLength(0);
        else expect(separators.length).toBeGreaterThan(0);
      } finally {
        await view.unmount();
      }
    }
  });

  it("restores the class layout and mirrors a remote write without a local write", async () => {
    setViewport(1280);
    const { store, queued } = layoutStore({ wide: { left: 300, right: 320 } });
    const view = await mount({ rows: fakeContext(store).rows });
    try {
      const split = view.container.querySelector<HTMLElement>(
        '[data-ui-surface="split-workspace"]',
      );
      // centerWidth: 1280 - 300 - 320 - 16.
      expect(split?.dataset.splitLeft).toBe("300");
      expect(split?.dataset.splitRight).toBe("320");
      expect(split?.dataset.splitCenter).toBe("644");

      // The second-window UI_STATE_CHANGED path: a remote row replaces the
      // value and the shell re-reads it, never writing back.
      await act(async () => {
        store.applyRemote(layoutRow({ wide: { left: 260, right: 300 } }, 2));
      });
      expect(split?.dataset.splitLeft).toBe("260");
      expect(split?.dataset.splitRight).toBe("300");
      expect(split?.dataset.splitCenter).toBe("704");
      expect(queued).toHaveLength(0);
    } finally {
      await view.unmount();
    }
  });

  it("writes nothing when the layout row is missing", async () => {
    setViewport(1280);
    const store = fakeRowStore({ namespace: "layout", key: "shell" }, undefined);
    const view = await mount(fakeContext(store));
    try {
      expect(store.patch).not.toHaveBeenCalled();
      expect(store.set).not.toHaveBeenCalled();
      expect(store.flush).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });

  it("writes nothing when only the rails row exists", async () => {
    setViewport(1280);
    const { store, queued } = railsStore();
    const view = await mount(fakeContext(store));
    try {
      expect(shellRoot(view.container)).not.toBeNull();
      expect(queued).toHaveLength(0);
    } finally {
      await view.unmount();
    }
  });

  it("hosts rail tabs through the shell with one host and keep-alive panels", async () => {
    setViewport(1440);
    const { store } = railsStore();
    const registry = createTabRegistry({ store });
    registry.register({
      id: "a",
      kind: "test",
      title: "A",
      render: () => <span data-marker="a">A body</span>,
      defaultHost: "left",
    });
    registry.register({
      id: "b",
      kind: "test",
      title: "B",
      render: () => <span data-marker="b">B body</span>,
      defaultHost: "left",
    });
    const view = await mount({ rows: fakeContext(store).rows }, { registry });
    try {
      await act(async () => {
        registry.open("a");
      });
      expect(registry.hasVisited("a")).toBe(true);
      expect(registry.snapshot().hosts.a).toBe("left");

      await act(async () => {
        registry.open("b");
      });
      await act(async () => {
        registry.activate("b");
      });
      expect(view.container.querySelector('[data-marker="b"]')).not.toBeNull();
      const panelA = view.container
        .querySelector('[data-marker="a"]')
        ?.closest<HTMLElement>('[role="tabpanel"]');
      expect(panelA).not.toBeNull();
      expect(panelA?.style.display).toBe("none");
      expect(registry.hasVisited("a")).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it("fills the shell frame as a bounded column so the centre pane owns scrolling", async () => {
    setViewport(1280);
    const { store } = layoutStore();
    const view = await mount(fakeContext(store), { center: <div data-marker="centre" /> });
    try {
      const root = shellRoot(view.container);
      expect(root?.style.display).toBe("flex");
      expect(root?.style.flexDirection).toBe("column");
      expect(root?.style.flex).toMatch(/^1(\s|$)/);
      expect(root?.style.minWidth).toMatch(/^0(px)?$/);
      expect(root?.style.height).toBe("100%");

      const main = view.container.querySelector<HTMLElement>("main");
      expect(main?.style.display).toBe("flex");
      expect(main?.style.flexDirection).toBe("column");
      expect(main?.style.flex).toMatch(/^1(\s|$)/);
      expect(main?.style.minHeight).toMatch(/^0(px)?$/);

      const centre = view.container.querySelector<HTMLElement>('[data-marker="centre"]')
        ?.parentElement;
      expect(centre?.style.display).toBe("flex");
      expect(centre?.style.flexDirection).toBe("column");
      expect(centre?.style.flex).toMatch(/^1(\s|$)/);
      expect(centre?.style.width).toBe("100%");
      expect(centre?.style.height).toBe("100%");
      expect(centre?.style.minWidth).toMatch(/^0(px)?$/);
      expect(centre?.style.minHeight).toMatch(/^0(px)?$/);
    } finally {
      await view.unmount();
    }
  });

  it("pins both rail toggles in the required toolbar group", async () => {
    setViewport(1280);
    const { store } = layoutStore();
    const view = await mount(fakeContext(store));
    try {
      const required = view.container.querySelector('[data-toolbar-group="required"]');
      expect(required).not.toBeNull();
      expect(required?.querySelectorAll("button")).toHaveLength(2);
      expect(view.container.querySelector('[data-toolbar-group="overflow"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("renders a route action beside the rail toggles and runs it once", async () => {
    setViewport(1280);
    const { store } = layoutStore();
    const onSelect = vi.fn();
    const actions: ToolbarItem[] = [
      {
        id: "surface.chat-settings",
        tier: 1,
        icon: <span data-marker="settings-icon" />,
        label: "Chat settings",
        onSelect,
      },
    ];
    const view = await mount(fakeContext(store), { actions });
    try {
      // The rail toggles stay the only hard-pinned entries; the route action rides
      // the same toolbar's overflow group instead of a second bar.
      const required = view.container.querySelector('[data-toolbar-group="required"]');
      expect(required?.querySelectorAll("button")).toHaveLength(2);
      expect(view.container.querySelectorAll('[role="toolbar"]')).toHaveLength(1);
      const overflow = view.container.querySelector('[data-toolbar-group="overflow"]');
      expect(overflow).not.toBeNull();

      const item = overflow?.querySelector<HTMLElement>('button[aria-label="Chat settings"]');
      expect(item).not.toBeNull();
      await act(async () => {
        item?.click();
      });
      await flush();
      expect(onSelect).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });

  it("keeps the shell-only toolbar unchanged with no actions", async () => {
    setViewport(1280);
    const { store } = layoutStore();
    const view = await mount(fakeContext(store), { actions: [] });
    try {
      expect(view.container.querySelector('[data-toolbar-group="required"]')).not.toBeNull();
      expect(view.container.querySelector('[data-toolbar-group="overflow"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("mounts exactly one document keydown listener and removes it on unmount", async () => {
    const add = vi.spyOn(document, "addEventListener");
    const remove = vi.spyOn(document, "removeEventListener");
    const { store } = layoutStore();
    const view = await mount(fakeContext(store));
    const addedKeydown = add.mock.calls.filter(([type]) => type === "keydown");
    expect(addedKeydown).toHaveLength(1);
    const listener = addedKeydown[0][1];

    await view.unmount();
    const removedKeydown = remove.mock.calls.filter(
      ([type, fn]) => type === "keydown" && fn === listener,
    );
    expect(removedKeydown).toHaveLength(1);

    add.mockRestore();
    remove.mockRestore();
  });

  it("mounts the two skip links before the header only on a chat centre", async () => {
    setViewport(1280);
    const { store } = layoutStore();

    const shellOnly = await mount(fakeContext(store));
    try {
      expect(shellOnly.container.querySelector("[data-ui-skip-link]")).toBeNull();
    } finally {
      await shellOnly.unmount();
    }

    const chat = await mount(fakeContext(store), {
      center: <div data-marker="centre" />,
    });
    try {
      const links = chat.container.querySelectorAll<HTMLAnchorElement>("[data-ui-skip-link]");
      expect(links).toHaveLength(2);
      expect([...links].map((anchor) => anchor.textContent)).toEqual([
        "Skip to chat stream",
        "Skip to composer",
      ]);
      // First child of the shell: the anchors precede the header in the DOM.
      const header = chat.container.querySelector("header");
      expect(links[0].compareDocumentPosition(header as Node)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    } finally {
      await chat.unmount();
    }
  });

  it("names the rail landmarks and wires the toggle disclosure attributes", async () => {
    setViewport(1280);
    const { store } = layoutStore();
    const view = await mount(fakeContext(store));
    try {
      const left = view.container.querySelector<HTMLElement>("nav#rail-left");
      const right = view.container.querySelector<HTMLElement>("nav#rail-right");
      expect(left?.getAttribute("aria-label")).toBe("Left rail");
      expect(right?.getAttribute("aria-label")).toBe("Right rail");

      const toggle = view.container.querySelector<HTMLButtonElement>(
        '[data-toolbar-group="required"] [aria-label="Collapse left rail"]',
      );
      expect(toggle).not.toBeNull();
      expect(toggle?.getAttribute("aria-expanded")).toBe("true");
      expect(toggle?.getAttribute("aria-controls")).toBe("rail-left");
      expect(toggle?.getAttribute("aria-keyshortcuts")).toBe("Ctrl+B");

      const rightToggle = view.container.querySelector<HTMLButtonElement>(
        '[data-toolbar-group="required"] [aria-label="Collapse right rail"]',
      );
      expect(rightToggle?.getAttribute("aria-controls")).toBe("rail-right");
      expect(rightToggle?.getAttribute("aria-keyshortcuts")).toBe("Ctrl+Shift+B");
    } finally {
      await view.unmount();
    }
  });

  it("collapses the rail from its header chevron", async () => {
    setViewport(1280);
    const { store } = layoutStore({ wide: { left: 300, right: 320 } });
    const view = await mount(fakeContext(store));
    try {
      const chevron = view.container.querySelector<HTMLButtonElement>(
        '[aria-label="Collapse Left rail"]',
      );
      expect(chevron).not.toBeNull();
      await act(async () => {
        chevron?.click();
      });
      // The layout writer debounces the row write; past it the rail is collapsed.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 400));
      });
      await flush();
      expect(
        view.container.querySelector("nav#rail-left")?.getAttribute("data-rail-collapsed"),
      ).toBe("true");
      expect(
        view.container.querySelector('[data-toolbar-group="required"] [aria-label="Expand left rail"]'),
      ).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("renders one global menu trigger in the header", async () => {
    setViewport(1280);
    const { store } = layoutStore();
    const view = await mount(fakeContext(store));
    try {
      const header = view.container.querySelector('[data-ui-surface="shell"] header');
      expect(header).not.toBeNull();
      const triggers = Array.from(header?.querySelectorAll<HTMLButtonElement>("button") ?? []).filter(
        (button) =>
          /global menu|application menu|menu|chronicles decree/i.test(
            button.getAttribute("aria-label") ?? button.textContent ?? "",
          ),
      );
      expect(triggers).toHaveLength(1);
      expect(triggers[0].getAttribute("aria-label")).toBe("Global menu");
    } finally {
      await view.unmount();
    }
  });

  it("opens History and Context from the context bar only when a chat is resolved", async () => {
    setViewport(1280);
    const { store } = layoutStore();
    const harness = surfaceHarness();
    const view = await mount({ rows: fakeContext(store).rows, chatId: "5" });
    try {
      const bar = view.container.querySelector<HTMLElement>('[data-ui-surface="context-bar"]');
      expect(bar).not.toBeNull();
      const historyButtons = Array.from(bar?.querySelectorAll<HTMLButtonElement>("button") ?? []).filter(
        (button) => /history/i.test(button.getAttribute("aria-label") ?? button.textContent ?? ""),
      );
      expect(historyButtons).toHaveLength(1);
      await act(async () => {
        historyButtons[0].click();
      });
      await flush();
      expect(harness.manager.snapshot().open).toContain("history@chat:5");

      const contextButton = bar?.querySelector<HTMLButtonElement>('button[aria-label="Context"]');
      expect(contextButton).not.toBeNull();
      await act(async () => {
        contextButton?.click();
      });
      await flush();
      expect(harness.manager.snapshot().open).toContain("context@chat:5");
    } finally {
      harness.dispose();
      await view.unmount();
    }

    const noChat = await mount(fakeContext(store));
    try {
      const bar = noChat.container.querySelector<HTMLElement>('[data-ui-surface="context-bar"]');
      expect(bar).not.toBeNull();
      expect(bar?.querySelectorAll("button")).toHaveLength(0);
    } finally {
      await noChat.unmount();
    }
  });
});
