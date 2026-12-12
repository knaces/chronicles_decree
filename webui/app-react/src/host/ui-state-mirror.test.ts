import { describe, expect, it, vi } from "vitest";
import {
  MIRROR_PREFIX,
  clearMirrorIfProfileChanged,
  createRowMirror,
  mirrorKey,
} from "./ui-state-mirror";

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

describe("mirrorKey", () => {
  it("joins ui, namespace, key, and scope under the prefix", () => {
    expect(MIRROR_PREFIX).toBe("chronicles.ui-state.");
    expect(mirrorKey("react", "theme", "active", "ui")).toBe("chronicles.ui-state.react.theme.active.ui");
    expect(mirrorKey("react", "surfaces", "media", "chat:12")).toBe(
      "chronicles.ui-state.react.surfaces.media.chat:12",
    );
  });
});

describe("createRowMirror", () => {
  it("round-trips the envelope with the injected clock", () => {
    const storage = memoryStorage();
    const mirror = createRowMirror({
      uiId: "react",
      namespace: "prefs",
      key: "safeMode",
      scope: "ui",
      storage,
      profileName: "Ann",
      now: () => 1234,
    });
    mirror.write({ value: { on: true }, revision: 2, schemaVersion: 3, pending: true });

    const raw = JSON.parse(storage.getItem(mirrorKey("react", "prefs", "safeMode", "ui")) as string);
    expect(raw).toEqual({
      profileName: "Ann",
      revision: 2,
      pending: true,
      schemaVersion: 3,
      savedAt: 1234,
      value: { on: true },
    });
    expect(mirror.read()).toEqual({ value: { on: true }, revision: 2, schemaVersion: 3, pending: true });
  });

  it("deletes corrupt JSON and reads it as null", () => {
    const key = mirrorKey("react", "prefs", "corrupt", "ui");
    const storage = memoryStorage({ [key]: "{not json" });
    const mirror = createRowMirror({
      uiId: "react",
      namespace: "prefs",
      key: "corrupt",
      scope: "ui",
      storage,
      profileName: "Ann",
    });
    expect(mirror.read()).toBeNull();
    expect(storage.getItem(key)).toBeNull();
  });

  it("drops a key stamped with another profile", () => {
    const key = mirrorKey("react", "prefs", "foreign", "ui");
    const storage = memoryStorage();
    createRowMirror({
      uiId: "react",
      namespace: "prefs",
      key: "foreign",
      scope: "ui",
      storage,
      profileName: "Ann",
    }).write({ value: 1, revision: 1, schemaVersion: 1, pending: false });
    expect(storage.getItem(key)).not.toBeNull();

    const reader = createRowMirror({
      uiId: "react",
      namespace: "prefs",
      key: "foreign",
      scope: "ui",
      storage,
      profileName: "Bob",
    });
    expect(reader.read()).toBeNull();
    expect(storage.getItem(key)).toBeNull();
  });

  it("survives a quota failure, removes the key, and logs once", () => {
    const key = mirrorKey("react", "prefs", "quota", "ui");
    const data = new Map([[key, "{}"]]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const storage = {
      getItem: (name: string) => data.get(name) ?? null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: (name: string) => {
        data.delete(name);
      },
    };
    const mirror = createRowMirror({
      uiId: "react",
      namespace: "prefs",
      key: "quota",
      scope: "ui",
      storage,
      profileName: "Ann",
    });

    expect(() => mirror.write({ value: 1, revision: 1, schemaVersion: 1, pending: true })).not.toThrow();
    expect(data.has(key)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(mirror.read()).toBeNull();

    expect(() => mirror.write({ value: 2, revision: 2, schemaVersion: 1, pending: true })).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe("clearMirrorIfProfileChanged", () => {
  it("removes only keys stamped with another profile", () => {
    const storage = memoryStorage();
    const write = (namespace: string, profileName: string) =>
      createRowMirror({
        uiId: "react",
        namespace,
        key: "value",
        scope: "ui",
        storage,
        profileName,
      }).write({ value: 1, revision: 1, schemaVersion: 1, pending: false });

    write("mine", "Ann");
    write("theirs", "Bob");
    write("unstamped", "");
    storage.setItem("chronicles.ui-state.react.broken.value.ui", "{not json");
    storage.setItem("unrelated.key", "{}");

    expect(clearMirrorIfProfileChanged(storage, "Ann")).toBe(1);
    expect(storage.getItem(mirrorKey("react", "mine", "value", "ui"))).not.toBeNull();
    expect(storage.getItem(mirrorKey("react", "theirs", "value", "ui"))).toBeNull();
    expect(storage.getItem(mirrorKey("react", "unstamped", "value", "ui"))).not.toBeNull();
    expect(storage.getItem("unrelated.key")).not.toBeNull();
  });

  it("is a no-op for a null storage or an unknown profile", () => {
    expect(clearMirrorIfProfileChanged(null, "Ann")).toBe(0);
    const storage = memoryStorage();
    createRowMirror({
      uiId: "react",
      namespace: "prefs",
      key: "kept",
      scope: "ui",
      storage,
      profileName: "Ann",
    }).write({ value: 1, revision: 1, schemaVersion: 1, pending: false });
    expect(clearMirrorIfProfileChanged(storage, "")).toBe(0);
    expect(storage.getItem(mirrorKey("react", "prefs", "kept", "ui"))).not.toBeNull();
  });
});
