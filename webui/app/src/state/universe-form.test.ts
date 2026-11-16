import { describe, expect, it } from "vitest";
import { expandDelimiters, parseJsonArray, validateCardNames } from "./universe-form";

describe("universe form helpers", () => {
  it("parses JSON arrays and rejects non-arrays", () => {
    expect(parseJsonArray("", "instructions")).toEqual([]);
    expect(parseJsonArray(`[{"name":"a"}]`, "instructions")).toEqual([{ name: "a" }]);
    expect(() => parseJsonArray("{}", "instructions")).toThrow(/expected a JSON array/);
    expect(() => parseJsonArray("[", "instructions")).toThrow(/invalid JSON/);
  });

  it("expands <<< >>> text blocks before parsing", () => {
    expect(expandDelimiters(`<<<He said "hi" \\ and left.>>>`)).toBe(
      JSON.stringify(`He said "hi" \\ and left.`),
    );
    expect(parseJsonArray(`[<<<line one\nline two>>>]`, "instructions")).toEqual([
      "line one\nline two",
    ]);
    // Delimiters inside a normal string stay literal.
    expect(parseJsonArray(`["a <<< b >>> c"]`, "instructions")).toEqual(["a <<< b >>> c"]);
    // Comments inside a block are content, not comments.
    expect(parseJsonArray(`[<<<see http://x//y and /* keep */>>>]`, "instructions")).toEqual([
      "see http://x//y and /* keep */",
    ]);
    expect(() => parseJsonArray(`[<<<no end]`, "instructions")).toThrow(/unterminated/);
  });

  it("requires names and rejects duplicates across sections", () => {
    expect(validateCardNames([], [], [])).toBeNull();
    expect(validateCardNames([{ name: "rules" }], [], [])).toBeNull();
    expect(validateCardNames([{ name: "  " }], [], [])).toContain("name is required");
    expect(validateCardNames([{ name: "rules" }], [{ name: "rules" }], [])).toContain(
      "duplicate name",
    );
    expect(validateCardNames([], [], [{ name: "rules" }, { name: "rules" }])).toContain(
      "duplicate name",
    );
  });
});
