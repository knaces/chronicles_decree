import { describe, expect, it } from "vitest";
import {
  autoRebuildTurns,
  compressionKeep,
  effectiveScroll,
  normalizeBudget,
} from "./scroll";

describe("scroll settings", () => {
  it("maps compression levels to keep rates", () => {
    expect(compressionKeep("high")).toBe(0.5);
    expect(compressionKeep("middle")).toBe(0.65);
    expect(compressionKeep("low")).toBe(0.8);
    expect(compressionKeep("off")).toBe(0);
  });

  it("sizes rebuild turns from the max context window", () => {
    expect(autoRebuildTurns(8192)).toBe(4);
    expect(autoRebuildTurns(32768)).toBe(8);
    expect(autoRebuildTurns(48000)).toBe(12);
    expect(autoRebuildTurns(131072)).toBe(32);
  });

  it("reads the seeded stored scroll without mirroring the shipped file", () => {
    const stored = effectiveScroll({
      turn_grouping: "party_rows",
      cache: { ttl_secs: 3600 },
      budget: { recent_rounds: 8 },
    } as never);
    expect(stored.turn_grouping).toBe("party_rows");
    expect(stored.party_turn_grouping).toBe("party_rows");
    expect(stored.cache.ttl_secs).toBe(3600);
    expect(stored.cache.death_secs).toBeUndefined();
    expect(stored.budget.recent_rounds).toBe(8);
    expect(stored.budget.mode).toBe("simple");
  });

  it("defaults the living append cap and preserves a token-only side", () => {
    const defaults = normalizeBudget({});
    expect(defaults.lore_append_percent).toBe(20);
    expect(defaults.lore_append_tokens).toBe(0);

    const tokenOnly = normalizeBudget({ lore_append_tokens: 500, lore_append_percent: 0 });
    expect(tokenOnly.lore_append_tokens).toBe(500);
    expect(tokenOnly.lore_append_percent).toBe(0);
  });
});
