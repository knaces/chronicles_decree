// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import "./help-tip";
import type { HelpTip } from "./help-tip";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("help-tip", () => {
  it("renders a question affordance with copy for the visual and screen-reader layers", async () => {
    const el = document.createElement("help-tip") as HelpTip;
    el.text = "shared copy";
    el.label = "About this field";
    document.body.appendChild(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    const button = root.querySelector("button")!;
    expect(button.getAttribute("aria-label")).toBe("About this field");
    expect(button.textContent?.trim()).toBe("?");
    const described = root.querySelector(`#${button.getAttribute("aria-describedby")}`);
    expect(described?.textContent).toBe("shared copy");
    expect(root.querySelector('[role="tooltip"]')?.textContent).toBe("shared copy");
  });

  it("renders nothing without copy", async () => {
    const el = document.createElement("help-tip") as HelpTip;
    document.body.appendChild(el);
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector("button")).toBeNull();
  });
});
