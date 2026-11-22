// Global keyboard shortcuts. Each entry maps one canonical combo to the same
// typed command the menus use, so a shortcut cannot drift from its action.
import type { MenuCommand } from "./command-bus";

export interface AppShortcut {
  id: string;
  label: string;
  keys: string[];
  command: MenuCommand;
  scope: "always" | "chat";
}

export const APP_SHORTCUTS: AppShortcut[] = [
  {
    id: "settings",
    label: "Open settings",
    keys: ["mod+,"],
    command: { type: "open-settings", tab: "profile" },
    scope: "always",
  },
  {
    id: "search",
    label: "Search history",
    keys: ["mod+shift+f"],
    command: { type: "open-search" },
    scope: "always",
  },
  {
    id: "chat-lorebooks",
    label: "Open chat lorebooks",
    keys: ["mod+shift+l"],
    command: { type: "open-chat-lorebook", global: false },
    scope: "chat",
  },
  {
    id: "context",
    label: "Open context",
    keys: ["mod+shift+x"],
    command: { type: "open-context" },
    scope: "chat",
  },
];

/** Canonical combo for an event, e.g. `mod+shift+l` or `alt+1`. */
export function shortcutCombo(event: KeyboardEvent): string {
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push("mod");
  if (event.altKey) parts.push("alt");
  if (event.shiftKey) parts.push("shift");
  const key = event.key.toLowerCase();
  if (!["control", "meta", "alt", "shift"].includes(key)) parts.push(key);
  return parts.join("+");
}

/** Human label for help surfaces (`mod+shift+l` -> `Ctrl+Shift+L`). */
export function formatShortcut(keys: string): string {
  return keys
    .split("+")
    .map((part) => {
      if (part === "mod") return "Ctrl";
      if (part.length === 1) return part.toUpperCase();
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join("+");
}

function isEditable(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

/** Finds the shortcut for an event, respecting chat scope and text fields. */
export function matchShortcut(
  event: KeyboardEvent,
  hasChat: boolean,
): AppShortcut | null {
  if (event.defaultPrevented || event.isComposing || event.repeat) return null;
  const combo = shortcutCombo(event);
  if (!combo) return null;
  const editable = isEditable(event.target);
  for (const shortcut of APP_SHORTCUTS) {
    if (!shortcut.keys.includes(combo)) continue;
    if (shortcut.scope === "chat" && !hasChat) continue;
    // Plain/Alt combos must not steal keystrokes from a text field; modified
    // shortcuts (Ctrl/Cmd) are safe to intercept while typing.
    if (editable && !event.ctrlKey && !event.metaKey) continue;
    return shortcut;
  }
  return null;
}
