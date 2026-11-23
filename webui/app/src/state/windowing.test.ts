import { describe, expect, it } from "vitest";
import {
  chatLabel,
  chatSettingsTab,
  connectionGuideChoice,
  debugLinkTab,
  debugWindowTab,
  lorebookWindow,
  settingsTab,
} from "./windowing";
import type { ChatInfo } from "../api/types";

function info(patch: Partial<ChatInfo>): ChatInfo {
  return {
    id: 1,
    universe: "7L7_Mira",
    created_at: 0,
    last_activity: 0,
    turns: 0,
    ...patch,
  };
}

describe("shell windowing helpers", () => {
  it("normalizes chat-settings tabs", () => {
    expect(chatSettingsTab("images")).toBe("images");
    expect(chatSettingsTab("history")).toBe("history");
    expect(chatSettingsTab("state")).toBeUndefined();
    expect(chatSettingsTab("general")).toBe("general");
    expect(chatSettingsTab("bogus")).toBeUndefined();
    expect(chatSettingsTab(undefined)).toBeUndefined();
  });

  it("separates debug link tabs from the render default", () => {
    expect(debugLinkTab("capture")).toBe("capture");
    expect(debugLinkTab("nope")).toBeNull();
    expect(debugWindowTab("overview")).toBe("overview");
    expect(debugWindowTab(undefined)).toBe("");
  });

  it("whitelists settings tabs", () => {
    expect(settingsTab("connections")).toBe("connections");
    expect(settingsTab("scroll")).toBe("scroll");
    expect(settingsTab("bogus")).toBeUndefined();
    expect(settingsTab(undefined)).toBeUndefined();
  });

  it("normalizes a connection-guide request", () => {
    expect(connectionGuideChoice("image", "unselected")).toEqual({
      need: "image",
      reason: "unselected",
    });
    expect(connectionGuideChoice("weird", undefined)).toEqual({ need: "chat", reason: "missing" });
  });

  it("targets the all-books view or the current chat", () => {
    expect(lorebookWindow(true, 3)).toEqual({ kind: "global-lorebook", chatId: null });
    expect(lorebookWindow(false, 3)).toEqual({ kind: "chat-lorebook", chatId: 3 });
  });

  it("labels the chat by name, then universe/scenario, then id", () => {
    expect(chatLabel(info({ name: "Night Watch", scenario: "Dawn", universe: "7L7_Mira" }), 1)).toBe("Night Watch");
    // A name that only repeats the universe or scenario falls back.
    expect(chatLabel(info({ name: "Dawn", scenario: "Dawn", universe: "7L7_Mira" }), 1)).toBe("Mira / Dawn");
    expect(chatLabel(info({ universe: "7L70_Mira" }), 1)).toBe("Mira");
    expect(chatLabel(null, 12)).toBe("chat #12");
    expect(chatLabel(null, null)).toBe("");
  });
});
