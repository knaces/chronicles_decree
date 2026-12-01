import { describe, expect, it } from "vitest";
import {
  normalizePickerKeys,
  pickerAllItems,
  pickerCustomLabel,
  pickerEmptyMessage,
  pickerFilteredOptions,
  pickerSelectedOption,
  pickerSuggestions,
  samePickerKey,
  samePickerKeyList,
  splitPickerText,
  syncPickerValues,
  type PickerEmptyState,
  type PickerOption,
} from "./ui-picker-state";

const options: PickerOption[] = [
  { key: "mira", label: "Mira", meta: "scout", keywords: ["ranger"] },
  { key: "doc", label: "Doc", meta: "medic" },
  { key: 3, label: "Third" },
];

describe("picker key identity", () => {
  it("compares keys loosely but never equates null with undefined", () => {
    expect(samePickerKey(1, "1")).toBe(true);
    expect(samePickerKey("a", "A")).toBe(false);
    expect(samePickerKey(null, null)).toBe(true);
    expect(samePickerKey(null, undefined)).toBe(false);
    expect(samePickerKeyList([1, "b"], ["1", "b"])).toBe(true);
    expect(samePickerKeyList(["a"], ["a", "b"])).toBe(false);
  });

  it("trims, drops blanks, and dedupes keys case-insensitively", () => {
    expect(
      normalizePickerKeys([" alpha ", "ALPHA", "", " beta ", 7, 7, null, undefined]),
    ).toEqual(["alpha", "beta", 7]);
    expect(normalizePickerKeys(undefined)).toEqual([]);
  });
});

describe("picker catalog state", () => {
  it("expands string shorthand and dedupes only in multiple mode", () => {
    const items = ["alpha", { key: "Alpha", label: "A" }, { key: "beta", label: "B" }];
    expect(pickerAllItems(items, false)).toHaveLength(3);
    expect(pickerAllItems(items, true).map((option) => option.key)).toEqual([
      "alpha",
      "beta",
    ]);
    expect(pickerAllItems(undefined, false)).toEqual([]);
  });

  it("resolves selected options and trigger labels", () => {
    expect(pickerSelectedOption(options, "1")).toBeNull();
    expect(pickerSelectedOption(options, 3)?.label).toBe("Third");
    expect(pickerCustomLabel(options, "mira")).toBe("Mira");
    expect(pickerCustomLabel(options, "custom")).toBe("custom");
    expect(pickerCustomLabel(options, null)).toBe("");
    expect(pickerSelectedOption(options, "missing")).toBeNull();
  });

  it("filters by label, meta, key, and keywords", () => {
    expect(pickerFilteredOptions(options, "ranger").map((option) => option.key)).toEqual([
      "mira",
    ]);
    expect(pickerFilteredOptions(options, "MEDIC").map((option) => option.key)).toEqual([
      "doc",
    ]);
    expect(pickerFilteredOptions(options, "3").map((option) => option.key)).toEqual([3]);
    expect(pickerFilteredOptions(options, "")).toEqual(options);
  });

  it("drops chosen values, filters, and caps suggestions at 80", () => {
    const many = Array.from({ length: 100 }, (_, index) => ({
      key: `item-${index}`,
      label: `Item ${index}`,
    }));
    expect(pickerSuggestions(many, [], "")).toHaveLength(80);
    expect(pickerSuggestions(many, ["item-0"], "")[0].key).toBe("item-1");
    expect(pickerSuggestions(many, ["ITEM-1"], "item 2")[0].key).toBe("item-2");
  });
});

describe("picker value seeding", () => {
  it("only replaces live values when the incoming prop really changes", () => {
    const first = syncPickerValues([" alpha "], [], []);
    expect(first).toEqual({
      lastProp: ["alpha"],
      values: ["alpha"],
      changed: true,
    });

    const drift = syncPickerValues(["alpha"], first.lastProp, ["alpha", "beta"]);
    expect(drift.changed).toBe(false);
    expect(drift.values).toEqual(["alpha", "beta"]);

    const next = syncPickerValues([" gamma "], drift.lastProp, drift.values);
    expect(next.changed).toBe(true);
    expect(next.values).toEqual(["gamma"]);

    const same = syncPickerValues(["gamma"], next.lastProp, next.values);
    expect(same.changed).toBe(false);
    expect(same.values).toEqual(["gamma"]);
  });

  it("splits comma text into normalized keys", () => {
    expect(splitPickerText("alpha, beta ,, gamma")).toEqual([
      "alpha",
      "beta",
      "gamma",
    ]);
    expect(splitPickerText(" , ")).toEqual([]);
  });
});

describe("picker empty message", () => {
  const base: PickerEmptyState = {
    multiple: false,
    create: false,
    query: "",
    totalItems: 0,
    emptyText: "No options",
    noResultsText: "No matches",
  };

  it("distinguishes empty catalogs from filtered results", () => {
    expect(pickerEmptyMessage(base)).toBe("No options");
    expect(pickerEmptyMessage({ ...base, totalItems: 2 })).toBe("No matches");
    expect(pickerEmptyMessage({ ...base, multiple: true, totalItems: 2 })).toBe(
      "No matches",
    );
  });

  it("prompts for Enter only when multiple create has a query", () => {
    expect(
      pickerEmptyMessage({ ...base, multiple: true, create: true, query: "zz" }),
    ).toBe("press Enter to add");
    expect(pickerEmptyMessage({ ...base, multiple: true, query: "zz" })).toBe(
      "No matches",
    );
  });
});
