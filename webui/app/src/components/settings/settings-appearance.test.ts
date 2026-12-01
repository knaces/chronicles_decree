// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../state/profile", () => ({
  loadProfile: vi.fn(async () => ({ name: "Tester", note: "", config: {} })),
  configObject: (profile: { config?: Record<string, unknown> }, key: string) =>
    (profile.config?.[key] as Record<string, unknown>) ?? {},
  saveUserConfig: vi.fn(async () => ({})),
}));

import "./settings-appearance";
import type { SettingsAppearance } from "./settings-appearance";

afterEach(() => {
  document.body.innerHTML = "";
  document.documentElement.style.cssText = "";
  document.getElementById("chronicles-ui-theme")?.remove();
  document.getElementById("chronicles-ui-custom")?.remove();
});

async function mount() {
  const el = document.createElement("settings-appearance") as SettingsAppearance;
  document.body.appendChild(el);
  await el.updateComplete;
  await Promise.resolve();
  await el.updateComplete;
  return el;
}

describe("appearance settings", () => {
  it("renders typography, layout, palette, and advanced controls", async () => {
    const el = await mount();
    const root = el.shadowRoot!;
    expect(root.textContent).toContain("Typography");
    expect(root.textContent).toContain("Palette");
    expect(root.textContent).toContain("Advanced");
    expect(root.querySelectorAll("ui-slider")).toHaveLength(3);
    expect(root.querySelector('input[type="range"]')).toBeNull();
    expect(root.querySelector("select")).toBeTruthy();
    expect(root.querySelectorAll('input[type="color"]')).toHaveLength(11);
    expect(root.querySelector("textarea")).toBeTruthy();
  });

  it("previews font size changes through the document variables", async () => {
    const el = await mount();
    const slider = el.shadowRoot!.querySelector("ui-slider") as HTMLElement;
    const range = slider.shadowRoot!.querySelector('input[type="range"]') as HTMLInputElement;
    range.value = "18";
    range.dispatchEvent(new Event("input", { bubbles: true }));
    await el.updateComplete;
    expect(document.getElementById("chronicles-ui-theme")?.textContent).toContain(
      "--ui-font-body: 18px",
    );
  });

  it("applies palette changes and custom CSS", async () => {
    const el = await mount();
    const root = el.shadowRoot!;
    const bg = root.querySelector('input[type="color"]') as HTMLInputElement;
    // The first color input is Background.
    bg.value = "#ffffff";
    bg.dispatchEvent(new Event("input", { bubbles: true }));
    await el.updateComplete;
    expect(document.getElementById("chronicles-ui-theme")?.textContent).toContain(
      "--ui-bg: #ffffff",
    );

    const css = root.querySelector("textarea") as HTMLTextAreaElement;
    css.value = ":root { --ui-accent: #ff0000; }";
    css.dispatchEvent(new Event("input", { bubbles: true }));
    await el.updateComplete;
    expect(document.getElementById("chronicles-ui-custom")?.textContent).toContain(
      "--ui-accent",
    );
  });
});
