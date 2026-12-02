import { afterEach, describe, expect, it, vi } from "vitest";
import "./instruction-scope";
import {
  InstructionScope,
  allScopes,
  formScope,
  scopeKeys,
  scopeSelection,
  scopeSummary,
} from "./instruction-scope";

function mount(): InstructionScope {
  const el = document.createElement("instruction-scope") as InstructionScope;
  document.body.appendChild(el);
  return el;
}

function checks(el: InstructionScope): HTMLInputElement[] {
  return [...el.shadowRoot!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("instruction scope", () => {
  it("renders the shared labels with every surface selected by default", async () => {
    const el = mount();
    await el.updateComplete;
    const rows = [...el.shadowRoot!.querySelectorAll(".check-row")];
    expect(rows.map((row) => row.textContent?.trim())).toEqual([
      "user (main reply)",
      "party generation",
      "universe reaction",
    ]);
    expect(checks(el).map((input) => input.checked)).toEqual([true, true, true]);
  });

  it("emits the canonical selection and clamps a cleared set back to all", async () => {
    const el = mount();
    const seen: string[][] = [];
    el.addEventListener("scope-change", (e) =>
      seen.push((e as CustomEvent<string[]>).detail),
    );
    await el.updateComplete;

    const inputs = checks(el);
    inputs[1].checked = false;
    inputs[1].dispatchEvent(new Event("change", { bubbles: true }));
    await el.updateComplete;
    expect(seen.at(-1)).toEqual(["user", "universe"]);
    expect(checks(el).map((input) => input.checked)).toEqual([true, false, true]);

    inputs[0].checked = false;
    inputs[0].dispatchEvent(new Event("change", { bubbles: true }));
    inputs[2].checked = false;
    inputs[2].dispatchEvent(new Event("change", { bubbles: true }));
    await el.updateComplete;
    expect(seen.at(-1)).toEqual(["user", "party", "universe"]);
    expect(checks(el).map((input) => input.checked)).toEqual([true, true, true]);
  });

  it("reads the canonical selection from a host form", async () => {
    const form = document.createElement("form");
    const el = document.createElement("instruction-scope") as InstructionScope;
    form.appendChild(el);
    document.body.appendChild(form);
    await el.updateComplete;
    expect(formScope(form)).toEqual(["user", "party", "universe"]);

    const inputs = checks(el);
    inputs[1].checked = false;
    inputs[1].dispatchEvent(new Event("change", { bubbles: true }));
    await el.updateComplete;
    expect(formScope(form)).toEqual(["user", "universe"]);
  });

  it("normalizes empty, duplicate, and reordered selections", () => {
    expect(allScopes()).toEqual(["user", "party", "universe"]);
    expect(scopeSelection(undefined)).toEqual(["user", "party", "universe"]);
    expect(scopeSelection([])).toEqual(["user", "party", "universe"]);
    expect(scopeSelection(["universe", "user", "user"])).toEqual(["user", "universe"]);
    expect(scopeSummary(undefined)).toBe("all surfaces");
    expect(scopeSummary(["party"])).toBe("party generation");
    expect(scopeSummary(["universe", "user"])).toBe(
      "user (main reply) · universe reaction",
    );
    expect(scopeKeys(["party"])).toBe("party");
    expect(scopeKeys(undefined)).toBe("user/party/universe");
  });
});
