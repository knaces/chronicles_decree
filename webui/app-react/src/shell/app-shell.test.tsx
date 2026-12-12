// @vitest-environment happy-dom
// The shell composes landed modules; these tests assert the surface hooks, the
// ladder, the restore/mirror path, zero-write defaults, tab hosting, and the
// required toolbar group. happy-dom reports clientWidth 0 (no layout), so the
// ladder falls back to `window.innerWidth` exactly like a detached popout.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import type { ReactElement } from "react";
import { createRowStore } from "../host/ui-state-row";
import type { QueuedWrite, Row, RowAddress, UIStateClient, WriteSink } from "../host/ui-state-client";
import { AppProviders } from "../design/mantine-provider";
import { fakeContext, fakeRowStore, memoryStorage } from "../test/rows";
import { AppShell } from "./app-shell";
import type { ShellContext } from "./app-shell";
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
  options: { registry?: TabRegistry } = {},
): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const tree: ReactElement = (
    <AppProviders>
      <AppShell context={context} registry={options.registry} />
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
});
