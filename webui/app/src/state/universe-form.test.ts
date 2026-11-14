import { describe, expect, it } from "vitest";
import { parseJsonArray, validateCardNames } from "./universe-form";

describe("universe form helpers", () => {
  it("parses JSON arrays and rejects non-arrays", () => {
    expect(parseJsonArray("", "instructions")).toEqual([]);
    expect(parseJsonArray(`[{"name":"a"}]`, "instructions")).toEqual([{ name: "a" }]);
    expect(() => parseJsonArray("{}", "instructions")).toThrow(/expected a JSON array/);
    expect(() => parseJsonArray("[", "instructions")).toThrow(/invalid JSON/);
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
