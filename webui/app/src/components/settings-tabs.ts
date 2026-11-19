// Shared Settings tab catalog for the Settings screen and menu submenus.
export type SettingsTab =
  | "profile"
  | "appearance"
  | "quickreplies"
  | "connections"
  | "compression"
  | "generation"
  | "images"
  | "history"
  | "regex"
  | "system"
  | "shared"
  | "debug";

export interface SettingsTabDef {
  id: SettingsTab;
  label: string;
  admin?: boolean;
}

export const SETTINGS_TABS: SettingsTabDef[] = [
  { id: "profile", label: "Profile" },
  { id: "appearance", label: "Appearance" },
  { id: "quickreplies", label: "Quick replies" },
  { id: "connections", label: "Connections" },
  { id: "compression", label: "Compression" },
  { id: "generation", label: "Generation" },
  { id: "images", label: "Images" },
  { id: "history", label: "History" },
  { id: "regex", label: "Regex" },
  { id: "system", label: "System", admin: true },
  { id: "shared", label: "Shared" },
  { id: "debug", label: "Debug" },
];

export function availableSettingsTabs(admin: boolean): SettingsTabDef[] {
  return SETTINGS_TABS.filter((tab) => !tab.admin || admin);
}
