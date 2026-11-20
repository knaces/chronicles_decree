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
  it("renders no visible affordance and no tooltip while closed", async () => {
    const { help } = await mount();
    expect(tip(help)).toBeNull();
    expect(help.shadowRoot!.querySelector("button")).toBeNull();
    expect(help.shadowRoot!.querySelector(".sr-only")?.textContent).toContain(
      "Useful explanation.",
    );
  });

  it("opens on label hover and closes on leave", async () => {
    const { help, label } = await mount();
    label.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 240));
    await help.updateComplete;
    expect(tip(help)?.textContent).toContain("Useful explanation.");
    expect(tip(help)?.getAttribute("role")).toBe("tooltip");

    label.dispatchEvent(new MouseEvent("pointerleave"));
    await new Promise((resolve) => setTimeout(resolve, 200));
    await help.updateComplete;
    expect(tip(help)).toBeNull();
  });

  it("toggles on a caption click and hides immediately on leave", async () => {
    const { help, label } = await mount();
    label.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await help.updateComplete;
    expect(tip(help)).not.toBeNull();

    // A hover tooltip never lingers: leaving hides it at once.
    label.dispatchEvent(new MouseEvent("pointerleave"));
    await help.updateComplete;
    expect(tip(help)).toBeNull();

    label.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await help.updateComplete;
    expect(tip(help)).not.toBeNull();
    label.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await help.updateComplete;
    expect(tip(help)).toBeNull();
  });

  it("ignores clicks into the control itself", async () => {
    const { help, label } = await mount();
    const input = label.querySelector("input")!;
    input.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await help.updateComplete;
    expect(tip(help)).toBeNull();
  });

  it("closes on Escape and outside click", async () => {
    const { help, label } = await mount();
    label.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await help.updateComplete;
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await help.updateComplete;
    expect(tip(help)).toBeNull();

    label.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await help.updateComplete;
    document.body.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, composed: true }),
    );
    await help.updateComplete;
    expect(tip(help)).toBeNull();
  });
});
