import { describe, expect, it } from "vitest";
import { clearFields, SparseOverrides, sparseFields } from "./overrides";
import type { FieldAccess } from "./overrides";
import type { HistoryConfig, HistorySettingsPatch } from "../api/types";

const KEYS = [
  "main_turns",
  "older_turns",
  "main_images",
  "older_images",
  "default_filter",
] as const;

type Key = (typeof KEYS)[number];

const plainAccess: FieldAccess<HistoryConfig, Key> = {
  get: (config, key) => config[key],
  set: (config, key, value) => ({ ...config, [key]: value }) as HistoryConfig,
};

// Mirrors the history panel: the set path normalizes (clamping main_turns).
const historyAccess: FieldAccess<HistoryConfig, Key> = {
  get: (config, key) => config[key],
  set: (config, key, value) => {
    const next = { ...config, [key]: value } as HistoryConfig;
    next.main_turns = Math.min(500, Math.max(50, Number(next.main_turns)));
    return next;
  },
};

const effective: HistoryConfig = {
  main_turns: 200,
  older_turns: 100,
  main_images: 50,
  older_images: 50,
  default_filter: "all",
};

const inherited: HistoryConfig = { ...effective, main_turns: 300 };

function fromStore(overrides: HistorySettingsPatch = {}) {
  return SparseOverrides.from(historyAccess, KEYS, { ...effective }, { ...inherited }, overrides);
}

describe("SparseOverrides", () => {
  it("starts clean and reads the effective config", () => {
    const o = fromStore({ main_turns: 200 });
    expect(o.get("main_turns")).toBe(200);
    expect(o.inheritedValue("main_turns")).toBe(300);
    expect(o.isOverridden("main_turns")).toBe(true);
    expect(o.isOverridden("older_turns")).toBe(false);
    expect(o.dirty).toBe(false);
    expect(o.payload()).toBeNull();
  });

  it("falls back to the effective config when no inherited layer exists", () => {
    const o = SparseOverrides.from<HistoryConfig, HistorySettingsPatch, Key>(
      plainAccess, KEYS, { ...effective }, undefined, undefined,
    );
    expect(o.inheritedValue("main_turns")).toBe(200);
    expect(o.overrides).toEqual({});
  });

  it("records the normalized value in the pending patch", () => {
    const o = fromStore().withValue("main_turns", 9999);
    expect(o.get("main_turns")).toBe(500);
    expect(o.payload()).toEqual({ main_turns: 500 });
    expect(o.isOverridden("main_turns")).toBe(true);
  });

  it("reset reverts to the inherited layer and clears the field", () => {
    const o = fromStore({ main_turns: 200 }).withReset("main_turns");
    expect(o.get("main_turns")).toBe(300);
    expect(o.isOverridden("main_turns")).toBe(false);
    expect(o.payload()).toEqual({ clear: ["main_turns"] });
  });

  it("re-adding a value drops a pending clear", () => {
    const o = fromStore().withReset("main_turns").withValue("main_turns", 120);
    expect(o.payload()).toEqual({ main_turns: 120 });
  });

  it("carries patch and clear together", () => {
    const o = fromStore({ older_turns: 100 })
      .withValue("main_turns", 150)
      .withReset("older_turns");
    expect(o.payload()).toEqual({ main_turns: 150, clear: ["older_turns"] });
  });

  it("reset all lists every overridable key", () => {
    expect(fromStore().resetAllPayload()).toEqual({ clear: [...KEYS] });
  });
});

describe("sparse field payloads", () => {
  it("encodes set fields and clears blank ones from one list", () => {
    const section = sparseFields([
      { key: "max_tokens", value: "4096", encode: Number },
      { key: "model", value: "" },
      { key: "enabled", value: "false", encode: (v) => v === "true" },
    ]);
    expect(section).toEqual({
      max_tokens: 4096,
      enabled: false,
      clear: ["model"],
    });
  });

  it("honors a custom blank predicate", () => {
    const section = sparseFields([
      { key: "rate", value: "0", blank: (v) => Number(v) <= 0, encode: Number },
    ]);
    expect(section).toEqual({ clear: ["rate"] });
  });

  it("clear fields lists every key and patches nothing", () => {
    expect(clearFields([{ key: "max_tokens" }, { key: "model" }])).toEqual({
      clear: ["max_tokens", "model"],
    });
  });
});
