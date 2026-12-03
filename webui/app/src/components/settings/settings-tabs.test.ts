// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  GENERATION_PANES,
  SETTINGS_TABS,
  availableSettingsTabs,
  generationPane,
} from "./settings-tabs";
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

  it("offers the profile Scroll tab", () => {
    expect(availableSettingsTabs(false).map((tab) => tab.id)).toContain("scroll");
  });

  it("puts System first for admins and Compression first otherwise", () => {
    expect(availableSettingsTabs(true)[0].id).toBe("system");
    expect(availableSettingsTabs(false)[0].id).toBe("compression");
  });

  it("keeps Generation out of the Settings tabs while the workspace panes remain", () => {
    const ids = availableSettingsTabs(false).map((tab) => tab.id);
    for (const id of ["generation", "connections", "defaults", "queue", "images"]) {
      expect(ids).not.toContain(id);
    }
    expect(SETTINGS_TABS.some((tab) => tab.id === "generation")).toBe(false);
    expect(GENERATION_PANES.map((pane) => pane.id)).toEqual([
      "connections",
      "defaults",
      "queue",
      "images",
    ]);
    for (const pane of GENERATION_PANES) {
      expect(pane.label.length).toBeGreaterThan(0);
      expect(pane.hint.length).toBeGreaterThan(0);
    }
  });

  it("maps legacy tab ids onto the workspace panes", () => {
    expect(generationPane("generation")).toBe("queue");
    expect(generationPane("connections")).toBe("connections");
    expect(generationPane("defaults")).toBe("defaults");
    expect(generationPane("queue")).toBe("queue");
    expect(generationPane("images")).toBe("images");
    expect(generationPane("profile")).toBeNull();
    expect(generationPane("")).toBeNull();
    expect(generationPane(undefined)).toBeNull();
  });
});
