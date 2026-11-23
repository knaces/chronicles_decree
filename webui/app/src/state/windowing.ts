// Child-window and overlay routing decisions for the app shell.
//
// The shell owns one `Overlay` value and one route; these pure helpers turn
// event payloads into that state so the element only assigns fields.
import { displayName, scenarioLabel } from "../api/naming";
import type { ChatInfo } from "../api/types";
import type { ConnectionNeed } from "./connections";
import type { ConnectionGuideReason } from "../components/overlays/connection-guide";
import type { ChatSettingsTab } from "../components/overlays/overlay-types";
import type { SettingsTab } from "../components/settings/settings-tabs";

/** Debug tabs accepted from a deep link. */
export function debugWindowTab(tab?: string): "overview" | "capture" | "images" | "terminal" | "" {
  return tab === "terminal" || tab === "capture" || tab === "images" || tab === "overview" ? tab : "";
}

/** Debug `?window=` tab (null when the link names no known tab). */
export function debugLinkTab(tab?: string): "capture" | "images" | "terminal" | null {
  return tab === "terminal" || tab === "capture" || tab === "images" ? tab : null;
}

/** Chat-settings tab from an event/deep link; unknown values open the default. */
export function chatSettingsTab(tab?: string): ChatSettingsTab | undefined {
  return tab === "general" || tab === "images" || tab === "history" ? tab : undefined;
}

// Deep-linkable Settings tab ids (including the Generation panes/aliases).
// Keep in sync with SettingsTab; an unknown link opens the default tab.
const SETTINGS_TAB_IDS = new Set<string>([
  "profile", "appearance", "quickreplies", "generation", "connections", "queue", "images",
  "compression", "scroll", "history", "regex", "system", "backup", "shared", "debug", "about",
]);

/** Settings tab from an event/deep link; unknown values open the default. */
export function settingsTab(tab?: string): SettingsTab | undefined {
  return tab && SETTINGS_TAB_IDS.has(tab) ? (tab as SettingsTab) : undefined;
}

/** Normalizes a connection-guide request from an event payload. */
export function connectionGuideChoice(
  need?: string,
  reason?: string,
): { need: ConnectionNeed; reason: ConnectionGuideReason } {
  return {
    need: need === "image" ? "image" : "chat",
    reason: reason === "unselected" ? "unselected" : "missing",
  };
}

/** Lorebook window target: the all-books view or the current chat. */
export function lorebookWindow(
  global: boolean,
  chatId: number | null,
): { kind: "global-lorebook" | "chat-lorebook"; chatId: number | null } {
  return global ? { kind: "global-lorebook", chatId: null } : { kind: "chat-lorebook", chatId };
}

/** Header label: chat name when it says something new, else universe/scenario. */
export function chatLabel(info: ChatInfo | null, activeChatId: number | null): string {
  const fallback = info
    ? `${displayName(info.universe)}${info.scenario ? " / " + scenarioLabel(info.scenario) : ""}`
    : activeChatId
      ? `chat #${activeChatId}`
      : "";
  return info?.name && info.name !== info.scenario && info.name !== scenarioLabel(info.scenario) && info.name !== info.universe ? info.name : fallback;
}
