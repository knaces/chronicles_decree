// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import "./ui-toggle-button";
import type { UiToggleButton } from "./ui-toggle-button";

async function mount(attrs: Partial<UiToggleButton> = {}): Promise<UiToggleButton> {
  const el = document.createElement("ui-toggle-button") as UiToggleButton;
  Object.assign(el, attrs);
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("ui-toggle-button", () => {
  it("toggles and emits the next value", async () => {
    const el = await mount({ checked: false, onLabel: "on", offLabel: "off" });
    let next: boolean | null = null;
    el.addEventListener("change", (event) => (next = (event as CustomEvent<boolean>).detail));
    const button = el.shadowRoot!.querySelector("button")!;
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.textContent).toBe("off");
    button.click();
    await el.updateComplete;
    expect(next).toBe(true);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(button.textContent).toBe("on");
  });

  it("does not toggle when disabled", async () => {
    const el = await mount({ checked: false, disabled: true });
    el.shadowRoot!.querySelector("button")!.click();
    await el.updateComplete;
    expect(el.checked).toBe(false);
  });
});
