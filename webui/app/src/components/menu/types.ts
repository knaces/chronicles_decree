// Shared menu model: items, paths, and typed commands.
import type { LibraryKind } from "../library-types";
import type { SettingsTab } from "../settings-tabs";

export type MenuPath = string[];

export type MenuCommand =
  | { type: "open-library"; library: LibraryKind }
  | { type: "open-settings"; tab: SettingsTab }
  | { type: "open-users" }
  | { type: "open-chat-settings" }
  | { type: "open-chat-lorebook"; global: boolean }
  | { type: "open-context" }
  | { type: "open-debug"; tab?: "overview" | "capture" | "images" | "terminal" }
  | { type: "close-chat" }
  | { type: "toggle-party-panel" }
  | { type: "toggle-activity-panel" }
  | { type: "toggle-compressor" }
  | { type: "compressor-rate"; rate: number };

export interface MenuItemAction {
  kind?: "action";
  id: string;
  label: string;
  command?: MenuCommand;
  disabled?: boolean;
  danger?: boolean;
  align?: "left" | "right";
  children?: MenuItem[];
}

export interface MenuItemSeparator {
  kind: "separator";
  id?: string;
}

export interface MenuItemCustom {
  kind: "custom";
  id: string;
  render: () => unknown;
}

export type MenuItem = MenuItemAction | MenuItemSeparator | MenuItemCustom;
