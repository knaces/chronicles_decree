// Regex import and export (ui-collections-guided.md 6.4, 8.1, 11.2): parse and
// validate before any write, replace or merge deterministically, and export the
// persisted set as JSON.

import { describe, expect, it } from "vitest";
import type { RegexRule, RegexRuleSet } from "../../../api/entities";
import {
  mergeRegexRuleSets,
  parseRegexImport,
  regexExportJson,
} from "./import-export";

function fromRule(id: string, name: string): RegexRule {
  return { id, name, find: "x", replace: "", targets: ["to_user_response"], enabled: true };
}

function toRule(id: string, name: string): RegexRule {
  return {
    id,
    name,
    find: "x",
    replace: "",
    targets: ["user_message"],
    instruction: true,
    older_than: -1,
    enabled: true,
  };
}

describe("parseRegexImport", () => {
  it("accepts the object form and a bare array", () => {
    const object = parseRegexImport(
      JSON.stringify({ from_provider: [fromRule("rx_a", "alpha")], to_provider: [] }),
    );
    expect(object.from_provider?.[0]?.id).toBe("rx_a");

    const bare = parseRegexImport(JSON.stringify([fromRule("rx_b", "beta")]));
    expect(bare.from_provider?.[0]?.name).toBe("beta");
    expect(bare.to_provider).toEqual([]);
  });

  it("rejects non-JSON, non-sets, and invalid rules before any write", () => {
    expect(parseRegexImport("[]")).toEqual({ from_provider: [], to_provider: [] });
    expect(() => parseRegexImport("not json")).toThrow("not valid JSON");
    expect(() => parseRegexImport(JSON.stringify({ from_provider: "nope" }))).toThrow(
      "from_provider must be an array",
    );
    expect(() => parseRegexImport(JSON.stringify([{ name: "no find" }]))).toThrow(
      "find pattern",
    );
    expect(() => parseRegexImport(JSON.stringify([fromRule("rx_a", "a")].map((rule) => ({ ...rule, find: "" }))))).toThrow(
      "find is required",
    );
    expect(() =>
      parseRegexImport(JSON.stringify([{ ...fromRule("rx_a", "a"), targets: ["user_message"] }])),
    ).toThrow("A rule's targets must all be on one side");
  });
});

describe("mergeRegexRuleSets", () => {
  const base: RegexRuleSet = {
    from_provider: [fromRule("rx_a", "alpha")],
    to_provider: [toRule("rx_c", "gamma")],
  };

  it("replaces the whole set", () => {
    const incoming = parseRegexImport(JSON.stringify({ from_provider: [fromRule("rx_b", "beta")] }));
    const merged = mergeRegexRuleSets(base, incoming, "replace");
    expect(merged.from_provider?.map((rule) => rule.id)).toEqual(["rx_b"]);
    expect(merged.to_provider).toEqual([]);
  });

  it("appends with fresh ids on a collision and keeps both sections", () => {
    const incoming = parseRegexImport(
      JSON.stringify({
        from_provider: [fromRule("rx_a", "alpha copy")],
        to_provider: [toRule("rx_c", "gamma copy")],
      }),
    );
    const merged = mergeRegexRuleSets(base, incoming, "merge");
    expect(merged.from_provider?.map((rule) => rule.name)).toEqual([
      "alpha",
      "alpha copy",
    ]);
    expect(merged.to_provider?.map((rule) => rule.name)).toEqual(["gamma", "gamma copy"]);
    const ids = [...(merged.from_provider ?? []), ...(merged.to_provider ?? [])].map(
      (rule) => rule.id,
    );
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("regexExportJson", () => {
  it("serializes both sections of the persisted set", () => {
    const parsed = JSON.parse(
      regexExportJson({ from_provider: [fromRule("rx_a", "alpha")] }),
    ) as RegexRuleSet;
    expect(parsed.from_provider?.[0]?.name).toBe("alpha");
    expect(parsed.to_provider).toEqual([]);
  });
});
