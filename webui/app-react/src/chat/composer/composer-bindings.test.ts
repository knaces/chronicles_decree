import { afterEach, describe, expect, it, vi } from "vitest";
import { chordsMatch } from "../../shell/key-scope";
import { overlayStack } from "../../shell/overlay-stack";
import { composerBindings, dialogOwnsFocus } from "./composer-bindings";

function keyEvent(init: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return {
    key: "Enter",
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    preventDefault: () => {},
    ...init,
  } as KeyboardEvent;
}

afterEach(() => {
  overlayStack.clear();
});

describe("composerBindings", () => {
  it("registers Ctrl/Cmd+Enter as an editable-scope-allowed commit", () => {
    const commit = vi.fn();
    const bindings = composerBindings(commit);
    expect(bindings).toHaveLength(1);
    const binding = bindings[0];
    if (!binding) throw new Error("missing binding");
    expect(binding.id).toBe("composer.commit");
    expect(binding.allowInEditable).toBe(true);
    expect(binding.chord).toEqual({ key: "Enter", ctrl: true });
    expect(chordsMatch(keyEvent({ ctrlKey: true }), binding.chord)).toBe(true);
    expect(chordsMatch(keyEvent({ metaKey: true }), binding.chord)).toBe(true);
    expect(chordsMatch(keyEvent(), binding.chord)).toBe(false);
  });

  it("prevents the default and commits once", () => {
    const commit = vi.fn();
    const binding = composerBindings(commit)[0];
    if (!binding) throw new Error("missing binding");
    const preventDefault = vi.fn();
    binding.run(keyEvent({ preventDefault }));
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("does not fire while a dialog owns focus", () => {
    const binding = composerBindings(() => {})[0];
    if (!binding) throw new Error("missing binding");
    const entry = overlayStack.push({ kind: "dialog" });
    expect(dialogOwnsFocus()).toBe(true);
    expect(binding.when?.()).toBe(false);
    overlayStack.remove(entry);
    expect(dialogOwnsFocus()).toBe(false);
    expect(binding.when?.()).toBe(true);
  });
});
