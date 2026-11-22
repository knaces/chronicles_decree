// Shared menu model: items, paths, and typed commands.
import type { MenuCommand } from "../../state/command-bus";

export type { MenuCommand };

export type MenuPath = string[];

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
