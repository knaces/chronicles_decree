// @vitest-environment happy-dom
// D-17 rail rebinding (ui-remaining-surfaces.md 6 "Instance rules", Phase 2
// P5.2a): a chat switch rewrites every rail-hosted, chat-scoped tab id in one
// `tabs/rails` write, keeps the order and the active tab, registers the new
// keys' defs, and leaves a pinned window key alone. The hook also reconciles on
// the first route and when a persisted row lands after mount.

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { createRowStore } from "../../host/ui-state-row";
import type { RowStore } from "../../host/ui-state-row";
import { adoptSurfaceTabs } from "../../surfaces/open";
import { surfaceInstanceKey } from "../../surfaces/instances";
import { createTabRegistry } from "./registry";
import type { TabDef, TabRegistry } from "./registry";
import { railRebindMap, rebindRailTabs, useRailChatRebind } from "./rebind";

const NO_CLIENT = {
  get: async () => undefined,
  queue: () => {},
  flush: async () => {},
} as unknown as Parameters<typeof createRowStore>[0]["client"];

function railsStore(value: unknown): RowStore {
  const store = createRowStore({
    uiId: "test-ui",
    namespace: "tabs",
    key: "rails",
    client: NO_CLIENT,
  });
  store.set(value);
  return store;
}

function seatChatOneValue(): Record<string, unknown> {
  return {
    rails: {
      left: {
        order: [
          surfaceInstanceKey({ kind: "party", chatId: 1 }),
          surfaceInstanceKey({ kind: "lore", chatId: 1 }),
        ],
        active: surfaceInstanceKey({ kind: "lore", chatId: 1 }),
        pinned: [surfaceInstanceKey({ kind: "party", chatId: 1 })],
      },
      right: {
        order: [surfaceInstanceKey({ kind: "media", chatId: 1 })],
        active: surfaceInstanceKey({ kind: "media", chatId: 1 }),
        pinned: [],
      },
    },
    seeded: true,
  };
}

function seatChatOne(): RowStore {
  return railsStore(seatChatOneValue());
}

function countingRailsStore(value?: unknown): {
  store: RowStore;
  writes: () => number;
} {
  let writes = 0;
  const client = {
    get: async () => undefined,
    queue: () => {
      writes += 1;
    },
    flush: async () => {},
  } as unknown as Parameters<typeof createRowStore>[0]["client"];
  const store = createRowStore({
    uiId: "test-ui",
    namespace: "tabs",
    key: "rails",
    client,
  });
  if (value !== undefined) {
    store.set(value);
    writes = 0;
  }
  return { store, writes: () => writes };
}

async function mountRebindHook(
  tabs: TabRegistry,
  chatId: string | null,
): Promise<{ unmount(): Promise<void> }> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  function Probe(props: { chatId: string | null }) {
    useRailChatRebind(tabs, props.chatId);
    return null;
  }
  await act(async () => {
    root.render(createElement(Probe, { chatId }));
  });
  return {
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function windowDef(key: string): TabDef {
  return {
    id: key,
    kind: "history",
    title: key,
    render: () => null,
    defaultHost: "window",
  };
}

describe("railRebindMap", () => {
  it("maps only the rail keys of the outgoing chat, in rail order", () => {
    const tabs = createTabRegistry({ store: seatChatOne() });
    const map = railRebindMap(tabs, 1, 2);
    expect([...map]).toEqual([
      ["party@chat:1", "party@chat:2"],
      ["lore@chat:1", "lore@chat:2"],
      ["media@chat:1", "media@chat:2"],
    ]);
    expect(railRebindMap(tabs, 2, 3).size).toBe(0);
  });

  it("keeps a chat id in the router's alphabet as a raw segment", () => {
    const store = railsStore({
      rails: {
        left: { order: ["party@chat:alpha"], active: "party@chat:alpha", pinned: [] },
        right: { order: [], active: null, pinned: [] },
      },
    });
    const tabs = createTabRegistry({ store });
    expect([...railRebindMap(tabs, "alpha", "beta")]).toEqual([
      ["party@chat:alpha", "party@chat:beta"],
    ]);
  });
});

describe("rebindRailTabs", () => {
  it("rewrites both rails in one write and keeps order, active, and pinned", () => {
    const store = seatChatOne();
    const tabs = createTabRegistry({ store });
    adoptSurfaceTabs(tabs);
    expect(tabs.def("party@chat:1")).toBeDefined();

    const moved = rebindRailTabs(tabs, { from: 1, to: 2 });
    expect(moved).toEqual(["party@chat:2", "lore@chat:2", "media@chat:2"]);

    const rails = tabs.snapshot().rails;
    expect(rails.left.order).toEqual(["party@chat:2", "lore@chat:2"]);
    expect(rails.left.active).toBe("lore@chat:2");
    expect(rails.left.pinned).toEqual(["party@chat:2"]);
    expect(rails.right.order).toEqual(["media@chat:2"]);
    expect(rails.right.active).toBe("media@chat:2");

    // The new keys' defs are registered and the old ones are pruned.
    expect(tabs.def("lore@chat:2")).toBeDefined();
    expect(tabs.def("party@chat:1")).toBeUndefined();

    // One row owns the rail order and the seed marker; the marker survives.
    const value = store.getState().value as { seeded?: boolean };
    expect(value.seeded).toBe(true);
  });

  it("leaves a window-pinned key alone and does nothing for an unmapped chat", () => {
    const store = seatChatOne();
    const tabs = createTabRegistry({ store });
    const pinned = surfaceInstanceKey({ kind: "history", chatId: 1 });
    tabs.register(windowDef(pinned));
    tabs.open(pinned, "window");
    adoptSurfaceTabs(tabs);

    const moved = rebindRailTabs(tabs, { from: 1, to: 2 });
    expect(moved).not.toContain(pinned);
    expect(tabs.snapshot().hosts[pinned]).toBe("window");
    expect(tabs.def(pinned)).toBeDefined();

    // A second rebind from a chat the rails no longer hold is a no-op.
    expect(rebindRailTabs(tabs, { from: 9, to: 10 })).toEqual([]);
    // The same chat is a no-op too.
    expect(rebindRailTabs(tabs, { from: 2, to: 2 })).toEqual([]);
  });

  it("carries the visited flag so a warm panel is not remounted", () => {
    const store = seatChatOne();
    const tabs = createTabRegistry({ store });
    adoptSurfaceTabs(tabs);
    tabs.activate("party@chat:1");
    expect(tabs.hasVisited("party@chat:1")).toBe(true);

    rebindRailTabs(tabs, { from: 1, to: 2 });
    expect(tabs.hasVisited("party@chat:2")).toBe(true);
    expect(tabs.hasVisited("party@chat:1")).toBe(false);
  });
});

describe("useRailChatRebind", () => {
  it("rekeys a persisted other-chat row on the first route and keeps order, active, pinned, visited, and seeded", async () => {
    const store = seatChatOne();
    const tabs = createTabRegistry({ store });
    adoptSurfaceTabs(tabs);
    tabs.activate(surfaceInstanceKey({ kind: "party", chatId: 1 }));
    expect(tabs.hasVisited("party@chat:1")).toBe(true);

    const view = await mountRebindHook(tabs, "2");
    try {
      const rails = tabs.snapshot().rails;
      expect(rails.left.order).toEqual(["party@chat:2", "lore@chat:2"]);
      expect(rails.left.active).toBe("party@chat:2");
      expect(rails.left.pinned).toEqual(["party@chat:2"]);
      expect(rails.right.order).toEqual(["media@chat:2"]);
      expect(rails.right.active).toBe("media@chat:2");

      expect(tabs.hasVisited("party@chat:2")).toBe(true);
      expect(tabs.hasVisited("party@chat:1")).toBe(false);
      expect(tabs.def("party@chat:2")).toBeDefined();
      expect(tabs.def("party@chat:1")).toBeUndefined();

      const value = store.getState().value as { seeded?: boolean };
      expect(value.seeded).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it("reconciles a persisted row applied after the hook mounted", async () => {
    const { store, writes } = countingRailsStore();
    const tabs = createTabRegistry({ store });
    const view = await mountRebindHook(tabs, "2");
    try {
      expect(writes()).toBe(0);

      await act(async () => {
        store.applyRemote({
          namespace: "tabs",
          key: "rails",
          scope: "ui",
          revision: 1,
          schemaVersion: 1,
          updatedAt: 100,
          bytes: 2,
          value: seatChatOneValue(),
        });
      });

      const rails = tabs.snapshot().rails;
      expect(rails.left.order).toEqual(["party@chat:2", "lore@chat:2"]);
      expect(rails.left.active).toBe("lore@chat:2");
      expect(rails.left.pinned).toEqual(["party@chat:2"]);
      expect(rails.right.order).toEqual(["media@chat:2"]);
      expect(writes()).toBe(1);
      const value = store.getState().value as { seeded?: boolean };
      expect(value.seeded).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it("writes nothing for an empty rail or keys already on the current chat", async () => {
    const empty = countingRailsStore();
    const emptyTabs = createTabRegistry({ store: empty.store });
    const emptyView = await mountRebindHook(emptyTabs, "2");
    try {
      expect(empty.writes()).toBe(0);
    } finally {
      await emptyView.unmount();
    }

    const current = countingRailsStore({
      rails: {
        left: { order: ["party@chat:2"], active: "party@chat:2", pinned: [] },
        right: { order: [], active: null, pinned: [] },
      },
      seeded: true,
    });
    const currentTabs = createTabRegistry({ store: current.store });
    const currentView = await mountRebindHook(currentTabs, "2");
    try {
      expect(current.writes()).toBe(0);
      expect(currentTabs.snapshot().rails.left.order).toEqual(["party@chat:2"]);
    } finally {
      await currentView.unmount();
    }
  });

  it("leaves a window-pinned key untouched while rekeying the rails", async () => {
    const { store } = countingRailsStore(seatChatOneValue());
    const tabs = createTabRegistry({ store });
    const pinned = surfaceInstanceKey({ kind: "history", chatId: 1 });
    tabs.register(windowDef(pinned));
    tabs.open(pinned, "window");
    expect(tabs.snapshot().hosts[pinned]).toBe("window");

    const view = await mountRebindHook(tabs, "2");
    try {
      expect(tabs.snapshot().hosts[pinned]).toBe("window");
      expect(tabs.def(pinned)).toBeDefined();
      expect(tabs.snapshot().rails.left.order).toEqual(["party@chat:2", "lore@chat:2"]);
    } finally {
      await view.unmount();
    }
  });
});
