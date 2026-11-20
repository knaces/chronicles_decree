import { describe, expect, it } from "vitest";
import {
  ACTIVITY_MAX,
  ACTIVITY_MIN,
  LAYOUT_DEFAULTS,
  PARTY_MAX,
  PARTY_MIN,
  PROMPT_MAX,
  PROMPT_MIN,
  normalizeLayout,
  railKeyWidth,
} from "./layout";

describe("normalizeLayout", () => {
  it("defaults missing values", () => {
    expect(normalizeLayout(undefined)).toEqual(LAYOUT_DEFAULTS);
    expect(normalizeLayout({})).toEqual(LAYOUT_DEFAULTS);
    expect(normalizeLayout("nope")).toEqual(LAYOUT_DEFAULTS);
  });

  it("accepts snake_case and camelCase", () => {
    expect(
      normalizeLayout({ party_width: 320, activity_width: 300, prompt_height: 200 }),
    ).toEqual({
      partyWidth: 320,
      activityWidth: 300,
      promptHeight: 200,
      imagesCollapsed: false,
    });
    expect(normalizeLayout({ partyWidth: 320, activityWidth: 300, promptHeight: 200 })).toEqual({
      partyWidth: 320,
      activityWidth: 300,
      promptHeight: 200,
      imagesCollapsed: false,
    });
  });

  it("clamps out-of-range values and rounds", () => {
    expect(
      normalizeLayout({ party_width: 10, activity_width: 9999, prompt_height: 9999 }),
    ).toEqual({
      partyWidth: PARTY_MIN,
      activityWidth: ACTIVITY_MAX,
      promptHeight: PROMPT_MAX,
      imagesCollapsed: false,
    });
    expect(
      normalizeLayout({ party_width: 310.6, activity_width: "280", prompt_height: 99.4 }),
    ).toEqual({
      partyWidth: 311,
      activityWidth: 280,
      promptHeight: 99,
      imagesCollapsed: false,
    });
    expect(normalizeLayout({ prompt_height: 10 }).promptHeight).toBe(PROMPT_MIN);
  });

  it("falls back on junk values", () => {
    expect(
      normalizeLayout({ party_width: "wide", activity_width: null, prompt_height: "tall" }),
    ).toEqual(LAYOUT_DEFAULTS);
  });
});

describe("railKeyWidth", () => {
  it("moves the party divider with the arrow keys", () => {
    expect(railKeyWidth("party", "ArrowLeft", 300)).toBe(290);
    expect(railKeyWidth("party", "ArrowRight", 300)).toBe(310);
    expect(railKeyWidth("party", "Home", 300)).toBe(PARTY_MIN);
    expect(railKeyWidth("party", "End", 300)).toBe(PARTY_MAX);
  });

  it("moves the activity divider in the opposite direction", () => {
    expect(railKeyWidth("activity", "ArrowLeft", 300)).toBe(310);
    expect(railKeyWidth("activity", "ArrowRight", 300)).toBe(290);
    expect(railKeyWidth("activity", "Home", 300)).toBe(ACTIVITY_MIN);
    expect(railKeyWidth("activity", "End", 300)).toBe(ACTIVITY_MAX);
  });

  it("clamps at the bounds and ignores other keys", () => {
    expect(railKeyWidth("party", "ArrowLeft", PARTY_MIN)).toBe(PARTY_MIN);
    expect(railKeyWidth("activity", "ArrowRight", ACTIVITY_MIN)).toBe(ACTIVITY_MIN);
    expect(railKeyWidth("party", "Enter", 300)).toBeNull();
    expect(railKeyWidth("activity", "Tab", 300)).toBeNull();
  });
});
