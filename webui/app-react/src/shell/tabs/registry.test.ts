import { afterEach, describe, expect, it, vi } from "vitest";
import { createRowStore } from "../../host/ui-state-row";
import type { Row, RowAddress, QueuedWrite, UIStateClient, WriteSink } from "../../host/ui-state-client";
import { memoryStorage } from "../../test/rows";
import { clearTabGuards, registerDirtyPredicate } from "./dirty-guard";
import { createTabRegistry, readRails } from "./registry";
import type { RailsRow, TabDef } from "./registry";

const IDS = ["a:main", "b:main"];

// Same fake-client shape as host/ui-state-row.test.ts: it records every queued
// write and never touches the network. No vi.mock anywhere.
function fakeClient() {
  const queued: Array<{ address: RowAddress; write: QueuedWrite; sink: WriteSink }> = [];
  const client = {
    queue(address: RowAddress, write: QueuedWrite, sink: WriteSink): void {
      queued.push({ address, write, sink });
    },
    async flush(address?: RowAddress): Promise<void> {
      void address;
    },
  };
  return { client: client as unknown as UIStateClient, queued };
}

function setup(opts: { guard?: (id: string) => Promise<boolean> } = {}) {
  const { client, queued } = fakeClient();
  const store = createRowStore<RailsRow>({
    uiId: "react",
    namespace: "tabs",
    key: "rails",
    client,
    storage: memoryStorage(),
  });
  const registry = createTabRegistry({ store, guard: opts.guard });
  return { registry, store, queued };
}

function def(id: string, defaultHost: TabDef["defaultHost"]): TabDef {
  return { id, kind: id.split(":")[0] ?? id, title: id, render: () => null, defaultHost };
}

function seed(store: ReturnType<typeof setup>["store"], rails: RailsRow["rails"]): void {
  const row: Row = {
    namespace: "tabs",
    key: "rails",
    scope: "ui",
    revision: 1,
    schemaVersion: 1,
    updatedAt: 1,
    bytes: 1,
    value: { rails },
  };
  store.applyRemote(row);
}

function lastPatch(queued: ReturnType<typeof setup>["queued"]): Record<string, unknown> {
  const write = queued[queued.length - 1].write;
  expect(write.mode).toBe("patch");
  return write.patch ?? {};
}

afterEach(() => {
  for (const id of IDS) clearTabGuards(id);
  vi.restoreAllMocks();
});

describe("open", () => {
  it("opens a tab exactly once and queues one write", () => {
    const { registry, queued } = setup();
    registry.register(def("a:main", "left"));

    registry.open("a:main");
    registry.open("a:main");

    expect(queued).toHaveLength(1);
    expect(lastPatch(queued)).toEqual({
      rails: { left: { order: ["a:main"], active: "a:main", pinned: [] } },
    });
    expect(registry.isOpen("a:main")).toBe(true);
    expect(registry.snapshot().rails.left.order).toEqual(["a:main"]);
    expect(registry.snapshot().hosts["a:main"]).toBe("left");
  });

  it("records a non-rail host without touching the rails", () => {
    const { registry, queued } = setup();
    registry.register(def("a:main", "window"));

    registry.open("a:main");

    expect(queued).toHaveLength(0);
    expect(registry.snapshot().hosts["a:main"]).toBe("window");
    expect(registry.snapshot().rails.left.order).toEqual([]);
    expect(registry.hasVisited("a:main")).toBe(true);
  });

  it("keeps the original host when an open tab is opened in another rail", () => {
    const { registry, queued } = setup();
    registry.register(def("a:main", "left"));
    registry.open("a:main");
    const writes = queued.length;

    registry.open("a:main", "right");

    expect(queued).toHaveLength(writes);
    expect(registry.snapshot().rails.left.order).toEqual(["a:main"]);
    expect(registry.snapshot().rails.right.order).toEqual([]);
  });

  it("warns and does nothing for an unregistered tab", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { registry, queued } = setup();

    registry.open("missing:main");

    expect(warn).toHaveBeenCalledTimes(1);
    expect(queued).toHaveLength(0);
    expect(registry.isOpen("missing:main")).toBe(false);
  });
});

describe("visited", () => {
  it("starts false, turns true on open, and survives switching away", () => {
    const { registry } = setup();
    registry.register(def("a:main", "left"));
    registry.register(def("b:main", "left"));

    expect(registry.hasVisited("a:main")).toBe(false);

    registry.open("a:main");
    expect(registry.hasVisited("a:main")).toBe(true);

    registry.open("b:main");
    registry.activate("a:main");

    expect(registry.hasVisited("b:main")).toBe(true);
    expect(registry.snapshot().rails.left.active).toBe("a:main");
  });

  it("writes nothing when the active tab is activated again", () => {
    const { registry, queued } = setup();
    registry.register(def("a:main", "left"));
    registry.open("a:main");
    const writes = queued.length;

    registry.activate("a:main");

    expect(queued).toHaveLength(writes);
  });
});

describe("move", () => {
  it("moves a tab between rails in exactly one write", async () => {
    const { registry, queued } = setup();
    registry.register(def("a:main", "left"));
    registry.register(def("b:main", "left"));
    registry.open("a:main");
    registry.open("b:main");
    const writes = queued.length;

    await registry.move("b:main", "right");

    expect(queued.length - writes).toBe(1);
    const rails = (lastPatch(queued) as { rails: Record<string, unknown> }).rails;
    expect(rails).toEqual({
      left: { order: ["a:main"], active: "a:main", pinned: [] },
      right: { order: ["b:main"], active: "b:main", pinned: [] },
    });
    expect(registry.snapshot().hosts["b:main"]).toBe("right");
  });

  it("names only the changed rail when moving to a non-rail host", async () => {
    const { registry, queued } = setup();
    registry.register(def("a:main", "left"));
    registry.register(def("b:main", "left"));
    registry.open("a:main");
    registry.open("b:main");

    await registry.move("b:main", "window");

    const rails = (lastPatch(queued) as { rails: Record<string, unknown> }).rails;
    expect(Object.keys(rails)).toEqual(["left"]);
    expect(registry.snapshot().hosts["b:main"]).toBe("window");
  });
});

describe("close", () => {
  it("blocks a dirty close when the injected guard refuses and writes nothing", async () => {
    const guard = vi.fn(async () => false);
    const { registry, queued } = setup({ guard });
    registry.register(def("a:main", "left"));
    registry.open("a:main");
    const detach = registerDirtyPredicate("a:main", () => true);
    const writes = queued.length;

    await registry.close("a:main");

    expect(guard).toHaveBeenCalledWith("a:main");
    expect(queued).toHaveLength(writes);
    expect(registry.isOpen("a:main")).toBe(true);
    detach();
  });

  it("closes a dirty tab when the guard allows it", async () => {
    const guard = vi.fn(async () => true);
    const { registry, queued } = setup({ guard });
    registry.register(def("a:main", "left"));
    registry.open("a:main");
    const detach = registerDirtyPredicate("a:main", () => true);
    const writes = queued.length;

    await registry.close("a:main");

    expect(queued.length - writes).toBe(1);
    expect(registry.isOpen("a:main")).toBe(false);
    expect(registry.hasVisited("a:main")).toBe(false);
    detach();
  });

  it("skips the guard entirely for a clean tab", async () => {
    const guard = vi.fn(async () => false);
    const { registry } = setup({ guard });
    registry.register(def("a:main", "left"));
    registry.open("a:main");

    await registry.close("a:main");

    expect(guard).not.toHaveBeenCalled();
    expect(registry.isOpen("a:main")).toBe(false);
  });

  it("bypasses the guard with force", async () => {
    const guard = vi.fn(async () => false);
    const { registry } = setup({ guard });
    registry.register(def("a:main", "left"));
    registry.open("a:main");
    const detach = registerDirtyPredicate("a:main", () => true);

    await registry.close("a:main", { force: true });

    expect(guard).not.toHaveBeenCalled();
    expect(registry.isOpen("a:main")).toBe(false);
    detach();
  });

  it("clears active and order when the last tab closes", async () => {
    const { registry, store } = setup();
    registry.register(def("a:main", "right"));
    registry.open("a:main");

    await registry.close("a:main");

    expect(readRails(store.getState().value).right).toEqual({ order: [], active: null, pinned: [] });
    expect(registry.snapshot().rails.right).toEqual({ order: [], active: null, pinned: [] });
    expect(registry.snapshot().hosts["a:main"]).toBeUndefined();
  });

  it("activates the next sibling, then the previous one, then null", async () => {
    const { registry } = setup();
    registry.register(def("a:main", "left"));
    registry.register(def("b:main", "left"));
    registry.open("a:main");
    registry.open("b:main");
    registry.activate("a:main");

    await registry.close("a:main");
    expect(registry.snapshot().rails.left).toEqual({
      order: ["b:main"],
      active: "b:main",
      pinned: [],
    });

    await registry.close("b:main");
    expect(registry.snapshot().rails.left).toEqual({ order: [], active: null, pinned: [] });
  });
});

describe("row ownership", () => {
  it("preserves pinned ids on an unrelated write and patches one rail", () => {
    const { registry, store, queued } = setup();
    seed(store, {
      left: { order: ["a:main"], active: "a:main", pinned: ["a:main"] },
      right: { order: [], active: null, pinned: [] },
    });
    registry.register(def("b:main", "left"));

    registry.open("b:main");

    const rails = (lastPatch(queued) as { rails: Record<string, unknown> }).rails;
    expect(Object.keys(rails)).toEqual(["left"]);
    expect(rails.left).toEqual({
      order: ["a:main", "b:main"],
      active: "b:main",
      pinned: ["a:main"],
    });
  });

  it("keeps one snapshot reference between notifications", () => {
    const { registry } = setup();
    registry.register(def("a:main", "left"));

    const first = registry.snapshot();
    expect(registry.snapshot()).toBe(first);

    registry.open("a:main");
    const second = registry.snapshot();
    expect(second).not.toBe(first);
    expect(registry.snapshot()).toBe(second);
  });

  it("notifies subscribers on row changes and on internal mutations", () => {
    const { registry, store } = setup();
    const listener = vi.fn();
    const detach = registry.subscribe(listener);

    registry.register(def("a:main", "window"));
    expect(listener).toHaveBeenCalledTimes(1);

    registry.open("a:main");
    expect(listener).toHaveBeenCalledTimes(2);

    store.applyRemote(undefined);
    expect(listener).toHaveBeenCalledTimes(3);

    detach();
    registry.activate("a:main");
    expect(listener).toHaveBeenCalledTimes(3);
  });
});

describe("readRails", () => {
  it("is total for junk input", () => {
    const empty = { left: { order: [], active: null, pinned: [] }, right: { order: [], active: null, pinned: [] } };
    expect(readRails(undefined)).toEqual(empty);
    expect(readRails("junk")).toEqual(empty);
    expect(readRails({ rails: "junk" })).toEqual(empty);

    expect(
      readRails({
        rails: {
          left: { order: ["a:main", 3, null, "a:main"], active: "zzz", pinned: ["a:main", "q"] },
          right: { order: "nope", active: "a:main", pinned: {} },
        },
      }),
    ).toEqual({
      left: { order: ["a:main"], active: null, pinned: ["a:main"] },
      right: { order: [], active: null, pinned: [] },
    });
  });

  it("pins only ids present in order", () => {
    expect(
      readRails({ rails: { left: { order: ["a", "b"], active: "b", pinned: ["b", "gone"] } } }).left,
    ).toEqual({ order: ["a", "b"], active: "b", pinned: ["b"] });
  });
});
