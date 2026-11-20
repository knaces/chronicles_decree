// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import "./ui-toggle";
import type { UiToggle } from "./ui-toggle";

function mount(checked = false): UiToggle {
  const el = document.createElement("ui-toggle") as UiToggle;
  el.checked = checked;
  el.label = "Party enabled";
  document.body.appendChild(el);
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("ui toggle", () => {
  it("renders a switch with the label and aria state", async () => {
    const el = mount(false);
    await el.updateComplete;
    const button = el.shadowRoot!.querySelector("button")!;
    expect(button.getAttribute("role")).toBe("switch");
    expect(button.getAttribute("aria-checked")).toBe("false");
    expect(button.getAttribute("aria-label")).toBe("Party enabled");
    expect(el.shadowRoot!.textContent).toContain("Party enabled");
  });

  it("toggles and emits the next value", async () => {
    const el = mount(false);
    const events: boolean[] = [];
    el.addEventListener("change", (e) => events.push((e as CustomEvent<boolean>).detail));
    await el.updateComplete;
    (el.shadowRoot!.querySelector("button") as HTMLButtonElement).click();
    await el.updateComplete;
    expect(el.checked).toBe(true);
    expect(events).toEqual([true]);
    expect(el.shadowRoot!.querySelector("button")!.getAttribute("aria-checked")).toBe("true");
  });

  it("ignores clicks while disabled", async () => {
    const el = mount(true);
    el.disabled = true;
    await el.updateComplete;
    (el.shadowRoot!.querySelector("button") as HTMLButtonElement).click();
    await el.updateComplete;
    expect(el.checked).toBe(true);
  });
});
