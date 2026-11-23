import { describe, expect, it } from "vitest";
import {
  autoRebuildTurns,
  compressionKeep,
  effectiveScroll,
  normalizeBudget,
  sparseScroll,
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

  it("saves only the values that differ from the shipped defaults", () => {
    const defaults = effectiveScroll(
      {
        user: {
          scroll: {
            turn_grouping: "full_round",
            budget: { mode: "simple", recent_rounds: 4 },
          },
        },
      } as never,
      undefined,
    );
    const stored = effectiveScroll(null, {
      budget: { recent_rounds: 8 },
    } as never);
    const sparse = sparseScroll(stored, defaults);
    expect(sparse.budget?.recent_rounds).toBe(8);
    expect(sparse.budget?.mode).toBeUndefined();
    expect(sparse.turn_grouping).toBeUndefined();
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
