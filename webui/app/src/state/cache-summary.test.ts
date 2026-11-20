import { describe, expect, it } from "vitest";
import { cacheSummary, formatCacheRatio } from "./cache-summary";

describe("cache summary", () => {
  it("returns null without prompt metadata", () => {
    expect(cacheSummary(null)).toBeNull();
    expect(formatCacheRatio(null)).toBe("—");
  });

  it("computes the read share against read + creation", () => {
    const summary = cacheSummary({
      prompt_tokens: 2000,
      cache_read_tokens: 1500,
      cache_creation_tokens: 500,
      source: "usage",
    });
    expect(summary?.ratio).toBeCloseTo(0.75);
    expect(summary?.promptRatio).toBeCloseTo(0.75);
    expect(summary?.reported).toBe(true);
    expect(summary?.source).toBe("usage");
    expect(formatCacheRatio(summary)).toBe("75%");
  });

  it("reports creation-only prompts as a zero hit rate", () => {
    const summary = cacheSummary({ prompt_tokens: 900, cache_creation_tokens: 900, source: "usage" });
    expect(summary?.ratio).toBe(0);
    expect(formatCacheRatio(summary)).toBe("0%");
  });

  it("marks estimate-only prompts as unreported", () => {
    const summary = cacheSummary({ prompt_tokens: 1200, source: "estimate" });
    expect(summary?.reported).toBe(false);
    expect(summary?.ratio).toBeNull();
    expect(summary?.source).toBe("estimate");
  });

  it("does not exceed a 100% prompt share", () => {
    const summary = cacheSummary({ prompt_tokens: 100, cache_read_tokens: 300, source: "usage" });
    expect(summary?.promptRatio).toBe(1);
    expect(summary?.ratio).toBe(1);
  });
});
