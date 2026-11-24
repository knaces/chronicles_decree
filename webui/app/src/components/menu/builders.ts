// Pure menu-item builders shared by the landing and chat menus.
import type { MenuItem } from "./types";
import { GENERATION_PANES, availableSettingsTabs } from "../settings/settings-tabs";

export function divider(): MenuItem {
  return { kind: "separator" };
}

export function libraryMenuItems(): MenuItem[] {
  return [
    { id: "library:universes", label: "Universes", command: { type: "open-library", library: "universes" } },
    { id: "library:promptbook", label: "Promptbook", command: { type: "open-library", library: "promptbook" } },
    { id: "library:characters", label: "Characters", command: { type: "open-library", library: "characters" } },
    { id: "lorebooks", label: "Lorebooks", command: { type: "open-chat-lorebook", global: true } },
  ];
}

/**
 * The Generation workspace is its own top-level entry, ahead of the libraries
 * in both menus. Its three panes stay nested, matching the workspace's shared
 * sub-navigation, and the pane ids remain Settings deep links.
 */
export function generationMenuItems(): MenuItem[] {
  return [
    {
      id: "generation",
      label: "Generation",
      children: GENERATION_PANES.map((pane) => ({
        id: `settings:${pane.id}`,
        label: pane.label,
        command: { type: "open-settings", tab: pane.id },
      })),
    },
  ];
}

/** Settings items (the Generation workspace lives outside this list). */
export function settingsMenuItems(admin: boolean): MenuItem[] {
  const items: MenuItem[] = availableSettingsTabs(admin).map((tab) => ({
    id: `settings:${tab.id}`,
    label: tab.label,
    command: { type: "open-settings", tab: tab.id },
  }));
  if (admin) {
    items.push(divider(), { id: "users", label: "Users", command: { type: "open-users" } });
  }
  return items;
}
