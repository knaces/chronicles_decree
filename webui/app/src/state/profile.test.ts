import { describe, expect, it } from "vitest";
import { mergeConfig, normalizeProfile } from "./profile";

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

  it("merges a partial domain and keeps its siblings", () => {
    const merged = mergeConfig(
      { image: { image_width: 1024, image_height: 1024 } },
      { image: { image_steps: 40 } },
    );
    expect(merged).toEqual({
      image: { image_width: 1024, image_height: 1024, image_steps: 40 },
    });
  });

  it("merges nested objects and replaces arrays", () => {
    const merged = mergeConfig(
      { generation: { adaptive: { enabled: true, pool_max: 32 } }, characters: ["a"] },
      { generation: { adaptive: { pool_max: 16 } }, characters: ["b"] },
    );
    expect(merged).toEqual({
      generation: { adaptive: { enabled: true, pool_max: 16 } },
      characters: ["b"],
    });
  });

  it("deletes a leaf with null and clear supports dotted paths", () => {
    const merged = mergeConfig(
      { image: { image_width: 1024, image_steps: 28 } },
      { image: { image_width: null } },
      ["image.image_steps"],
    );
    expect(merged).toEqual({ image: {} });
  });

  it("does not alias the existing config", () => {
    const existing = { image: { image_width: 1024 } };
    const merged = mergeConfig(existing, { image: { image_steps: 40 } });
    existing.image.image_width = 1;
    expect((merged.image as Record<string, unknown>).image_width).toBe(1024);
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
