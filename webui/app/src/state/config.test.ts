import { describe, expect, it } from "vitest";
import { mergeConfig } from "../state/config";

describe("mergeConfig", () => {
  it("preserves unrelated keys", () => {
    const existing = { compressor: { enabled: true }, unknown: 42 };
    const merged = mergeConfig(existing, { party: { enabled: false } });
    expect(merged.compressor).toEqual({ enabled: true });
    expect(merged.unknown).toBe(42);
    expect(merged.party).toEqual({ enabled: false });
  });

  it("handles a missing config", () => {
    expect(mergeConfig(undefined, { characters: ["Mira"] })).toEqual({ characters: ["Mira"] });
  });

  it("lets the patch win on key collisions", () => {
    expect(mergeConfig({ party: { chain_limit: 4 } }, { party: { chain_limit: 2 } })).toEqual({
      party: { chain_limit: 2 },
    });
  });
});
