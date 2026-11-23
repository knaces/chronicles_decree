// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type { RegexRule, RegexRuleSet } from "../../api/types";
import "./regex-rules-editor";
import { validateRegexRules, withRuleIds } from "./regex-rules-editor";

/** Minimal valid from-provider rule. */
function fromRule(overrides: Partial<RegexRule> = {}): RegexRule {
  return {
    name: "r",
    targets: ["to_user_response"],
    find: "a",
    replace: "b",
    ...overrides,
  };
}

/** Minimal valid to-provider rule. */
function toRule(overrides: Partial<RegexRule> = {}): RegexRule {
  return {
    name: "r",
    targets: ["user_message"],
    find: "a",
    replace: "b",
    instruction: true,
    ...overrides,
  };
}

function set(overrides: Partial<RegexRuleSet> = {}): RegexRuleSet {
  return { from_provider: [], to_provider: [], ...overrides };
}

describe("validateRegexRules", () => {
  it("accepts both sections", () => {
    expect(
      validateRegexRules(
        set({
          from_provider: [fromRule({ boundary_begin: "<x>", boundary_end: "</x>" })],
          to_provider: [toRule({ history: true, older_than: -1 })],
        }),
      ),
    ).toBe("");
  });

  it("requires targets and a block group", () => {
    expect(validateRegexRules(set({ to_provider: [toRule({ targets: [] })] }))).toContain(
      "choose at least one target",
    );
    expect(
      validateRegexRules(
        set({ to_provider: [toRule({ instruction: false, lore: false, scenario: false, history: false })] }),
      ),
    ).toContain("choose at least one block group");
  });

  it("rejects a target from the other section", () => {
    expect(
      validateRegexRules(set({ from_provider: [fromRule({ targets: ["user_message"] })] })),
    ).toContain("target belongs to the other section");
  });

  it("requires both boundaries and -1-or-greater older_than", () => {
    expect(
      validateRegexRules(set({ from_provider: [fromRule({ boundary_begin: "<x>" })] })),
    ).toContain("set both boundaries or neither");
    expect(
      validateRegexRules(set({ to_provider: [toRule({ history: true, older_than: -2 })] })),
    ).toContain("older_than must be -1 or greater");
    expect(validateRegexRules(set({ to_provider: [toRule({ older_than: -1 })] }))).toBe("");
  });

  it("rejects older_than outside history", () => {
    expect(validateRegexRules(set({ to_provider: [toRule({ older_than: 2 })] }))).toContain(
      "older_than requires the history group",
    );
  });
});

describe("withRuleIds", () => {
  it("assigns ids only where missing", () => {
    const out = withRuleIds(
      set({ from_provider: [fromRule({ id: "rx_known" })], to_provider: [toRule()] }),
    );
    expect(out.from_provider?.[0].id).toBe("rx_known");
    expect(out.to_provider?.[0].id).toMatch(/^rx_/);
  });
});

describe("regex-rules-editor", () => {
  async function mount(rules: RegexRuleSet) {
    const el = document.createElement("regex-rules-editor") as HTMLElement & {
      rules: RegexRuleSet;
      updateComplete: Promise<unknown>;
      shadowRoot: ShadowRoot;
    };
    el.rules = rules;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
  }

  function group(el: HTMLElement & { shadowRoot: ShadowRoot }, index: number): HTMLElement {
    const groups = el.shadowRoot.querySelectorAll(".group");
    return groups[index] as HTMLElement;
  }

  function button(
    el: HTMLElement & { shadowRoot: ShadowRoot },
    text: string,
    groupIndex = 0,
  ): HTMLButtonElement {
    const found = [...group(el, groupIndex).querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === text,
    ) as HTMLButtonElement | undefined;
    if (!found) throw new Error(`button ${text} not found in group ${groupIndex}`);
    return found;
  }

  it("renders both sections", async () => {
    const el = await mount(set());
    expect(el.shadowRoot.textContent).toContain("from_provider");
    expect(el.shadowRoot.textContent).toContain("to_provider");
    expect(el.shadowRoot.textContent).toContain("destructive");
    document.body.innerHTML = "";
  });

  it("copies a rule within its section with a unique name", async () => {
    const el = await mount(set({ from_provider: [fromRule({ name: "image_tag" })] }));
    let changed: RegexRuleSet = set();
    el.addEventListener("rules-change", (event) => {
      changed = (event as CustomEvent<RegexRuleSet>).detail;
    });
    button(el, "expand all", 0).click();
    await el.updateComplete;
    button(el, "copy", 0).click();
    expect(changed.from_provider).toHaveLength(2);
    expect(changed.to_provider).toHaveLength(0);
    expect(changed.from_provider?.[0].name).toBe("image_tag");
    expect(changed.from_provider?.[1].name).toBe("image_tag COPY");
    expect(changed.from_provider?.[1].find).toBe("a");
    document.body.innerHTML = "";
  });

  it("copies to the other section with analogous targets", async () => {
    const el = await mount(set({ from_provider: [fromRule({ name: "image_tag" })] }));
    let changed: RegexRuleSet = set();
    el.addEventListener("rules-change", (event) => {
      changed = (event as CustomEvent<RegexRuleSet>).detail;
    });
    button(el, "expand all", 0).click();
    await el.updateComplete;
    button(el, "copy to to provider", 0).click();
    expect(changed.to_provider).toHaveLength(1);
    expect(changed.to_provider?.[0].targets).toEqual(["user_message"]);
    expect(changed.to_provider?.[0].boundary_begin).toBeUndefined();
    expect(changed.to_provider?.[0].instruction).toBe(true);
    document.body.innerHTML = "";
  });

  it("collapses and expands all rules", async () => {
    const el = await mount(set({ to_provider: [toRule()] }));
    button(el, "expand all", 1).click();
    await el.updateComplete;
    expect(el.shadowRoot.querySelector('input[placeholder="image raw $1"]')).not.toBeNull();
    button(el, "collapse all", 1).click();
    await el.updateComplete;
    expect(el.shadowRoot.querySelector('input[placeholder="image raw $1"]')).toBeNull();
    document.body.innerHTML = "";
  });

  it("disables older_than without the history group", async () => {
    const el = await mount(set({ to_provider: [toRule({ history: false })] }));
    button(el, "expand all", 1).click();
    await el.updateComplete;
    const age = el.shadowRoot.querySelector("input[type=number]") as HTMLInputElement;
    expect(age).not.toBeNull();
    expect(age.disabled).toBe(true);
    document.body.innerHTML = "";
  });
});
