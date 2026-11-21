import { describe, expect, it } from "vitest";
import {
  NARROW_LAYOUT_QUERY,
  enterSendsPrompt,
  isCoarsePointer,
  isNarrowLayout,
} from "./viewport";

describe("viewport helpers", () => {
  it("treats 900px as the drawer breakpoint", () => {
    expect(NARROW_LAYOUT_QUERY).toBe("(max-width: 900px)");
    expect(isNarrowLayout((query) => query === NARROW_LAYOUT_QUERY)).toBe(true);
    expect(isNarrowLayout(() => false)).toBe(false);
  });

  it("detects a touch-first pointer", () => {
    expect(isCoarsePointer((query) => query === "(pointer: coarse)")).toBe(true);
    expect(isCoarsePointer(() => false)).toBe(false);
  });

  it("sends on Enter only for a fine pointer", () => {
    expect(enterSendsPrompt(() => false)).toBe(true);
    expect(enterSendsPrompt((query) => query === "(pointer: coarse)")).toBe(false);
  });
});
