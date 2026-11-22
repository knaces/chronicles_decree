import { afterEach, describe, expect, it, vi } from "vitest";
import { dispatchMenuCommand } from "./commands";
import { registerCommands, resetCommands } from "../../state/command-bus";
import type { MenuCommand } from "./types";

let host: HTMLDivElement;

function mountHost(): HTMLDivElement {
  host = document.createElement("div");
  document.body.appendChild(host);
  return host;
}

function listen(name: string): CustomEvent[] {
  const events: CustomEvent[] = [];
  host.addEventListener(name, (event) => events.push(event as CustomEvent));
  return events;
}

afterEach(() => {
  document.body.innerHTML = "";
  resetCommands();
});

describe("menu commands", () => {
  it.each<[MenuCommand, string, unknown]>([
    [{ type: "open-library", library: "promptbook" }, "open-library", "promptbook"],
    [{ type: "open-settings", tab: "images" }, "open-settings", { tab: "images" }],
    [{ type: "open-users" }, "open-users", undefined],
    [{ type: "open-chat-settings" }, "open-chat-settings", undefined],
    [{ type: "open-chat-lorebook", global: true }, "open-chat-lorebook", { global: true }],
    [{ type: "open-search" }, "open-history-search", undefined],
    [{ type: "open-debug" }, "open-debug-window", undefined],
    [{ type: "open-debug", tab: "terminal" }, "open-debug-window", { tab: "terminal" }],
    [{ type: "close-chat" }, "close-chat", undefined],
    [{ type: "toggle-party-panel" }, "toggle-party-panel", undefined],
    [{ type: "toggle-activity-panel" }, "toggle-activity-panel", undefined],
    [{ type: "toggle-compressor" }, "toggle-compressor", undefined],
    [{ type: "compressor-rate", rate: 0.75 }, "compressor-rate", 0.75],
  ])("dispatches %j as %s", (command, eventName, detail) => {
    mountHost();
    const events = listen(eventName);
    dispatchMenuCommand(host, command);
    expect(events).toHaveLength(1);
    if (detail === undefined) {
      expect(events[0].detail == null).toBe(true);
    } else {
      expect(events[0].detail).toEqual(detail);
    }
  });

  it("prefers a registered command handler over bubbling events", () => {
    mountHost();
    const events = listen("close-chat");
    registerCommands((command) => command.type === "close-chat");
    dispatchMenuCommand(host, { type: "close-chat" });
    expect(events).toHaveLength(0);
  });

  it("bubbles and composes so the app shell receives menu commands", () => {
    mountHost();
    const listener = vi.fn();
    document.body.addEventListener("close-chat", listener);
    dispatchMenuCommand(host, { type: "close-chat" });
    expect(listener).toHaveBeenCalledTimes(1);
    const event = listener.mock.calls[0][0] as CustomEvent;
    expect(event.bubbles).toBe(true);
    expect(event.composed).toBe(true);
    document.body.removeEventListener("close-chat", listener);
  });
});
