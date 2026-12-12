import { describe, expect, it } from "vitest";
import { UI_ID_MAX_LEN, isValidUiId, resolveUiId } from "./uiid";

describe("isValidUiId", () => {
  it("accepts the shipped ids and the length boundary", () => {
    for (const id of ["default", "react", "a", "x".repeat(UI_ID_MAX_LEN)]) {
      expect(isValidUiId(id)).toBe(true);
    }
  });

  it("rejects empty, uppercase, punctuation, and over-long ids", () => {
    for (const id of ["", "React", "1bad!", "x".repeat(UI_ID_MAX_LEN + 1)]) {
      expect(isValidUiId(id)).toBe(false);
    }
  });
});

describe("resolveUiId", () => {
  it("takes the first non-empty path segment", () => {
    expect(resolveUiId("/react/")).toBe("react");
    expect(resolveUiId("/react")).toBe("react");
    expect(resolveUiId("/react/chat/5")).toBe("react");
  });

  it("throws when the base url has no usable segment", () => {
    expect(() => resolveUiId("/")).toThrow();
    expect(() => resolveUiId("/Bad/")).toThrow();
  });
});
