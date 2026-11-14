import { describe, expect, it } from "vitest";
import { nextWindowLimit, tailStart, TURN_WINDOW } from "./windowed";

describe("windowed turn rendering", () => {
  it("shows the newest slice and no older offset when the list is short", () => {
    expect(tailStart(0, TURN_WINDOW)).toBe(0);
    expect(tailStart(5, TURN_WINDOW)).toBe(0);
    expect(tailStart(120, TURN_WINDOW)).toBe(0);
  });

  it("hides older turns once the list exceeds the window", () => {
    expect(tailStart(121, 120)).toBe(1);
    expect(tailStart(2000, 120)).toBe(1880);
  });

  it("grows the window without exceeding the total", () => {
    expect(nextWindowLimit(120, 2000)).toBe(240);
    expect(nextWindowLimit(120, 200)).toBe(200);
    expect(nextWindowLimit(200, 200)).toBe(200);
  });
});
