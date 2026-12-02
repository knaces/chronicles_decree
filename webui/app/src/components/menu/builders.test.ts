import { describe, expect, it } from "vitest";
import { divider, generationMenuItems, libraryMenuItems, settingsMenuItems } from "./builders";
import type { MenuItemAction } from "./types";

function actions(items: ReturnType<typeof settingsMenuItems>): MenuItemAction[] {
  return items.filter((item): item is MenuItemAction => item.kind !== "separator" && item.kind !== "custom");
}

describe("menu builders", () => {
  it("builds shared library items with typed commands", () => {
    const items = actions(libraryMenuItems());
    expect(items.map((item) => item.id)).toEqual([
      "library:universes",
      "library:promptbook",
      "library:characters",
      "lorebooks",
    ]);
    expect(items[0].command).toEqual({ type: "open-library", library: "universes" });
    expect(items[3].command).toEqual({ type: "open-chat-lorebook", global: true });
  });

  it("builds Settings tabs plus Users for admins", () => {
    const items = settingsMenuItems(true);
    const ids = actions(items).map((item) => item.id);
    expect(ids).toContain("settings:profile");
    expect(ids).toContain("settings:system");
    expect(ids).toContain("users");
    expect(items.some((item) => item.kind === "separator")).toBe(true);
    expect(ids).not.toContain("settings:connections");
    expect(ids).not.toContain("settings:images");
  });

  it("keeps Generation out of the Settings tabs", () => {
    const ids = actions(settingsMenuItems(false)).map((item) => item.id);
    expect(ids).not.toContain("settings:generation");
    expect(ids).not.toContain("settings:connections");
  });

  it("builds Generation as its own entry with the pane submenu", () => {
    const items = generationMenuItems();
    expect(items).toHaveLength(1);
    const generation = items[0] as MenuItemAction;
    expect(generation.id).toBe("generation");
    expect(generation.label).toBe("Generation");
    expect(generation.command).toBeUndefined();
    const panes = (generation.children ?? []).filter(
      (item): item is MenuItemAction => item.kind !== "separator" && item.kind !== "custom",
    );
    expect(panes.map((pane) => pane.id)).toEqual([
      "settings:connections",
      "settings:defaults",
      "settings:queue",
      "settings:images",
    ]);
    expect(panes.map((pane) => pane.label)).toEqual([
      "Connections",
      "Defaults",
      "Global Queue",
      "Images",
    ]);
    expect(panes[0].command).toEqual({ type: "open-settings", tab: "connections" });
    expect(panes[1].command).toEqual({ type: "open-settings", tab: "defaults" });
    expect(panes[2].command).toEqual({ type: "open-settings", tab: "queue" });
  });

  it("omits Users and admin tabs for regular users", () => {
    const ids = actions(settingsMenuItems(false)).map((item) => item.id);
    expect(ids).not.toContain("users");
    expect(ids).not.toContain("settings:system");
  });

  it("creates separators", () => {
    expect(divider()).toEqual({ kind: "separator" });
  });
});
