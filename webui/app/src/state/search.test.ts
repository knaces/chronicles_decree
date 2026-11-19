import { describe, expect, it } from "vitest";
import { matchesSearch } from "./search";

describe("matchesSearch", () => {
  it("matches every row for an empty or whitespace query", () => {
    expect(matchesSearch(["anything"], "")).toBe(true);
    expect(matchesSearch([], "   ")).toBe(true);
  });

  it("matches any field case-insensitively", () => {
    expect(matchesSearch(["Mira", "note"], "mira")).toBe(true);
    expect(matchesSearch(["Mira", "a NOTE"], "note")).toBe(true);
    expect(matchesSearch(["Mira", "note"], "absent")).toBe(false);
  });

  it("matches numbers by their string form", () => {
    expect(matchesSearch([12, "chat"], "12")).toBe(true);
  });

  it("ignores null and undefined fields", () => {
    expect(matchesSearch([null, undefined, "hit"], "hit")).toBe(true);
    expect(matchesSearch([null, undefined], "x")).toBe(false);
  });

  it("does not match across field boundaries", () => {
    expect(matchesSearch(["alpha", "beta"], "alpha beta")).toBe(false);
  });
});
