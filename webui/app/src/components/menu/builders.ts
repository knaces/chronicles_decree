// Pure menu-item builders shared by the landing and chat menus.
import type { MenuItem } from "./types";
import { availableSettingsTabs } from "../settings-tabs";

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

/** The image lab is a normal menu entry, not only a Debug sub-item. */
export function imageLabItem(): MenuItem {
  return { id: "image-lab", label: "Image lab", command: { type: "open-debug", tab: "images" } };
}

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
