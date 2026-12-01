// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import { SettingsGuided } from "./settings-guided";
import "./settings-guided";

async function mount(): Promise<SettingsGuided> {
  vi.spyOn(api.guided, "get").mockResolvedValue({
    catalog: { marker: "UR", macros: [], scopes: [] },
    scopes: [
      { kind: "universe", template: "U {{universe_schema}} {{IF UR:x}}", schema: "{}", custom: false },
      { kind: "scenario", template: "S {{scenario_schema}} {{IF UR:x}}", schema: "{}", custom: false },
      { kind: "greeting", template: "G {{greeting_schema}} {{IF UR:x}}", schema: "{}", custom: false },
    ],
  });
  const el = document.createElement("settings-guided") as SettingsGuided;
  document.body.appendChild(el);
  await el.updateComplete;
  await new Promise((resolve) => setTimeout(resolve, 0));
  await el.updateComplete;
  return el;
}

function button(el: SettingsGuided, label: string): HTMLButtonElement {
  const found = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent?.trim() === label,
  );
  if (!found) throw new Error(`button ${label} not found`);
  return found;
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("settings-guided", () => {
  it("loads the active scope and saves the edited template", async () => {
    const save = vi.spyOn(api.guided, "save").mockImplementation(async (kind, body) => ({
      kind: kind as "universe" | "scenario" | "greeting",
      template: body.template,
      schema: body.schema,
      custom: true,
    }));
    const el = await mount();
    const picker = el.shadowRoot!.querySelector("ui-picker") as HTMLElement & { value: string };
    expect(picker.value).toBe("universe");

    picker.dispatchEvent(
      new CustomEvent("change", { detail: { key: "scenario" }, bubbles: true, composed: true }),
    );
    await el.updateComplete;

    const template = el.shadowRoot!.querySelector("textarea") as HTMLTextAreaElement;
    expect(template.value).toContain("{{scenario_schema}}");
    template.value = "CUSTOM {{scenario_schema}} {{IF UR:x}}";
    template.dispatchEvent(new Event("input", { bubbles: true }));
    await el.updateComplete;

    button(el, "save guide").click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await el.updateComplete;
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).toBe("scenario");
    expect(save.mock.calls[0][1].template).toContain("CUSTOM");
  });
});
