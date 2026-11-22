import { describe, expect, it } from "vitest";
import {
  APP_SHORTCUTS,
  formatShortcut,
  matchShortcut,
  shortcutCombo,
} from "./shortcuts";

function key(
  value: string,
  modifiers: Partial<KeyboardEvent> = {},
): KeyboardEvent {
  return {
    key: value,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    isComposing: false,
    repeat: false,
    target: null,
    ...modifiers,
  } as KeyboardEvent;
}

describe("shortcut registry", () => {
  it("maps modifiers to canonical combos", () => {
    expect(shortcutCombo(key("L", { ctrlKey: true, shiftKey: true }))).toBe("mod+shift+l");
    expect(shortcutCombo(key(",", { metaKey: true }))).toBe("mod+,");
    expect(shortcutCombo(key("Shift", { shiftKey: true }))).toBe("shift");
  });

  it("finds global and chat shortcuts", () => {
    expect(matchShortcut(key(",", { ctrlKey: true }), false)?.id).toBe("settings");
    expect(matchShortcut(key("f", { ctrlKey: true, shiftKey: true }), false)?.id).toBe("search");
    expect(matchShortcut(key("l", { ctrlKey: true, shiftKey: true }), false)).toBeNull();
    expect(matchShortcut(key("l", { ctrlKey: true, shiftKey: true }), true)?.id).toBe(
      "chat-lorebooks",
    );
  });

  it("does not steal plain keys from a text field", () => {
    const input = { tagName: "INPUT", isContentEditable: false } as unknown as HTMLElement;
    expect(matchShortcut(key(",", { target: input }), true)).toBeNull();
    expect(matchShortcut(key(",", { ctrlKey: true, target: input }), true)?.id).toBe("settings");
  });

  it("ignores handled and composing events", () => {
    expect(matchShortcut(key(",", { ctrlKey: true, defaultPrevented: true }), true)).toBeNull();
    expect(matchShortcut(key(",", { ctrlKey: true, isComposing: true }), true)).toBeNull();
  });

  it("formats labels for help", () => {
    expect(formatShortcut("mod+shift+l")).toBe("Ctrl+Shift+L");
    expect(formatShortcut("mod+,")).toBe("Ctrl+,");
    expect(APP_SHORTCUTS.every((shortcut) => shortcut.label.length > 0)).toBe(true);
  });
});
