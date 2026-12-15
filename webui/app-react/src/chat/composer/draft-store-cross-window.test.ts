// @vitest-environment happy-dom
// Cross-window draft: one persisted key, last write wins (ui-composer-jobs.md
// C-8, C-15, section 11 row `draft-last-write-wins-cross-window`).
// Two stores over one shared storage stand in for two windows: zustand's
// `persist` does not rehydrate on its own, so the `storage` listener is the
// mechanism under test. No conflict dialog exists; the newest value wins.

import { describe, expect, it } from "vitest";
import type { StateStorage } from "zustand/middleware";
import { createDraftStore, draftStorageKey } from "./draft-store";

function sharedStorage(): StateStorage {
  const values = new Map<string, string>();
  return {
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => {
      values.set(name, value);
    },
    removeItem: (name) => {
      values.delete(name);
    },
  };
}

/** A `storage` event carries only the key this listener reads. */
function storageEvent(key: string): Event {
  const event = new Event("storage");
  Object.defineProperty(event, "key", { value: key });
  return event;
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("draft cross-window", () => {
  it("draft-last-write-wins-cross-window: the other window's storage event rehydrates the value", async () => {
    const storage = sharedStorage();
    const windowA = createDraftStore({ storage });
    const windowB = createDraftStore({ storage });
    const key = draftStorageKey();

    windowA.getState().setText(1, "typed in A");
    expect(windowB.getState().byChat["1"]).toBeUndefined();

    // Another key never rehydrates this draft.
    window.dispatchEvent(storageEvent(`${key}.other`));
    await flush();
    expect(windowB.getState().byChat["1"]).toBeUndefined();

    window.dispatchEvent(storageEvent(key));
    await flush();
    expect(windowB.getState().byChat["1"]?.text).toBe("typed in A");

    // A simultaneous edit of the same draft is last-write-wins, not a conflict.
    windowB.getState().setText(1, "typed in B");
    window.dispatchEvent(storageEvent(key));
    await flush();
    expect(windowA.getState().byChat["1"]?.text).toBe("typed in B");
    expect(windowB.getState().byChat["1"]?.text).toBe("typed in B");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});
