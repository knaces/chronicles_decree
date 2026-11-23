import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPreferenceStore } from "./preference-store";

vi.mock("./profile", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./profile")>();
  return { ...actual, loadProfile: vi.fn(), saveUserConfig: vi.fn() };
});

import { loadProfile, saveUserConfig } from "./profile";

const normalize = (raw: unknown) => {
  const value = raw && typeof raw === "object" ? (raw as Record<string, unknown>).value : undefined;
  return { value: typeof value === "number" ? value : 1 };
};

describe("preference store", () => {
  beforeEach(() => {
    vi.mocked(loadProfile).mockReset();
    vi.mocked(saveUserConfig).mockReset();
  });

  it("caches, notifies, loads, and saves one domain", async () => {
    const apply = vi.fn();
    const store = createPreferenceStore({
      key: "chronicles.test",
      domain: "test",
      defaults: { value: 1 },
      normalize,
      apply,
      mirror: false,
      applyWhenEmpty: true,
    });
    let seen = store.get();
    store.subscribe((value) => (seen = value));

    store.set({ value: 2 });
    expect(seen).toEqual({ value: 2 });
    expect(apply).toHaveBeenCalledWith({ value: 2 });

    vi.mocked(loadProfile).mockResolvedValue({
      name: "",
      note: "",
      config: { test: { value: 5 } },
    });
    await store.load();
    expect(store.get()).toEqual({ value: 5 });

    vi.mocked(saveUserConfig).mockResolvedValue({});
    await store.save({ value: 7 });
    expect(saveUserConfig).toHaveBeenCalledWith({ test: { value: 7 } });
  });

  it("keeps the local value but rejects when asked", async () => {
    const store = createPreferenceStore({
      key: "chronicles.test2",
      domain: "test",
      defaults: { value: 1 },
      normalize,
      mirror: false,
      throwOnError: true,
    });
    vi.mocked(saveUserConfig).mockRejectedValue(new Error("offline"));
    await expect(store.save({ value: 3 })).rejects.toThrow("offline");
    expect(store.get()).toEqual({ value: 3 });
  });
});
