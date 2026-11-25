// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import "./ui-field";
import type { UiField } from "./ui-field";

async function mount(attrs: Partial<UiField> = {}): Promise<UiField> {
  const el = document.createElement("ui-field") as UiField;
  Object.assign(el, attrs);
  el.innerHTML = `<input placeholder="Mira" />`;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("ui-field", () => {
  it("renders a label, help, hint, and slotted control", async () => {
    const el = await mount({
      label: "Username",
      help: "The label sits inside the border.",
      hint: "Optional hint",
    });
    const field = el.shadowRoot!.querySelector("label.field")!;
    expect(field.classList.contains("boxed")).toBe(false);
    expect(field.textContent).toContain("Username");
    expect(field.textContent).toContain("Optional hint");
    expect(el.shadowRoot!.querySelector("ui-help")).toBeTruthy();
    expect(el.querySelector("input")).toBeTruthy();
  });

  it("renders the boxed label-wrapper variant and an error", async () => {
    const el = await mount({ label: "Username", variant: "boxed", error: "Required" });
    expect(el.shadowRoot!.querySelector("label.field.boxed")).toBeTruthy();
    expect(el.shadowRoot!.querySelector('[role="alert"]')!.textContent).toBe("Required");
  });
});
