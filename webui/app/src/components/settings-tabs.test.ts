// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { availableSettingsTabs } from "./settings-tabs";
import "./settings";

describe("settings tab catalog", () => {
  it("registers the settings screen custom element", () => {
    expect(customElements.get("settings-screen")).toBeTruthy();
  });

  it("filters admin-only tabs", () => {
    expect(availableSettingsTabs(false).map((tab) => tab.id)).not.toContain("system");
    expect(availableSettingsTabs(true).map((tab) => tab.id)).toContain("system");
  });

  it("offers the appearance tab to every user", () => {
    expect(availableSettingsTabs(false).map((tab) => tab.id)).toContain("appearance");
  });
});
