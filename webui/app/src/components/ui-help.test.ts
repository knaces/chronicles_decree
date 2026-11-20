// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import "./ui-help";
import type { UiHelp } from "./ui-help";

async function mount(text = "Useful explanation."): Promise<{ help: UiHelp; label: HTMLLabelElement }> {
  const label = document.createElement("label");
  label.textContent = "Context size ";
  const help = document.createElement("ui-help") as UiHelp;
  help.text = text;
  help.label = "Context size";
  label.appendChild(help);
  const input = document.createElement("input");
  label.appendChild(input);
  document.body.appendChild(label);
  await help.updateComplete;
  return { help, label };
}

function tip(help: UiHelp): HTMLElement | null {
  return help.shadowRoot!.querySelector(".tip");
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("ui-help", () => {
  it("only renders the tooltip while open", async () => {
    const { help } = await mount();
    expect(tip(help)).toBeNull();
    expect(help.shadowRoot!.querySelector("button")!.getAttribute("aria-label")).toBe(
      "Help: Context size",
    );
  });

  it("opens on label hover and closes on leave", async () => {
    const { help, label } = await mount();
    label.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 240));
    await help.updateComplete;
    expect(tip(help)?.textContent).toContain("Useful explanation.");
    expect(tip(help)?.getAttribute("role")).toBe("tooltip");

    label.dispatchEvent(new MouseEvent("mouseleave"));
    await new Promise((resolve) => setTimeout(resolve, 200));
    await help.updateComplete;
    expect(tip(help)).toBeNull();
  });

  it("pins on click and closes on a second click", async () => {
    const { help } = await mount();
    const button = help.shadowRoot!.querySelector("button")!;
    button.click();
    await help.updateComplete;
    expect(tip(help)).not.toBeNull();

    // Leaving the label must not dismiss a pinned tooltip.
    help.closest("label")!.dispatchEvent(new MouseEvent("mouseleave"));
    await new Promise((resolve) => setTimeout(resolve, 160));
    expect(tip(help)).not.toBeNull();

    button.click();
    await help.updateComplete;
    expect(tip(help)).toBeNull();
  });

  it("closes on Escape and outside click", async () => {
    const { help } = await mount();
    help.shadowRoot!.querySelector("button")!.click();
    await help.updateComplete;
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await help.updateComplete;
    expect(tip(help)).toBeNull();

    help.shadowRoot!.querySelector("button")!.click();
    await help.updateComplete;
    document.body.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, composed: true }),
    );
    await help.updateComplete;
    expect(tip(help)).toBeNull();
  });
});
