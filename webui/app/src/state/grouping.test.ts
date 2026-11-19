import { describe, expect, it } from "vitest";
import { effectiveInstructGrouping, normalizeInstructGrouping } from "./grouping";

describe("instruction grouping", () => {
  it("normalizes only string keys", () => {
    expect(
      normalizeInstructGrouping({
        instruct_system_header: "<rules>",
        instruct_system_footer: 3,
        other: "x",
      }),
    ).toEqual({ instruct_system_header: "<rules>" });
    expect(normalizeInstructGrouping(null)).toEqual({});
  });

  it("overrides defaults key by key and keeps explicit empties", () => {
    const base = {
      instruct_system_header: "<instructions>",
      instruct_system_footer: "</instructions>",
      instruct_scenario_header: "<scenario>",
    };
    const got = effectiveInstructGrouping(base, {
      instruct_system_header: "",
      instruct_scenario_footer: "</scenario>",
    });
    expect(got.instruct_system_header).toBe("");
    expect(got.instruct_system_footer).toBe("</instructions>");
    expect(got.instruct_scenario_footer).toBe("</scenario>");
  });

  it("returns the defaults when nothing is stored", () => {
    expect(effectiveInstructGrouping({ instruct_static_header: "<refs>" }, undefined)).toEqual({
      instruct_static_header: "<refs>",
    });
  });
});
