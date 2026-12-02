import { beforeEach, describe, expect, it, vi } from "vitest";

// Node 22 exposes an experimental global `localStorage` that shadows the
// happy-dom mirror, so the tests install an explicit in-memory one.
const hoisted = vi.hoisted(() => {
  const data = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => void data.delete(key),
    setItem: (key, value) => void data.set(key, value),
  };
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  return { storage, saveUserConfig: vi.fn(async () => ({})) };
});

vi.mock("./profile", () => ({
  loadProfile: vi.fn(async () => ({ name: "", note: "", config: {} })),
  configObject: (profile: { config?: Record<string, unknown> }, key: string) =>
    (profile.config?.[key] as Record<string, unknown>) ?? {},
  saveUserConfig: hoisted.saveUserConfig,
}));

import {
  ACTIVITY_MAX,
  ACTIVITY_MIN,
  LAYOUT_DEFAULTS,
  PARTY_MAX,
  PARTY_MIN,
  PROMPT_MAX,
  PROMPT_MIN,
  layoutConfig,
  normalizeLayout,
  railKeyWidth,
  saveLayout,
  setLayout,
  subscribeLayout,
  type LayoutConfig,
} from "./layout";

beforeEach(() => {
  hoisted.storage.clear();
  hoisted.saveUserConfig.mockReset();
  hoisted.saveUserConfig.mockResolvedValue({});
  setLayout(LAYOUT_DEFAULTS);
});

describe("normalizeLayout", () => {
  it("defaults missing values", () => {
    expect(normalizeLayout(undefined)).toEqual(LAYOUT_DEFAULTS);
    expect(normalizeLayout({})).toEqual(LAYOUT_DEFAULTS);
    expect(normalizeLayout("nope")).toEqual(LAYOUT_DEFAULTS);
  });

  it("accepts snake_case and camelCase", () => {
    expect(
      normalizeLayout({ party_width: 320, activity_width: 300, prompt_height: 200 }),
    ).toEqual({
      partyWidth: 320,
      activityWidth: 300,
      promptHeight: 200,
      imagesCollapsed: false,
    });
    expect(normalizeLayout({ partyWidth: 320, activityWidth: 300, promptHeight: 200 })).toEqual({
      partyWidth: 320,
      activityWidth: 300,
      promptHeight: 200,
      imagesCollapsed: false,
    });
  });

  it("clamps out-of-range values and rounds", () => {
    expect(
      normalizeLayout({ party_width: 10, activity_width: 9999, prompt_height: 9999 }),
    ).toEqual({
      partyWidth: PARTY_MIN,
      activityWidth: ACTIVITY_MAX,
      promptHeight: PROMPT_MAX,
      imagesCollapsed: false,
    });
    expect(
      normalizeLayout({ party_width: 310.6, activity_width: "280", prompt_height: 99.4 }),
    ).toEqual({
      partyWidth: 311,
      activityWidth: 280,
      promptHeight: 99,
      imagesCollapsed: false,
    });
    expect(normalizeLayout({ prompt_height: 10 }).promptHeight).toBe(PROMPT_MIN);
  });

  it("falls back on junk values", () => {
    expect(
      normalizeLayout({ party_width: "wide", activity_width: null, prompt_height: "tall" }),
    ).toEqual(LAYOUT_DEFAULTS);
  });
});

describe("railKeyWidth", () => {
  it("moves the party divider with the arrow keys", () => {
    expect(railKeyWidth("party", "ArrowLeft", 300)).toBe(290);
    expect(railKeyWidth("party", "ArrowRight", 300)).toBe(310);
    expect(railKeyWidth("party", "Home", 300)).toBe(PARTY_MIN);
    expect(railKeyWidth("party", "End", 300)).toBe(PARTY_MAX);
  });

  it("moves the activity divider in the opposite direction", () => {
    expect(railKeyWidth("activity", "ArrowLeft", 300)).toBe(310);
    expect(railKeyWidth("activity", "ArrowRight", 300)).toBe(290);
    expect(railKeyWidth("activity", "Home", 300)).toBe(ACTIVITY_MIN);
    expect(railKeyWidth("activity", "End", 300)).toBe(ACTIVITY_MAX);
  });

  it("clamps at the bounds and ignores other keys", () => {
    expect(railKeyWidth("party", "ArrowLeft", PARTY_MIN)).toBe(PARTY_MIN);
    expect(railKeyWidth("activity", "ArrowRight", ACTIVITY_MIN)).toBe(ACTIVITY_MIN);
    expect(railKeyWidth("party", "Enter", 300)).toBeNull();
    expect(railKeyWidth("activity", "Tab", 300)).toBeNull();
  });
});

describe("setLayout", () => {
  it("applies, mirrors, and emits without writing the profile", () => {
    const seen: LayoutConfig[] = [];
    const unsubscribe = subscribeLayout((cfg) => seen.push(cfg));
    hoisted.saveUserConfig.mockClear();

    setLayout({ partyWidth: 320, promptHeight: 210 });

    const expected = { ...LAYOUT_DEFAULTS, partyWidth: 320, promptHeight: 210 };
    expect(layoutConfig()).toEqual(expected);
    expect(seen.at(-1)).toEqual(expected);
    expect(seen.length).toBeGreaterThan(1);
    expect(hoisted.saveUserConfig).not.toHaveBeenCalled();
    expect(JSON.parse(hoisted.storage.getItem("chronicles.layout")!)).toEqual(expected);
    unsubscribe();
  });

  it("clamps and normalizes the patch", () => {
    setLayout({ partyWidth: 10, activityWidth: ACTIVITY_MAX + 1000, promptHeight: Number.NaN });

    expect(layoutConfig()).toEqual({
      ...LAYOUT_DEFAULTS,
      partyWidth: PARTY_MIN,
      activityWidth: ACTIVITY_MAX,
      promptHeight: LAYOUT_DEFAULTS.promptHeight,
    });
    expect(hoisted.saveUserConfig).not.toHaveBeenCalled();
  });
});

describe("saveLayout", () => {
  it("merges, mirrors, and writes the profile domain", async () => {
    setLayout({ partyWidth: 300 });
    hoisted.saveUserConfig.mockClear();

    await saveLayout({ activityWidth: 340 });

    expect(layoutConfig()).toEqual({ ...LAYOUT_DEFAULTS, partyWidth: 300, activityWidth: 340 });
    expect(hoisted.saveUserConfig).toHaveBeenCalledTimes(1);
    expect(hoisted.saveUserConfig).toHaveBeenCalledWith({
      layout: {
        party_width: 300,
        activity_width: 340,
        prompt_height: LAYOUT_DEFAULTS.promptHeight,
        images_collapsed: false,
      },
    });
    expect(JSON.parse(hoisted.storage.getItem("chronicles.layout")!)).toEqual({
      ...LAYOUT_DEFAULTS,
      partyWidth: 300,
      activityWidth: 340,
    });
  });
});
