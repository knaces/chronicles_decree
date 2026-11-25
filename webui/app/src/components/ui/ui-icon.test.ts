// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import "./ui-icon";
import type { UiIcon } from "./ui-icon";

async function mount(attrs: Partial<UiIcon> = {}): Promise<UiIcon> {
  const el = document.createElement("ui-icon") as UiIcon;
  Object.assign(el, attrs);
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("ui-icon", () => {
  it("renders a known icon and marks decorative icons hidden", async () => {
    const el = await mount({ name: "check" });
    const svg = el.shadowRoot!.querySelector("svg")!;
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.querySelector("path")!.getAttribute("d")).toContain("11.5");
  });

  it("labels a meaningful icon", async () => {
    const el = await mount({ name: "warning", label: "warning" });
    const svg = el.shadowRoot!.querySelector("svg")!;
    expect(svg.getAttribute("role")).toBe("img");
    expect(svg.getAttribute("aria-label")).toBe("warning");
  });

  it("renders nothing for an unknown name", async () => {
    const el = await mount({ name: "does-not-exist" });
    expect(el.shadowRoot!.querySelector("svg")).toBeNull();
  });
});
