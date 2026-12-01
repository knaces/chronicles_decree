import { describe, expect, it } from "vitest";
import { formatCount, formatDateTime } from "./format";

describe("format helpers", () => {
  it("formats exact counts and the invalid fallback", () => {
    expect(formatCount(1234)).toBe((1234).toLocaleString());
    expect(formatCount(Number.NaN)).toBe("0");
  });

  it("formats unix seconds, milliseconds, and Date values as full date+time", () => {
    const seconds = 1_700_000_000;
    expect(formatDateTime(seconds)).toBe(new Date(seconds * 1000).toLocaleString());
    expect(formatDateTime(seconds * 1000, "ms")).toBe(new Date(seconds * 1000).toLocaleString());
    const date = new Date(seconds * 1000);
    expect(formatDateTime(date)).toBe(date.toLocaleString());
  });
});
