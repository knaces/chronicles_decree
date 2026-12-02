import { describe, expect, it } from "vitest";
import { seedLabel, seedStatusText, seedSummary, seedValueText } from "./seeds";
import type { SeedStatus } from "../api/types";

function seed(partial: Partial<SeedStatus> & { id: string }): SeedStatus {
  return {
    status: "seeded",
    source: "configs/profile.json#profile." + partial.id,
    source_version: "v1",
    outdated: false,
    ...partial,
  };
}

describe("seedLabel", () => {
  it("names known units and falls back to the id", () => {
    expect(seedLabel("party")).toBe("Party structure");
    expect(seedLabel("preset.regex")).toBe("preset.regex");
  });
});

describe("seedStatusText", () => {
  it("reports edited, missing, and seeded", () => {
    expect(seedStatusText(seed({ id: "image", status: "edited" }))).toBe("edited");
    expect(seedStatusText(seed({ id: "image", status: "missing" }))).toBe("not seeded");
    expect(seedStatusText(seed({ id: "image" }))).toBe("seeded");
  });

  it("lets an outdated origin win over edited", () => {
    expect(seedStatusText(seed({ id: "image", status: "edited", outdated: true }))).toBe(
      "update available",
    );
  });
});

describe("seedSummary", () => {
  it("counts edited and outdated units", () => {
    const summary = seedSummary([
      seed({ id: "image", status: "edited" }),
      seed({ id: "party", outdated: true }),
      seed({ id: "history" }),
    ]);
    expect(summary).toEqual({ total: 3, edited: 1, outdated: 1 });
  });

  it("handles an empty catalog", () => {
    expect(seedSummary([])).toEqual({ total: 0, edited: 0, outdated: 0 });
  });
});

describe("seedValueText", () => {
  it("labels unset and empty values", () => {
    expect(seedValueText(undefined)).toBe("(not set)");
    expect(seedValueText(null)).toBe("(not set)");
    expect(seedValueText("")).toBe("(empty)");
  });

  it("renders scalars and arrays for the diff", () => {
    expect(seedValueText(30)).toBe("30");
    expect(seedValueText(false)).toBe("false");
    expect(seedValueText(["a", "b"])).toBe('[\n  "a",\n  "b"\n]');
  });
});
