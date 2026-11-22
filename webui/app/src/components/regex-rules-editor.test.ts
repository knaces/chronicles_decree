import { describe, expect, it } from "vitest";
import type { RegexRule } from "../api/types";
import { validateRegexRules } from "./regex-rules-editor";

/** Minimal valid rule; each test overrides the field it exercises. */
function rule(overrides: Partial<RegexRule> = {}): RegexRule {
  return { name: "r", find: "a", replace: "b", direction: "inbound", ...overrides };
}

describe("validateRegexRules", () => {
  it("accepts a history rule with an older_than window", () => {
    expect(validateRegexRules([rule({ scope: "history", older_than: 2 })])).toBe("");
  });

  it("rejects older_than outside history scope", () => {
    expect(validateRegexRules([rule({ scope: "all", older_than: 2 })])).toContain(
      "older_than requires scope history",
    );
    expect(validateRegexRules([rule({ scope: "prompt", older_than: 1 })])).toContain(
      "older_than requires scope history",
    );
  });

  it("rejects negative windows and unknown scopes", () => {
    expect(validateRegexRules([rule({ scope: "history", older_than: -1 })])).toContain(
      "older_than must be 0 or greater",
    );
    expect(validateRegexRules([rule({ scope: "sideways" as RegexRule["scope"] })])).toContain(
      "scope must be all, history, or prompt",
    );
  });
});
