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
 * Settings items. The Generation workspace is one entry with its three panes
 * nested, matching the Settings screen's shared sub-navigation.
 */
export function settingsMenuItems(admin: boolean): MenuItem[] {
  const items: MenuItem[] = availableSettingsTabs(admin).map((tab) =>
    tab.id === "generation"
      ? {
          id: "settings:generation",
          label: tab.label,
          children: GENERATION_PANES.map((pane) => ({
            id: `settings:${pane.id}`,
            label: pane.label,
            command: { type: "open-settings", tab: pane.id },
          })),
        }
      : {
          id: `settings:${tab.id}`,
          label: tab.label,
          command: { type: "open-settings", tab: tab.id },
        },
  );
  if (admin) {
    items.push(divider(), { id: "users", label: "Users", command: { type: "open-users" } });
  }
  return items;
}
