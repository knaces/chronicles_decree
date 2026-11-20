// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { SETTINGS_TABS, availableSettingsTabs } from "./settings-tabs";
import "./settings";

describe("settings tab catalog", () => {
  it("registers the settings screen custom element", () => {
    expect(customElements.get("settings-screen")).toBeTruthy();
  });

  it("filters admin-only tabs", () => {
    expect(availableSettingsTabs(false).map((tab) => tab.id)).not.toContain("system");
    expect(availableSettingsTabs(false).map((tab) => tab.id)).not.toContain("backup");
    expect(availableSettingsTabs(true).map((tab) => tab.id)).toContain("system");
    expect(availableSettingsTabs(true).map((tab) => tab.id)).toContain("backup");
  });

  it("offers the appearance tab to every user", () => {
    expect(availableSettingsTabs(false).map((tab) => tab.id)).toContain("appearance");
  });

  it("offers the Scroll budget tab", () => {
    expect(availableSettingsTabs(false).map((tab) => tab.id)).toContain("scroll");
  });

  it("puts System first for admins and Connections first otherwise", () => {
    expect(availableSettingsTabs(true)[0].id).toBe("system");
    expect(availableSettingsTabs(false)[0].id).toBe("connections");
  });

  it("groups the generation-related tabs and renames Generation", () => {
    const ids = SETTINGS_TABS.map((tab) => tab.id);
    expect(ids.slice(ids.indexOf("connections"), ids.indexOf("compression") + 1)).toEqual([
      "connections",
      "generation",
      "images",
      "compression",
    ]);
    expect(SETTINGS_TABS.find((tab) => tab.id === "generation")?.label).toBe("Global Queue");
  });
});
