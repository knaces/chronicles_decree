import { describe, expect, it } from "vitest";
import type { LorebookSpec } from "../api/types";
import { entryMeta, entryTags } from "./lorebook-filter";

describe("lorebook entry filters", () => {
  it("classifies turn, keyword/BM25, and probability triggers", () => {
    expect(entryTags({ description: "x", on_turn_count: 1 })).toEqual(["turn"]);
    expect(
      entryTags({ description: "x", match: { keyword: { list: ["a"] } } }),
    ).toEqual(["keyword"]);
    expect(
      entryTags({ description: "x", match: { score_match: { enabled: true } } }),
    ).toEqual(["keyword"]);
    expect(entryTags({ description: "x", probability: 25 })).toEqual(["probability"]);
    expect(entryTags({ description: "x" })).toEqual([]);
  });

  it("summarizes the active trigger methods", () => {
    expect(entryMeta({ description: "x", on_turn_count: 2 })).toBe("every 2 turns");
    const spec: LorebookSpec = {
      description: "x",
      match: { keyword: { list: ["a", "b"] }, score_match: { enabled: true } },
      probability: 25,
    };
    expect(entryMeta(spec)).toBe("2 keywords · BM25 · 25% chance");
    expect(entryMeta({ description: "x" })).toBe("always on (no trigger)");
  });
});
