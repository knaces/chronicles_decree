import { describe, expect, it } from "vitest";
import { defaultHistoryConfig, normalizeHistoryConfig } from "./history";

describe("history config", () => {
  it("returns defaults for junk", () => {
    expect(normalizeHistoryConfig(null)).toEqual(defaultHistoryConfig);
    expect(normalizeHistoryConfig("nope")).toEqual(defaultHistoryConfig);
  });

  it("clamps pull windows and keeps a valid filter", () => {
    const cfg = normalizeHistoryConfig({
      main_turns: 9999,
      older_turns: 5,
      main_images: 1,
      older_images: 999,
      default_filter: "party",
    });
    expect(cfg.main_turns).toBe(500);
    expect(cfg.older_turns).toBe(25);
    expect(cfg.main_images).toBe(10);
    expect(cfg.older_images).toBe(200);
    expect(cfg.default_filter).toBe("party");
  });

  it("rejects an unknown filter", () => {
    expect(normalizeHistoryConfig({ default_filter: "system" }).default_filter).toBe("all");
  });
});
