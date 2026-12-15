// The once-ever rail seed (ui-remaining-surfaces.md 13 P5.1b). The marker rides
// the `tabs/rails` row value it describes, so the tests read the row back through
// `readRails` instead of asserting a second bookkeeping key elsewhere.

import { describe, expect, it } from "vitest";
import type { QueuedWrite, Row, RowAddress, UIStateClient } from "../../host/ui-state-client";
import { createRowStore } from "../../host/ui-state-row";
import { memoryStorage } from "../../test/rows";
import "../../surfaces/index";
import { readRails } from "./registry";
import type { RailsRow } from "./registry";
import { seedRailTabs } from "./seed";

function fakeClient() {
  const queued: Array<{ address: RowAddress; write: QueuedWrite }> = [];
  const client = {
    queue(address: RowAddress, write: QueuedWrite): void {
      queued.push({ address, write });
    },
    async flush(): Promise<void> {},
  };
  return { client: client as unknown as UIStateClient, queued };
}

function setup() {
  const { client, queued } = fakeClient();
  const store = createRowStore<RailsRow>({
    uiId: "react",
    namespace: "tabs",
    key: "rails",
    client,
    storage: memoryStorage(),
  });
  return { store, queued };
}

function remoteRails(store: ReturnType<typeof setup>["store"], left: string[]): void {
  const row: Row = {
    namespace: "tabs",
    key: "rails",
    scope: "ui",
    revision: 3,
    schemaVersion: 1,
    updatedAt: 1,
    bytes: 1,
    value: {
      rails: {
        left: { order: left, active: left[0] ?? null, pinned: [] },
        right: { order: [], active: null, pinned: [] },
      },
    },
  };
  store.applyRemote(row);
}

describe("seedRailTabs", () => {
  it("seeds both rails from defaultRailTabs, keyed for the boot chat", () => {
    const { store, queued } = setup();
    expect(seedRailTabs({ store, chatId: 7 })).toBe("seeded");

    expect(readRails(store.getState().value)).toEqual({
      left: {
        order: ["party@chat:7", "lore@chat:7", "queue@chat:7"],
        active: "party@chat:7",
        pinned: [],
      },
      right: {
        order: ["notifications@chat:7", "media@chat:7"],
        active: "notifications@chat:7",
        pinned: [],
      },
    });
    expect(store.getState().value).toMatchObject({ seeded: true });
    // One write for the whole decision, not one per rail.
    expect(queued).toHaveLength(1);
  });

  it("omits keys already hosted as in-app windows and keeps a valid active tab", () => {
    const { store } = setup();
    expect(
      seedRailTabs({
        store,
        chatId: 7,
        excludeKeys: new Set(["party@chat:7", "media@chat:7"]),
      }),
    ).toBe("seeded");
    expect(readRails(store.getState().value)).toEqual({
      left: {
        order: ["lore@chat:7", "queue@chat:7"],
        active: "lore@chat:7",
        pinned: [],
      },
      right: {
        order: ["notifications@chat:7"],
        active: "notifications@chat:7",
        pinned: [],
      },
    });
  });

  it("keeps a non-numeric chat id raw in the seeded keys", () => {
    const { store } = setup();
    seedRailTabs({ store, chatId: "abc" });
    expect(readRails(store.getState().value).left.order[0]).toBe("party@chat:abc");
  });

  it("never seeds twice, so two boots do not duplicate the order", () => {
    const { store, queued } = setup();
    seedRailTabs({ store, chatId: 7 });
    const first = readRails(store.getState().value).left.order;

    expect(seedRailTabs({ store, chatId: 7 })).toBe("skipped");
    expect(readRails(store.getState().value).left.order).toEqual(first);
    expect(queued).toHaveLength(1);
  });

  it("does not resurrect a rail the user emptied", () => {
    const { store } = setup();
    seedRailTabs({ store, chatId: 7 });
    // Close-all through the tab registry writes both rails back empty.
    store.patch({
      rails: {
        left: { order: [], active: null, pinned: [] },
        right: { order: [], active: null, pinned: [] },
      },
    });

    expect(seedRailTabs({ store, chatId: 7 })).toBe("skipped");
    expect(readRails(store.getState().value)).toEqual({
      left: { order: [], active: null, pinned: [] },
      right: { order: [], active: null, pinned: [] },
    });
  });

  it("marks a pre-existing order instead of rewriting it", () => {
    const { store, queued } = setup();
    remoteRails(store, ["party@chat:3"]);

    expect(seedRailTabs({ store, chatId: 7 })).toBe("marked");
    expect(readRails(store.getState().value).left.order).toEqual(["party@chat:3"]);
    expect(store.getState().value).toMatchObject({ seeded: true });
    // The marker only: the order it describes is untouched.
    expect(queued[0]?.write.patch).toEqual({ seeded: true });

    // That UI's next close-all sticks.
    store.patch({ rails: { left: { order: [], active: null, pinned: [] } } });
    expect(seedRailTabs({ store, chatId: 7 })).toBe("skipped");
    expect(readRails(store.getState().value).left.order).toEqual([]);
  });
});
