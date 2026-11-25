import { describe, expect, it } from "vitest";
import {
  characterSourceKey,
  characterSourceLabel,
  displayName,
  scenarioLabel,
} from "./naming";

describe("scenarioLabel", () => {
  it("turns stored ids into human labels", () => {
    expect(scenarioLabel("direct_chat")).toBe("Direct Chat");
    expect(scenarioLabel("late_shift_slow_burn_1on1")).toBe("Late Shift Slow Burn 1on1");
    expect(scenarioLabel("knights_of_the_round_table")).toBe("Knights of the Round Table");
    expect(scenarioLabel("Star Trek 24th Century")).toBe("Star Trek 24th Century");
    expect(scenarioLabel("")).toBe("");
  });

  it("leans on displayName for entity prefixes", () => {
    expect(displayName("7L7_Tavern")).toBe("Tavern");
  });

  it("labels a character source consistently", () => {
    expect(characterSourceLabel(undefined)).toBe("user");
    expect(characterSourceLabel("universe:7L7_Harbor")).toBe("Harbor");
    expect(characterSourceLabel("manual")).toBe("manual");
    expect(characterSourceKey("universe:7L7_Harbor")).toBe("source:universe:7L7_Harbor");
  });
});
