// App command bus: one typed action surface for menus, shortcuts, and
// programmatic callers. Menu components keep dispatching bubbling events as a
// fallback; the master shell registers handlers so a command has one owner.
import type { LibraryKind } from "../components/library/library-types";
import type { SettingsTab } from "../components/settings/settings-tabs";

export type MenuCommand =
  | { type: "open-library"; library: LibraryKind }
  | { type: "open-settings"; tab: SettingsTab }
  | { type: "open-users" }
  | { type: "open-chat-settings" }
  | { type: "open-chat-lorebook"; global: boolean }
  | { type: "open-context" }
  | { type: "open-search" }
  | { type: "open-debug"; tab?: "overview" | "capture" | "images" | "terminal" }
  | { type: "close-chat" }
  | { type: "toggle-party-panel" }
  | { type: "toggle-activity-panel" }
  | { type: "toggle-compressor" }
  | { type: "compressor-rate"; rate: number };

export type CommandHandler = (command: MenuCommand) => boolean;

const handlers: CommandHandler[] = [];

/** Registers one handler. Returns an unsubscribe function. */
export function registerCommands(handler: CommandHandler): () => void {
  handlers.push(handler);
  return () => {
    const index = handlers.indexOf(handler);
    if (index >= 0) handlers.splice(index, 1);
  };
}

/**
 * Runs a command through the first handler that claims it. Returns false when
 * no handler is registered (callers fall back to the event path).
 */
export function runCommand(command: MenuCommand): boolean {
  for (const handler of [...handlers]) {
    if (handler(command)) return true;
  }
  return false;
}

/** Testing helper: drop every registration. */
export function resetCommands(): void {
  handlers.length = 0;
}
