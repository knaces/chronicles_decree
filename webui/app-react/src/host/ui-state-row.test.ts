import { describe, expect, it } from "vitest";
import { createRowStore } from "./ui-state-row";
import { createRowMirror, mirrorKey } from "./ui-state-mirror";
import type { Row, RowAddress, QueuedWrite, UIStateClient, WriteSink } from "./ui-state-client";
import { UiStateConflictError } from "./ui-state-client";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    get length() {
      return data.size;
    },
    key(index: number): string | null {
      return [...data.keys()][index] ?? null;
    },
    getItem(key: string): string | null {
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      data.set(key, value);
    },
    removeItem(key: string): void {
      data.delete(key);
    },
  };
}

function fakeClient() {
  const queued: Array<{ address: RowAddress; write: QueuedWrite; sink: WriteSink }> = [];
  const flushed: RowAddress[] = [];
  const client = {
    queue(address: RowAddress, write: QueuedWrite, sink: WriteSink): void {
      queued.push({ address, write, sink });
    },
    async flush(address?: RowAddress): Promise<void> {
      if (address) flushed.push(address);
    },
  };
  return { client: client as unknown as UIStateClient, queued, flushed };
}

function setup(options: { storage?: ReturnType<typeof memoryStorage>; profileName?: string } = {}) {
  const storage = options.storage ?? memoryStorage();
  const { client, queued, flushed } = fakeClient();
  const store = createRowStore<{ on: boolean }>({
    uiId: "react",
    namespace: "prefs",
    key: "safeMode",
    client,
    profileName: options.profileName ?? "Ann",
    storage,
  });
  return { store, storage, queued, flushed };
}

function row(value: unknown, revision: number): Row {
  return {
    namespace: "prefs",
    key: "safeMode",
    scope: "ui",
    revision,
    schemaVersion: 1,
    updatedAt: 100,
    bytes: 2,
    value,
  };
}

describe("rehydrate", () => {
  it("pulls the mirrored value before any network call", () => {
    const storage = memoryStorage();
    createRowMirror({
      uiId: "react",
      namespace: "prefs",
      key: "safeMode",
      scope: "ui",
      storage,
      profileName: "Ann",
    }).write({ value: { on: true }, revision: 4, schemaVersion: 1, pending: false });

    const { store, queued } = setup({ storage });
    expect(store.getState().value).toBeUndefined();

    store.rehydrate();

    expect(store.getState().value).toEqual({ on: true });
    expect(store.getState().revision).toBe(4);
    expect(store.getState().pending).toBe(false);
    expect(queued).toHaveLength(0);
  });

  it("re-queues a pending mirror row once at its stored revision", () => {
    const storage = memoryStorage();
    const key = mirrorKey("react", "prefs", "safeMode", "ui");
    storage.setItem(
      key,
      JSON.stringify({
        profileName: "Ann",
        revision: 3,
        pending: true,
        schemaVersion: 1,
        savedAt: 10,
        value: { on: true },
      }),
    );

    const { store, queued } = setup({ storage });
    store.rehydrate();

    expect(queued).toHaveLength(1);
    expect(queued[0].address).toEqual({ namespace: "prefs", key: "safeMode", scope: "ui" });
    expect(queued[0].write).toEqual({
      mode: "value",
      value: { on: true },
      revision: 3,
      schemaVersion: 1,
    });
    expect(store.getState().pending).toBe(true);
    expect(store.getState().status).toBe("dirty");
  });
});

describe("applyRemote", () => {
  it("takes the server revision and clears pending", () => {
    const { store } = setup();
    store.set({ on: true });
    expect(store.getState().pending).toBe(true);

    store.applyRemote(row({ on: false }, 7));

    expect(store.getState()).toMatchObject({
      value: { on: false },
      revision: 7,
      schemaVersion: 1,
      pending: false,
      status: "idle",
    });
  });

  it("clears the value and the mirror key on a 404", () => {
    const { store, storage } = setup();
    const key = mirrorKey("react", "prefs", "safeMode", "ui");
    store.set({ on: true });
    expect(storage.getItem(key)).not.toBeNull();

    store.applyRemote(undefined);

    expect(store.getState()).toMatchObject({
      value: undefined,
      revision: 0,
      schemaVersion: 1,
      pending: false,
      status: "idle",
    });
    expect(storage.getItem(key)).toBeNull();
  });
});

describe("writes", () => {
  it("marks dirty and queues a value write", () => {
    const { store, queued } = setup();
    store.applyRemote(row({ on: false }, 2));

    store.set({ on: true });

    expect(store.getState()).toMatchObject({ value: { on: true }, status: "dirty", pending: true });
    expect(queued).toHaveLength(1);
    expect(queued[0].write).toEqual({
      mode: "value",
      value: { on: true },
      revision: 2,
      schemaVersion: 1,
    });

    queued[0].sink.saved(row({ on: true }, 3));
    expect(store.getState()).toMatchObject({ value: { on: true }, revision: 3, pending: false, status: "idle" });
  });

  it("merges a patch locally before queueing the patch write", () => {
    const { store, queued } = setup();
    store.applyRemote(row({ on: false, nested: { a: 1, b: 2 } }, 5));

    store.patch({ nested: { b: 3 } });

    expect(store.getState().value).toEqual({ on: false, nested: { a: 1, b: 3 } });
    expect(store.getState().status).toBe("dirty");
    expect(queued[0].write).toEqual({
      mode: "patch",
      patch: { nested: { b: 3 } },
      value: { on: false, nested: { a: 1, b: 3 } },
      revision: 5,
      schemaVersion: 1,
    });
    expect(store.getState().pending).toBe(true);
  });

  it("routes sink outcomes to status and pending", () => {
    const { store, queued } = setup();
    store.set({ on: true });

    queued[0].sink.stale(new Error("offline"));
    expect(store.getState()).toMatchObject({ value: { on: true }, status: "stale", pending: true });

    store.set({ on: false });
    queued[1].sink.conflict(new UiStateConflictError("conflict"));
    expect(store.getState()).toMatchObject({ status: "conflict", pending: false });
  });

  it("flushes and destroys without clearing the mirror", async () => {
    const { store, storage, flushed } = setup();
    store.set({ on: true });
    const key = mirrorKey("react", "prefs", "safeMode", "ui");

    await store.flush();
    expect(flushed).toHaveLength(1);
    expect(storage.getItem(key)).not.toBeNull();

    store.destroy();
    expect(store.getState().value).toEqual({ on: true });
  });
});
