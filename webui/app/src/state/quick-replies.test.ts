import { describe, expect, it, beforeEach } from "vitest";
import {
  findQuickReply,
  publishQuickReplies,
  quickReplySuggestions,
  resolveQuickReply,
  subscribeQuickReplies,
} from "./quick-replies";
import type { QuickReply } from "../api/types";

const replies: QuickReply[] = [
  { name: "Greet", text: "Hello {{user}}.", shortcut: "/hi", position: 1000 },
  { name: "OOC", text: "(OOC: keep it short.)", shortcut: "/ooc", position: 2000 },
  { name: "Plain", text: "No shortcut here.", position: 3000 },
];

describe("quick replies", () => {
  beforeEach(() => {
    publishQuickReplies(replies);
  });

  it("finds entries by name", () => {
    expect(findQuickReply("Greet")?.text).toContain("Hello");
    expect(findQuickReply("missing")).toBeUndefined();
  });

  it("expands a leading shortcut case-insensitively", () => {
    expect(resolveQuickReply("/hi")).toBe("Hello {{user}}.");
    expect(resolveQuickReply("/HI")).toBe("Hello {{user}}.");
    expect(resolveQuickReply("  /ooc  ")).toBe("(OOC: keep it short.)");
  });

  it("appends trailing text after the snippet", () => {
    expect(resolveQuickReply("/hi there")).toBe("Hello {{user}}. there");
  });

  it("leaves unmatched text and /image alone", () => {
    expect(resolveQuickReply("hello")).toBe("hello");
    expect(resolveQuickReply("/nope")).toBe("/nope");
    expect(resolveQuickReply("/image sunset")).toBe("/image sunset");
    // A shortcut only expands as the leading token.
    expect(resolveQuickReply("say /hi")).toBe("say /hi");
  });

  it("reserves every prompt-command token", () => {
    publishQuickReplies([
      ...replies,
      { name: "Roll", text: "rolled", shortcut: "/roll", position: 4000 },
    ]);
    expect(resolveQuickReply("/roll d20")).toBe("/roll d20");
    expect(quickReplySuggestions("/roll")).toEqual([]);
    expect(quickReplySuggestions("/party")).toEqual([]);
    // Prefix-only matches are not reserved: only the whole token is.
    expect(quickReplySuggestions("/r").map((r) => r.name)).toEqual(["Roll"]);
  });

  it("suggests shortcuts in command mode", () => {
    expect(quickReplySuggestions("/").map((r) => r.name)).toEqual(["Greet", "OOC"]);
    expect(quickReplySuggestions("/h").map((r) => r.shortcut)).toEqual(["/hi"]);
    expect(quickReplySuggestions("/HI").map((r) => r.name)).toEqual(["Greet"]);
    expect(quickReplySuggestions("/hi there")).toEqual([]);
    expect(quickReplySuggestions("hello /hi")).toEqual([]);
    expect(quickReplySuggestions("/nope")).toEqual([]);
    expect(quickReplySuggestions("/image")).toEqual([]);
  });

  it("notifies local subscribers on publish and fires with the cache", () => {
    const seen: QuickReply[][] = [];
    const off = subscribeQuickReplies((items) => seen.push(items));
    publishQuickReplies([{ name: "New", text: "text", position: 1000 }]);
    off();
    publishQuickReplies([]);
    expect(seen).toHaveLength(2);
    expect(seen[0].map((item) => item.name)).toEqual(["Greet", "OOC", "Plain"]);
    expect(seen[1][0].name).toBe("New");
  });
});
