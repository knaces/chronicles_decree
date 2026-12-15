// Identity display (ui-collections-guided.md 6.1): strip one leading code for a
// label; never build one in the browser.

import { describe, expect, it } from "vitest";
import { displayName, IDENTITY_PREFIX } from "./identity";

describe("identity display", () => {
  it("strips a 3-char day code and an optional slot char", () => {
    expect(displayName("7L7_Mira")).toBe("Mira");
    expect(displayName("7L70_Mira")).toBe("Mira");
    expect(displayName("ABC_Harbor")).toBe("Harbor");
  });

  it("leaves an unprefixed display name untouched", () => {
    expect(displayName("Mira")).toBe("Mira");
    expect(displayName("lower_case")).toBe("lower_case");
    expect(displayName("")).toBe("");
    expect(displayName(null)).toBe("");
    expect(displayName(undefined)).toBe("");
  });

  it("uses a stateless prefix pattern so repeated labels never drift", () => {
    expect(IDENTITY_PREFIX.test("7L7_Mira")).toBe(true);
    expect(IDENTITY_PREFIX.test("7L7_Mira")).toBe(true);
    expect(IDENTITY_PREFIX.test("Mira")).toBe(false);
    expect(displayName("7L7_Mira")).toBe(displayName("7L7_Mira"));
  });
});
