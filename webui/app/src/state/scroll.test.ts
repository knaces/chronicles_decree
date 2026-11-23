import { describe, expect, it } from "vitest";
import {
  autoRebuildTurns,
  compressionKeep,
  effectiveScroll,
  loreBudgetFor,
  normalizeBudget,
  planPreview,
  resolveShares,
  sparseScroll,
} from "./scroll";

describe("scroll budget preview", () => {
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

  it("applies the simple formula at the ramp ends", () => {
    const small = resolveShares(8192, normalizeBudget({}));
    expect(small.scale).toBe(0);
    expect(small.reserved).toBeCloseTo(0.15, 5);
    expect(small.verbatim).toBeCloseTo(0.55, 5);
    expect(small.compression).toBeCloseTo(0.2, 5);

    const large = resolveShares(65536, normalizeBudget({}));
    expect(large.scale).toBe(1);
    expect(large.reserved).toBeCloseTo(0.2, 5);
    expect(large.verbatim).toBeCloseTo(0.45, 5);
    expect(large.compression).toBeCloseTo(0.25, 5);
  });

  it("collapses compression and summary for Traditional", () => {
    const shares = resolveShares(32768, normalizeBudget({ preset: "traditional" }));
    expect(shares.compression).toBe(0);
    expect(shares.summaryOn).toBe(false);
    expect(shares.reserved + shares.verbatim).toBeCloseTo(1, 5);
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

  it("honors advanced shares and clamps over-100 splits", () => {
    const shares = resolveShares(32768, normalizeBudget({
      mode: "advanced",
      shares: { reserved: 0.2, verbatim: 0.6, compression: 0.5 },
    }));
    expect(shares.reserved + shares.verbatim + shares.compression).toBeLessThanOrEqual(1.000001);
    expect(shares.warnings.length).toBe(1);
  });

  it("subtracts hard blocks before splitting AT", () => {
    const preview = planPreview(10000, normalizeBudget({ current_turn_tokens: 500 }), {
      instruct: 1000,
      recent: 2000,
      lore: 500,
    });
    expect(preview.hard.current_turn).toBe(500);
    expect(preview.at).toBe(10000 - 1000 - 500 - 2000 - 500);
    const sum =
      preview.targets.reserved +
      preview.targets.verbatim +
      preview.targets.compression +
      preview.targets.summary;
    expect(sum).toBe(preview.at);
  });

  it("defaults the living append cap and preserves a token-only side", () => {
    const defaults = normalizeBudget({});
    expect(defaults.lore_append_percent).toBe(20);
    expect(defaults.lore_append_tokens).toBe(0);

    const tokenOnly = normalizeBudget({ lore_append_tokens: 500, lore_append_percent: 0 });
    expect(tokenOnly.lore_append_tokens).toBe(500);
    expect(tokenOnly.lore_append_percent).toBe(0);
  });

  it("uses the smaller non-zero lore ceiling side", () => {
    expect(loreBudgetFor(40000, { lore_percent: 25 })).toBe(10000);
    expect(loreBudgetFor(40000, { lore_percent: 25, lore_tokens: 4000 })).toBe(4000);
    expect(loreBudgetFor(40000, { lore_percent: 25, lore_tokens: 60000 })).toBe(10000);
    expect(loreBudgetFor(40000, {})).toBe(0);
  });

  it("warns when hard blocks leave no history room", () => {
    const preview = planPreview(2000, normalizeBudget({}), { instruct: 3000 });
    expect(preview.at).toBe(0);
    expect(preview.warnings.length).toBeGreaterThan(0);
  });
});
