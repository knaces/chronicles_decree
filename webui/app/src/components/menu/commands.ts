// Maps typed menu commands to the app-level bubbling events. The master shell
// can register a command handler; when it claims the command, no event is
// emitted, so menus and keyboard shortcuts share one owner.
import { runCommand } from "../../state/command-bus";
import type { MenuCommand } from "./types";

function emit(host: EventTarget, name: string, detail?: unknown): void {
  host.dispatchEvent(new CustomEvent(name, {
    detail,
    bubbles: true,
    composed: true,
  }));
}

export function dispatchMenuCommand(host: EventTarget, command: MenuCommand): void {
  if (runCommand(command)) return;
  switch (command.type) {
    case "open-library":
      emit(host, "open-library", command.library);
      return;
    case "open-settings":
      emit(host, "open-settings", { tab: command.tab });
      return;
    case "open-users":
      emit(host, "open-users");
      return;
    case "open-chat-settings":
      emit(host, "open-chat-settings");
      return;
    case "open-chat-lorebook":
      emit(host, "open-chat-lorebook", { global: command.global });
      return;
    case "open-context":
      emit(host, "open-context");
      return;
    case "open-search":
      emit(host, "open-history-search");
      return;
    case "open-debug":
      emit(host, "open-debug-window", command.tab ? { tab: command.tab } : undefined);
      return;
    case "close-chat":
      emit(host, "close-chat");
      return;
    case "toggle-party-panel":
      emit(host, "toggle-party-panel");
      return;
    case "toggle-activity-panel":
      emit(host, "toggle-activity-panel");
      return;
    case "toggle-compressor":
      emit(host, "toggle-compressor");
      return;
    case "compressor-rate":
      emit(host, "compressor-rate", command.rate);
      return;
    default: {
      const exhaustive: never = command;
      throw new Error(`unhandled menu command: ${String(exhaustive)}`);
    }
  }
}
