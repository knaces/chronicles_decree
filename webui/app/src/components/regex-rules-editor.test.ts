// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type { RegexRule } from "../api/types";
import "./regex-rules-editor";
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

describe("regex-rules-editor", () => {
  async function mount(rules: RegexRule[]) {
    const el = document.createElement("regex-rules-editor") as HTMLElement & {
      rules: RegexRule[];
      updateComplete: Promise<unknown>;
      shadowRoot: ShadowRoot;
    };
    el.rules = rules;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
  }

  it("copies a rule after itself with a unique name", async () => {
    const el = await mount([rule({ name: "image_tag" })]);
    let changed: RegexRule[] = [];
    el.addEventListener("rules-change", (event) => {
      changed = (event as CustomEvent<RegexRule[]>).detail;
    });
    const copy = [...el.shadowRoot.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "copy",
    ) as HTMLButtonElement;
    copy.click();
    expect(changed).toHaveLength(2);
    expect(changed[0].name).toBe("image_tag");
    expect(changed[1].name).toBe("image_tag COPY");
    expect(changed[1].find).toBe("a");
    document.body.innerHTML = "";
  });

  it("shows the command field and the flag multiselect", async () => {
    const el = await mount([rule({ command: "image raw $1", flags: "is" })]);
    expect(el.shadowRoot.querySelector('input[placeholder="image raw $1"]')).not.toBeNull();
    const flags = el.shadowRoot.querySelector("ui-multiselect") as HTMLElement & {
      values: string[];
    };
    expect(flags).not.toBeNull();
    expect(flags.values).toEqual(["i", "s"]);
    document.body.innerHTML = "";
  });

  it("moves a rule to history when an older_than window is set", async () => {
    const el = await mount([rule({ scope: "all" })]);
    let changed: RegexRule[] = [];
    el.addEventListener("rules-change", (event) => {
      changed = (event as CustomEvent<RegexRule[]>).detail;
    });
    const age = [...el.shadowRoot.querySelectorAll("input[type=number]")][0] as HTMLInputElement;
    age.value = "2";
    age.dispatchEvent(new Event("change", { bubbles: true }));
    expect(changed[0].scope).toBe("history");
    expect(changed[0].older_than).toBe(2);
    document.body.innerHTML = "";
  });
});
