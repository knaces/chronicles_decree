import { describe, expect, it } from "vitest";
import { mergeConfig, normalizeProfile } from "../state/profile";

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

  it("removes cleared keys before applying the patch", () => {
    const merged = mergeConfig({ party: {}, history: {} }, { history: { main_turns: 10 } }, ["party"]);
    expect(merged).toEqual({ history: { main_turns: 10 } });
  });
});

describe("normalizeProfile", () => {
  it("defaults a fresh profile to an empty config object", () => {
    expect(normalizeProfile({ name: "" })).toEqual({ name: "", note: "", config: {} });
  });

  it("keeps object config and ignores junk", () => {
    expect(normalizeProfile({ name: "Knace", note: "meta", config: { a: 1 } })).toEqual({
      name: "Knace",
      note: "meta",
      config: { a: 1 },
    });
    expect(normalizeProfile({ name: "Knace", config: "nope" }).config).toEqual({});
  });
});
