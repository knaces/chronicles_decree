// The regex rule model (ui-collections-guided.md 6.4, 11.2): the ported ids,
// target flip, the validation matrix with the plan's cross-section copy, the two
// copy behaviours, the bulk transform, and the reorder helper.

import { describe, expect, it } from "vitest";
import type { RegexRule } from "../../../api/entities";
import {
  applyBulkRuleAction,
  blankRule,
  copyRuleToOtherSide,
  duplicateRule,
  flipTarget,
  locateRule,
  moveRule,
  newRuleId,
  nextRuleSelection,
  ruleIssue,
  validateRegexRules,
  withRuleIds,
} from "./rules";

function fromRule(id: string, name: string, extra: Partial<RegexRule> = {}): RegexRule {
  return { id, name, find: "x", replace: "", targets: ["to_user_response"], ...extra };
}

function toRule(id: string, name: string, extra: Partial<RegexRule> = {}): RegexRule {
  return {
    id,
    name,
    find: "x",
    replace: "",
    targets: ["user_message"],
    instruction: true,
    older_than: -1,
    ...extra,
  };
}

describe("regex ids", () => {
  it("assigns an id to every rule and never reuses a taken one", () => {
    const assigned = withRuleIds({
      from_provider: [
        fromRule("rx_a", "alpha"),
        { name: "beta", find: "y", replace: "" },
      ],
      to_provider: [],
    });
    expect(assigned.from_provider?.[0]?.id).toBe("rx_a");
    expect(assigned.from_provider?.[1]?.id).toMatch(/^rx_/);
    expect(assigned.from_provider?.[1]?.id).not.toBe("rx_a");

    const generated = newRuleId(["rx_a"]);
    expect(generated).toMatch(/^rx_/);
    expect(generated).not.toBe("rx_a");
  });

  it("locates a rule by id, then an id-less rule of the same name", () => {
    const latest = withRuleIds({
      from_provider: [{ name: "legacy", find: "y", replace: "" }],
      to_provider: [],
    });
    const raw = { from_provider: [{ name: "legacy", find: "y", replace: "" }], to_provider: [] };
    const target = latest.from_provider?.[0];
    expect(target).toBeDefined();
    expect(locateRule(latest.from_provider ?? [], raw.from_provider ?? [], target!)).toBe(0);
    expect(
      locateRule(latest.from_provider ?? [], raw.from_provider ?? [], fromRule("rx_zz", "other")),
    ).toBe(-1);
  });
});

describe("validateRegexRules", () => {
  it("accepts a valid rule on both sides", () => {
    expect(
      validateRegexRules({ from_provider: [fromRule("a", "alpha")], to_provider: [toRule("b", "beta")] }),
    ).toBe("");
  });

  it("covers the validation matrix with the Lit messages", () => {
    const cases: { rules: Parameters<typeof validateRegexRules>[0]; expected: string }[] = [
      {
        rules: { from_provider: [fromRule("a", "alpha", { find: "  " })] },
        expected: "from_provider alpha: find is required",
      },
      {
        rules: { from_provider: [fromRule("a", "alpha", { targets: [] })] },
        expected: "from_provider alpha: choose at least one target",
      },
      {
        rules: {
          from_provider: [fromRule("a", "alpha", { targets: ["user_message"] })],
        },
        expected:
          "from_provider alpha: A rule's targets must all be on one side. Copy the rule to the other section instead.",
      },
      {
        rules: { from_provider: [fromRule("a", "alpha", { older_than: -5 })] },
        expected: "from_provider alpha: older_than must be -1 or greater",
      },
      {
        rules: { to_provider: [toRule("b", "beta", { instruction: false, lore: false })] },
        expected: "to_provider beta: choose at least one block group",
      },
      {
        rules: {
          to_provider: [toRule("b", "beta", { history: false, older_than: 3 })],
        },
        expected: "to_provider beta: older_than requires the history group",
      },
      {
        rules: {
          from_provider: [fromRule("a", "alpha", { boundary_begin: "<x>", boundary_end: "" })],
        },
        expected: "from_provider alpha: set both boundaries or neither",
      },
      {
        rules: { from_provider: [fromRule("a", "alpha", { find: "([a-z" })] },
        expected: "from_provider alpha:",
      },
    ];
    for (const testCase of cases) {
      expect(validateRegexRules(testCase.rules)).toContain(testCase.expected);
    }
  });

  it("reports the field a draft error belongs to", () => {
    expect(ruleIssue("from_provider", fromRule("a", "alpha", { find: "" }))).toEqual({
      field: "find",
      message: "find is required",
    });
    expect(ruleIssue("from_provider", fromRule("a", "alpha"))).toBeNull();
  });
});

describe("regex target flips and copies", () => {
  it("flips every target pair", () => {
    expect(flipTarget("to_user_response")).toBe("user_message");
    expect(flipTarget("to_party_response")).toBe("party_message");
    expect(flipTarget("to_party_generation")).toBe("party_generation_request");
    expect(flipTarget("user_message")).toBe("to_user_response");
    expect(flipTarget("party_message")).toBe("to_party_response");
    expect(flipTarget("party_generation_request")).toBe("to_party_generation");
  });

  it("duplicates after the source with a unique name and a new id", () => {
    const set = { from_provider: [fromRule("rx_a", "alpha")], to_provider: [] };
    const result = duplicateRule(set, "from_provider", "rx_a");
    expect(result).not.toBeNull();
    expect(result?.side).toBe("from_provider");
    expect(result?.set.from_provider?.map((rule) => rule.name)).toEqual([
      "alpha",
      "alpha COPY",
    ]);
    expect(result?.set.from_provider?.[1]?.id).not.toBe("rx_a");

    const again = duplicateRule(result!.set, "from_provider", "rx_a");
    expect(again?.set.from_provider?.[1]?.name).toBe("alpha COPY 2");
  });

  it("copies across sections with flipped targets and the exact field deletions", () => {
    const set = {
      from_provider: [
        fromRule("rx_a", "alpha", { boundary_begin: "<b>", boundary_end: "</b>" }),
      ],
      to_provider: [],
    };
    const toOther = copyRuleToOtherSide(set, "from_provider", "rx_a");
    const copied = toOther?.set.to_provider?.[0];
    expect(copied?.name).toBe("alpha (to provider)");
    expect(copied?.targets).toEqual(["user_message"]);
    expect(copied?.boundary_begin).toBeUndefined();
    expect(copied?.boundary_end).toBeUndefined();
    expect(copied?.instruction).toBe(true);
    expect(copied?.older_than).toBe(-1);

    const back = copyRuleToOtherSide(toOther!.set, "to_provider", toOther!.id);
    const returned = back?.set.from_provider?.[1];
    expect(returned?.name).toBe("alpha (to provider) (from provider)");
    expect(returned?.instruction).toBeUndefined();
    expect(returned?.lore).toBeUndefined();
    expect(returned?.scenario).toBeUndefined();
    expect(returned?.history).toBeUndefined();
    expect(returned?.older_than).toBeUndefined();
  });
});

describe("regex set transforms", () => {
  it("applies one bulk action across both sections", () => {
    const set = {
      from_provider: [fromRule("rx_a", "alpha"), fromRule("rx_b", "beta")],
      to_provider: [toRule("rx_c", "gamma")],
    };
    const enabled = applyBulkRuleAction(set, "enable", [
      { side: "from_provider", id: "rx_a" },
      { side: "to_provider", id: "rx_c" },
    ]);
    expect(enabled.from_provider?.[0]?.enabled).toBe(true);
    expect(enabled.from_provider?.[1]?.enabled).toBeUndefined();
    expect(enabled.to_provider?.[0]?.enabled).toBe(true);

    const deleted = applyBulkRuleAction(set, "delete", [
      { side: "from_provider", id: "rx_a" },
    ]);
    expect(deleted.from_provider?.map((rule) => rule.id)).toEqual(["rx_b"]);
    expect(deleted.to_provider).toHaveLength(1);
  });

  it("moves a rule inside its section and refuses the ends", () => {
    const set = {
      from_provider: [fromRule("rx_a", "alpha"), fromRule("rx_b", "beta")],
      to_provider: [],
    };
    const moved = moveRule(set, "from_provider", "rx_a", 1);
    expect(moved?.from_provider?.map((rule) => rule.id)).toEqual(["rx_b", "rx_a"]);
    expect(moveRule(set, "from_provider", "rx_a", -1)).toBeNull();
    expect(moveRule(set, "from_provider", "rx_b", 1)).toBeNull();
  });

  it("resolves the next selection after a delete", () => {
    const set = {
      from_provider: [fromRule("rx_a", "alpha"), fromRule("rx_b", "beta")],
      to_provider: [toRule("rx_c", "gamma")],
    };
    expect(nextRuleSelection(set, "from_provider", "rx_a")).toBe("rx:from_provider:rx_b");
    expect(nextRuleSelection(set, "from_provider", "rx_b")).toBe("rx:from_provider:rx_a");
    expect(nextRuleSelection(set, "from_provider", "rx_gone")).toBeNull();
    expect(nextRuleSelection({ from_provider: [fromRule("rx_a", "alpha")] }, "from_provider", "rx_a")).toBeNull();
  });

  it("builds the section's blank rule", () => {
    const from = blankRule("from_provider", ["rx_a"]);
    expect(from.targets).toEqual(["to_user_response"]);
    expect(from.boundary_begin).toBe("");
    expect(from.enabled).toBe(true);
    expect(from.id).toMatch(/^rx_/);
    const to = blankRule("to_provider", []);
    expect(to.targets).toEqual(["user_message"]);
    expect(to.instruction).toBe(true);
    expect(to.older_than).toBe(-1);
    expect(to.history).toBe(false);
  });
});
