// Shared Settings tab catalog for the Settings screen and menu submenus.
export type SettingsTab =
  | "profile"
  | "appearance"
  | "quickreplies"
  | "connections"
  | "compression"
  | "scroll"
  | "generation"
  | "images"
  | "history"
  | "regex"
  | "system"
  | "backup"
  | "shared"
  | "debug"
  | "about";

export interface SettingsTabDef {
  id: SettingsTab;
  label: string;
  admin?: boolean;
}

export const SETTINGS_TABS: SettingsTabDef[] = [
  { id: "system", label: "System", admin: true },
  { id: "backup", label: "Backup", admin: true },
  { id: "connections", label: "Connections" },
  { id: "generation", label: "Global Queue" },
  { id: "images", label: "Images" },
  { id: "compression", label: "Compression" },
  { id: "scroll", label: "Scroll" },
  { id: "profile", label: "Profile" },
  { id: "appearance", label: "Appearance" },
  { id: "history", label: "History" },
  { id: "quickreplies", label: "Quick replies" },
  { id: "regex", label: "Regex" },
  { id: "shared", label: "Shared" },
  { id: "debug", label: "Debug" },
  { id: "about", label: "About" },
];

export function availableSettingsTabs(admin: boolean): SettingsTabDef[] {
  return SETTINGS_TABS.filter((tab) => !tab.admin || admin);
}
