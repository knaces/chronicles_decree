import { describe, expect, it } from "vitest";
import {
  filterCombobox,
  firstEnabledIndex,
  isComboboxOpenKey,
  lastEnabledIndex,
  moveComboboxActive,
  sameMenuPosition,
} from "./ui-combobox";

describe("combobox core", () => {
  it("filters by the supplied fields", () => {
    const items = [
      { label: "Mira", meta: "scout", keywords: ["ranger"] },
      { label: "Doc", meta: "medic" },
    ];
    expect(
      filterCombobox(items, "ranger", (item) => [item.label, item.meta, ...(item.keywords ?? [])]),
    ).toEqual([items[0]]);
    expect(filterCombobox(items, "", (item) => [item.label])).toEqual(items);
  });

  it("finds and moves around disabled items", () => {
    const items = [{ disabled: true }, {}, { disabled: true }, {}];
    expect(firstEnabledIndex(items)).toBe(1);
    expect(lastEnabledIndex(items)).toBe(3);
    expect(moveComboboxActive(items, 1, 1)).toBe(3);
    expect(moveComboboxActive(items, 3, 1)).toBe(1);
    expect(moveComboboxActive(items, 1, -1)).toBe(3);
    expect(moveComboboxActive([{ disabled: true }], 0, 1)).toBe(-1);
  });

  it("recognizes the keys that open a closed combobox", () => {
    for (const key of ["Enter", " ", "ArrowDown", "ArrowUp"]) {
      expect(isComboboxOpenKey(key)).toBe(true);
    }
    expect(isComboboxOpenKey("Escape")).toBe(false);
  });

  it("compares menu positions", () => {
    const a = { left: 1, width: 2, top: 3, bottom: null, maxHeight: 4 };
    expect(sameMenuPosition(a, { ...a })).toBe(true);
    expect(sameMenuPosition(a, { ...a, left: 9 })).toBe(false);
  });
});
