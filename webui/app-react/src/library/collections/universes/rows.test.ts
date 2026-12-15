// Universe list projection (ui-collections-guided.md 6.1/6.7): row meta and
// badges, source/tag filter chips, grouped filtering, and the sort menu.

import { describe, expect, it } from "vitest";
import type { UniverseSummary } from "../../../api/entities";
import {
  UNIVERSE_SORTS,
  universeFilters,
  universeListItems,
  visibleUniverseItems,
} from "./rows";

function summary(overrides: Partial<UniverseSummary> = {}): UniverseSummary {
  return {
    name: "7L7_Harbor",
    note: "A harbor.",
    tags: ["noir"],
    instruction_sets: 2,
    scenarios: 1,
    source: "user",
    ...overrides,
  };
}

describe("universe rows", () => {
  it("builds the 64px row content", () => {
    const [row] = universeListItems([summary()]);
    expect(row?.title).toBe("Harbor");
    expect(row?.meta).toBe("2 instructions / 1 scenario");
    expect(row?.badges).toEqual(["user", "noir"]);
  });

  it("offers source and tag chips with counts", () => {
    const items = universeListItems([
      summary(),
      summary({ name: "7L7_Isles", tags: [], source: "template" }),
    ]);
    const chips = universeFilters(items);
    expect(chips.find((chip) => chip.id === "source:user")?.count).toBe(1);
    expect(chips.find((chip) => chip.id === "source:template")?.count).toBe(1);
    expect(chips.find((chip) => chip.id === "tag:noir")?.count).toBe(1);
    expect(chips.some((chip) => (chip.count ?? 0) === 0)).toBe(false);
  });

  it("ANDs filter groups and ORs within a group", () => {
    const items = universeListItems([
      summary(),
      summary({ name: "7L7_Isles", tags: ["sea"], source: "template" }),
      summary({ name: "7L7_Dust", tags: ["noir"], source: "template" }),
    ]);
    expect(visibleUniverseItems(items, "", ["source:template"], "name-asc")).toHaveLength(2);
    expect(
      visibleUniverseItems(items, "", ["source:template", "tag:noir"], "name-asc").map(
        (row) => row.title,
      ),
    ).toEqual(["Dust"]);
    expect(
      visibleUniverseItems(items, "", ["tag:noir", "tag:sea"], "name-asc"),
    ).toHaveLength(3);
  });

  it("searches the name, note, and tags", () => {
    const items = universeListItems([
      summary(),
      summary({ name: "7L7_Isles", note: "Sea routes.", tags: [] }),
    ]);
    expect(visibleUniverseItems(items, "harbor", [], "name-asc").map((row) => row.title)).toEqual([
      "Harbor",
    ]);
    expect(visibleUniverseItems(items, "sea routes", [], "name-asc").map((row) => row.title)).toEqual([
      "Isles",
    ]);
  });

  it("sorts by name and by the two counts", () => {
    const items = universeListItems([
      summary({ name: "7L7_B", instruction_sets: 1, scenarios: 9 }),
      summary({ name: "7L7_A", instruction_sets: 5, scenarios: 2 }),
    ]);
    expect(visibleUniverseItems(items, "", [], "name-asc").map((row) => row.title)).toEqual([
      "A",
      "B",
    ]);
    expect(visibleUniverseItems(items, "", [], "name-desc").map((row) => row.title)).toEqual([
      "B",
      "A",
    ]);
    expect(visibleUniverseItems(items, "", [], "instructions")[0]?.title).toBe("A");
    expect(visibleUniverseItems(items, "", [], "scenarios")[0]?.title).toBe("B");
    expect(UNIVERSE_SORTS.map((option) => option.id)).toEqual([
      "name-asc",
      "name-desc",
      "instructions",
      "scenarios",
    ]);
  });
});
