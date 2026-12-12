import { describe, expect, it, vi } from "vitest";
import {
  chordsMatch,
  createKeyRegistry,
  isEditableTarget,
  shellBindings,
} from "./key-scope";
import type { KeyBinding } from "./key-scope";

interface TestEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

function chordEvent(partial: Partial<TestEvent> = {}): TestEvent {
  return {
    key: "b",
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...partial,
  };
}

function keyboardEvent(
  partial: Partial<TestEvent> & {
    target?: EventTarget | null;
    defaultPrevented?: boolean;
    isComposing?: boolean;
  } = {},
): KeyboardEvent {
  return {
    ...chordEvent(),
    target: null,
    defaultPrevented: false,
    isComposing: false,
    ...partial,
  } as unknown as KeyboardEvent;
}

function binding(overrides: Partial<KeyBinding> & { id: string }): KeyBinding {
  return {
    label: overrides.id,
    group: "Test",
    chord: { key: "b", ctrl: true },
    run: () => {},
    ...overrides,
  };
}

describe("chordsMatch", () => {
  it("matches Ctrl or Cmd for a ctrl chord", () => {
    const chord = { key: "b", ctrl: true };
    expect(chordsMatch(chordEvent({ ctrlKey: true }), chord)).toBe(true);
    expect(chordsMatch(chordEvent({ metaKey: true }), chord)).toBe(true);
    expect(chordsMatch(chordEvent({ ctrlKey: true, metaKey: true }), chord)).toBe(true);
    expect(chordsMatch(chordEvent(), chord)).toBe(false);
  });

  it("matches an explicit meta chord only while Cmd is down", () => {
    const chord = { key: "b", meta: true };
    expect(chordsMatch(chordEvent({ metaKey: true }), chord)).toBe(true);
    expect(chordsMatch(chordEvent({ ctrlKey: true }), chord)).toBe(false);
    expect(chordsMatch(chordEvent(), chord)).toBe(false);
  });

  it("requires explicit modifiers to be exactly down", () => {
    const chord = { key: "b", ctrl: true, shift: true };
    expect(chordsMatch(chordEvent({ ctrlKey: true, shiftKey: true }), chord)).toBe(true);
    expect(chordsMatch(chordEvent({ ctrlKey: true }), chord)).toBe(false);
    expect(chordsMatch(chordEvent({ ctrlKey: true, shiftKey: true, altKey: true }), chord)).toBe(
      false,
    );
  });

  it("keeps Ctrl+B and Ctrl+Shift+B mutually exclusive", () => {
    const plain = { key: "b", ctrl: true };
    const shifted = { key: "b", ctrl: true, shift: true };
    const shiftedEvent = chordEvent({ ctrlKey: true, shiftKey: true });
    expect(chordsMatch(shiftedEvent, plain)).toBe(false);
    expect(chordsMatch(shiftedEvent, shifted)).toBe(true);
  });

  it("compares keys case-insensitively", () => {
    expect(chordsMatch(chordEvent({ key: "B", ctrlKey: true }), { key: "b", ctrl: true })).toBe(
      true,
    );
    expect(chordsMatch(chordEvent({ key: "k", ctrlKey: true }), { key: "b", ctrl: true })).toBe(
      false,
    );
  });

  it("matches a modifier-free chord only with no modifiers down", () => {
    expect(chordsMatch(chordEvent(), { key: "b" })).toBe(true);
    expect(chordsMatch(chordEvent({ ctrlKey: true }), { key: "b" })).toBe(false);
  });
});

describe("isEditableTarget", () => {
  it("treats form controls as editable", () => {
    expect(isEditableTarget({ tagName: "INPUT" } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: "TEXTAREA" } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: "SELECT" } as unknown as EventTarget)).toBe(true);
  });

  it("treats contenteditable elements as editable", () => {
    expect(
      isEditableTarget({ tagName: "DIV", isContentEditable: true } as unknown as EventTarget),
    ).toBe(true);
    expect(
      isEditableTarget({
        tagName: "DIV",
        isContentEditable: false,
        closest: () => ({}) as Element,
      } as unknown as EventTarget),
    ).toBe(true);
  });

  it("rejects non-elements and plain elements", () => {
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget({ tagName: "DIV" } as unknown as EventTarget)).toBe(false);
    expect(isEditableTarget({ nodeType: 9 } as unknown as EventTarget)).toBe(false);
    expect(
      isEditableTarget({
        tagName: "DIV",
        isContentEditable: false,
        closest: () => null,
      } as unknown as EventTarget),
    ).toBe(false);
  });
});

describe("createKeyRegistry.handle", () => {
  it("runs the first matching binding only", () => {
    const first = vi.fn();
    const second = vi.fn();
    const registry = createKeyRegistry([
      binding({ id: "first", run: first }),
      binding({ id: "second", run: second }),
    ]);
    expect(registry.handle(keyboardEvent({ ctrlKey: true }))).toBe(true);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });

  it("ignores prevented and composing events", () => {
    const run = vi.fn();
    const registry = createKeyRegistry([binding({ id: "one", run })]);
    expect(registry.handle(keyboardEvent({ ctrlKey: true, defaultPrevented: true }))).toBe(false);
    expect(registry.handle(keyboardEvent({ ctrlKey: true, isComposing: true }))).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it("suppresses bindings in editable targets unless they opt in", () => {
    const blocked = vi.fn();
    const allowed = vi.fn();
    const registry = createKeyRegistry([
      binding({ id: "blocked", run: blocked }),
      binding({
        id: "allowed",
        chord: { key: "b", alt: true },
        allowInEditable: true,
        run: allowed,
      }),
    ]);

    const input = keyboardEvent({
      ctrlKey: true,
      target: { tagName: "INPUT" } as unknown as EventTarget,
    });
    expect(registry.handle(input)).toBe(false);
    expect(blocked).not.toHaveBeenCalled();

    const alt = keyboardEvent({
      key: "b",
      altKey: true,
      target: { tagName: "INPUT" } as unknown as EventTarget,
    });
    expect(registry.handle(alt)).toBe(true);
    expect(allowed).toHaveBeenCalledTimes(1);
  });

  it("skips bindings whose when() is false", () => {
    const skipped = vi.fn();
    const fallback = vi.fn();
    const registry = createKeyRegistry([
      binding({ id: "skipped", when: () => false, run: skipped }),
      binding({ id: "fallback", run: fallback }),
    ]);
    expect(registry.handle(keyboardEvent({ ctrlKey: true }))).toBe(true);
    expect(skipped).not.toHaveBeenCalled();
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it("stops handling after unregister", () => {
    const run = vi.fn();
    const registry = createKeyRegistry();
    const off = registry.register(binding({ id: "one", run }));
    expect(registry.bindings()).toHaveLength(1);
    off();
    expect(registry.bindings()).toHaveLength(0);
    expect(registry.handle(keyboardEvent({ ctrlKey: true }))).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("shellBindings", () => {
  function setup() {
    const actions = {
      toggleRail: vi.fn(),
      toggleSpotlight: vi.fn(),
      closeActiveTab: vi.fn(),
    };
    return { actions, registry: createKeyRegistry(shellBindings(actions)) };
  }

  it("maps Ctrl+B to the left rail only", () => {
    const { actions, registry } = setup();
    expect(registry.handle(keyboardEvent({ key: "b", ctrlKey: true }))).toBe(true);
    expect(actions.toggleRail).toHaveBeenCalledTimes(1);
    expect(actions.toggleRail).toHaveBeenCalledWith("left");
    expect(actions.toggleSpotlight).not.toHaveBeenCalled();
    expect(actions.closeActiveTab).not.toHaveBeenCalled();
  });

  it("maps Ctrl+Shift+B to the right rail only", () => {
    const { actions, registry } = setup();
    expect(
      registry.handle(keyboardEvent({ key: "b", ctrlKey: true, shiftKey: true })),
    ).toBe(true);
    expect(actions.toggleRail).toHaveBeenCalledTimes(1);
    expect(actions.toggleRail).toHaveBeenCalledWith("right");
  });

  it("maps Ctrl+K to the spotlight", () => {
    const { actions, registry } = setup();
    expect(registry.handle(keyboardEvent({ key: "k", ctrlKey: true }))).toBe(true);
    expect(actions.toggleSpotlight).toHaveBeenCalledTimes(1);
    expect(actions.toggleRail).not.toHaveBeenCalled();
  });

  it("maps Alt+W to closing the active tab", () => {
    const { actions, registry } = setup();
    expect(registry.handle(keyboardEvent({ key: "w", altKey: true }))).toBe(true);
    expect(actions.closeActiveTab).toHaveBeenCalledTimes(1);
    expect(actions.toggleSpotlight).not.toHaveBeenCalled();
  });

  it("declares the shell shortcut ids and groups", () => {
    const bindings = shellBindings({
      toggleRail: () => {},
      toggleSpotlight: () => {},
      closeActiveTab: () => {},
    });
    expect(bindings.map((entry) => entry.id)).toEqual([
      "shell.toggleLeftRail",
      "shell.toggleRightRail",
      "shell.spotlight",
      "shell.closeActiveTab",
    ]);
    expect(bindings.map((entry) => entry.group)).toEqual([
      "Layout",
      "Layout",
      "Navigation",
      "Tabs",
    ]);
  });
});
