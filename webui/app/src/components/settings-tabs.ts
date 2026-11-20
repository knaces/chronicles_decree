// Shared Settings tab catalog for the Settings screen and menu submenus.
//
// Connections, the global queue, and image defaults are one **Generation**
// workspace: they are the providers -> connections -> queue -> image-defaults
// setup flow, edited as panes behind a shared sub-navigation. The legacy tab
// ids stay valid deep links and map onto the workspace (see generationPane).
export type SettingsTab =
  | "profile"
  | "appearance"
  | "quickreplies"
  | "generation"
  | "connections"
  | "queue"
  | "images"
  | "compression"
  | "scroll"
  | "history"
  | "regex"
  | "system"
  | "backup"
  | "shared"
  | "debug"
  | "about";

/** Panes inside the Generation workspace. */
export type GenerationPane = "connections" | "queue" | "images";

export interface GenerationPaneDef {
  id: GenerationPane;
  label: string;
  /** One line on what this pane contributes to the generation setup. */
  hint: string;
}

export const GENERATION_PANES: GenerationPaneDef[] = [
  {
    id: "connections",
    label: "Connections",
    hint: "Providers, APIs, secrets, and the model connections that back them.",
  },
  {
    id: "queue",
    label: "Global Queue",
    hint: "Queue caps, concurrency, and the adaptive retry policy.",
  },
  {
    id: "images",
    label: "Images",
    hint: "Image target, prompt generation, and automatic image triggers.",
  },
];

/** The pane a plain "Generation" click opens. */
export const DEFAULT_GENERATION_PANE: GenerationPane = "connections";

// Deep-link ids that open the workspace. "generation" was the old Global
// Queue tab id, so it keeps landing on the queue.
const GENERATION_ALIASES: Record<string, GenerationPane> = {
  generation: "queue",
  connections: "connections",
  queue: "queue",
  images: "images",
};

/** Resolves a tab/deep-link id to a Generation pane, or null. */
export function generationPane(tab: string | undefined): GenerationPane | null {
  if (!tab) return null;
  return GENERATION_ALIASES[tab] ?? null;
}

export interface SettingsTabDef {
  id: SettingsTab;
  label: string;
  admin?: boolean;
}

export const SETTINGS_TABS: SettingsTabDef[] = [
  { id: "system", label: "System", admin: true },
  { id: "backup", label: "Backup", admin: true },
  { id: "generation", label: "Generation" },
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
