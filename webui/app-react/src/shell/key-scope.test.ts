import { describe, expect, it, vi } from "vitest";
import {
  chordLabel,
  chordsMatch,
  createKeyRegistry,
  helpEntries,
  isEditableTarget,
  mountScope,
  registerBindings,
  shellBindings,
  shellKeyRegistry,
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

describe("shellKeyRegistry", () => {
  it("registers bindings into the one document registry and disposes each", () => {
    const before = shellKeyRegistry.bindings().length;
    const one = binding({ id: "test.one", run: vi.fn() });
    const two = binding({ id: "test.two", run: vi.fn() });

    const dispose = registerBindings([one, two]);
    expect(shellKeyRegistry.bindings().length).toBe(before + 2);
    expect(shellKeyRegistry.handle(keyboardEvent({ ctrlKey: true }))).toBe(true);

    dispose();
    expect(shellKeyRegistry.bindings().length).toBe(before);
  });

  it("is idempotent per disposer and tolerates an empty list", () => {
    const dispose = registerBindings([]);
    expect(dispose).toBeTypeOf("function");
    dispose();
    const before = shellKeyRegistry.bindings().length;
    const disposeOne = registerBindings([binding({ id: "test.single" })]);
    disposeOne();
    disposeOne();
    expect(shellKeyRegistry.bindings().length).toBe(before);
  });
});

describe("shellBindings", () => {
  function setup() {
    const actions = {
      toggleRail: vi.fn(),
      toggleSpotlight: vi.fn(),
      closeActiveTab: vi.fn(),
      openShortcutHelp: vi.fn(),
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

  it("maps Ctrl+K to the spotlight from an editable target", () => {
    const { actions, registry } = setup();
    const textarea = keyboardEvent({
      key: "k",
      ctrlKey: true,
      target: { tagName: "TEXTAREA" } as unknown as EventTarget,
    });
    expect(registry.handle(textarea)).toBe(true);
    expect(actions.toggleSpotlight).toHaveBeenCalledTimes(1);
    expect(actions.toggleRail).not.toHaveBeenCalled();
  });

  it("keeps editable suppression for the other shell bindings", () => {
    const { actions, registry } = setup();
    const editable = { tagName: "TEXTAREA" } as unknown as EventTarget;
    expect(registry.handle(keyboardEvent({ key: "b", ctrlKey: true, target: editable }))).toBe(
      false,
    );
    expect(
      registry.handle(
        keyboardEvent({ key: "b", ctrlKey: true, shiftKey: true, target: editable }),
      ),
    ).toBe(false);
    expect(
      registry.handle(keyboardEvent({ key: "w", altKey: true, target: editable })),
    ).toBe(false);
    expect(
      registry.handle(keyboardEvent({ key: "?", shiftKey: true, target: editable })),
    ).toBe(false);
    expect(actions.toggleRail).not.toHaveBeenCalled();
    expect(actions.closeActiveTab).not.toHaveBeenCalled();
    expect(actions.openShortcutHelp).not.toHaveBeenCalled();
  });

  it("exposes the spotlight editable opt-in through helpEntries", () => {
    const dispose = registerBindings(
      shellBindings({
        toggleRail: () => {},
        toggleSpotlight: () => {},
        closeActiveTab: () => {},
        openShortcutHelp: () => {},
      }),
    );
    try {
      const entries = helpEntries();
      const spotlight = entries.find((entry) => entry.id === "shell.spotlight");
      expect(spotlight).toMatchObject({
        allowInEditable: true,
        chord: { key: "k", ctrl: true },
      });
      for (const id of [
        "shell.toggleLeftRail",
        "shell.toggleRightRail",
        "shell.shortcutHelp",
        "shell.closeActiveTab",
      ]) {
        expect(entries.find((entry) => entry.id === id)?.allowInEditable).toBe(false);
      }
    } finally {
      dispose();
    }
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
      openShortcutHelp: () => {},
    });
    expect(bindings.map((entry) => entry.id)).toEqual([
      "shell.toggleLeftRail",
      "shell.toggleRightRail",
      "shell.spotlight",
      "shell.shortcutHelp",
      "shell.closeActiveTab",
    ]);
    expect(bindings.map((entry) => entry.group)).toEqual([
      "Layout",
      "Layout",
      "Navigation",
      "Navigation",
      "Tabs",
    ]);
  });

  it("opens the shortcut sheet on ? but never from an editable target", () => {
    const { actions, registry } = setup();
    const input = keyboardEvent({
      key: "?",
      shiftKey: true,
      target: { tagName: "INPUT" } as unknown as EventTarget,
    });
    expect(registry.handle(input)).toBe(false);
    expect(actions.openShortcutHelp).not.toHaveBeenCalled();

    expect(registry.handle(keyboardEvent({ key: "?", shiftKey: true }))).toBe(true);
    expect(actions.openShortcutHelp).toHaveBeenCalledTimes(1);
    expect(actions.toggleSpotlight).not.toHaveBeenCalled();
  });
});

describe("key scopes", () => {
  it("runs overlay before surface before global on one chord", () => {
    const calls: string[] = [];
    const registry = createKeyRegistry([
      binding({ id: "global", run: () => calls.push("global") }),
      binding({ id: "surface", scope: "surface", run: () => calls.push("surface") }),
      binding({ id: "overlay", scope: "overlay", run: () => calls.push("overlay") }),
    ]);
    const press = (): boolean => registry.handle(keyboardEvent({ key: "b", ctrlKey: true }));

    expect(press()).toBe(true);
    expect(calls).toEqual(["global"]);

    const surface = mountScope("surface");
    try {
      expect(press()).toBe(true);
      expect(calls).toEqual(["global", "surface"]);

      const overlay = mountScope("overlay");
      try {
        expect(press()).toBe(true);
        expect(calls).toEqual(["global", "surface", "overlay"]);
      } finally {
        overlay();
      }

      expect(press()).toBe(true);
      expect(calls[calls.length - 1]).toBe("surface");
    } finally {
      surface();
    }

    expect(press()).toBe(true);
    expect(calls[calls.length - 1]).toBe("global");
  });

  it("falls through a mounted scope that has no matching chord", () => {
    const surface = vi.fn();
    const global = vi.fn();
    const registry = createKeyRegistry([
      binding({
        id: "surface",
        scope: "surface",
        chord: { key: "j", ctrl: true },
        run: surface,
      }),
      binding({ id: "global", run: global }),
    ]);
    const dispose = mountScope("surface");
    try {
      expect(registry.handle(keyboardEvent({ key: "b", ctrlKey: true }))).toBe(true);
      expect(global).toHaveBeenCalledTimes(1);
      expect(surface).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it("counts mounts so a StrictMode pair nets out exactly", () => {
    const surface = vi.fn();
    const global = vi.fn();
    const registry = createKeyRegistry([
      binding({ id: "surface", scope: "surface", run: surface }),
      binding({ id: "global", run: global }),
    ]);
    const first = mountScope("surface");
    const second = mountScope("surface");
    const press = (): boolean => registry.handle(keyboardEvent({ key: "b", ctrlKey: true }));

    // One disposal leaves the other mount open; disposing that same disposer
    // again must not close it a second time.
    first();
    first();
    expect(press()).toBe(true);
    expect(surface).toHaveBeenCalledTimes(1);
    expect(global).not.toHaveBeenCalled();

    second();
    expect(press()).toBe(true);
    expect(global).toHaveBeenCalledTimes(1);
  });
});

describe("chordLabel", () => {
  it("prints modifiers in Ctrl/Cmd, Alt, Shift order", () => {
    expect(chordLabel({ key: "b", ctrl: true, shift: true })).toBe(
      "Ctrl/Cmd+Shift+B",
    );
    expect(chordLabel({ key: "b", ctrl: true, alt: true, shift: true })).toBe(
      "Ctrl/Cmd+Alt+Shift+B",
    );
    expect(chordLabel({ key: "b", alt: true })).toBe("Alt+B");
    expect(chordLabel({ key: "b" })).toBe("B");
    expect(chordLabel({ key: "b", meta: true })).toBe("Cmd+B");
  });

  it("keeps named keys and symbols", () => {
    expect(chordLabel({ key: "ArrowUp", alt: true })).toBe("Alt+ArrowUp");
    expect(chordLabel({ key: "End", alt: true })).toBe("Alt+End");
    expect(chordLabel({ key: "Enter", ctrl: true })).toBe("Ctrl/Cmd+Enter");
    expect(chordLabel({ key: "Escape" })).toBe("Escape");
    expect(chordLabel({ key: "/" })).toBe("/");
    expect(chordLabel({ key: "?", shift: true })).toBe("Shift+?");
  });
});

describe("helpEntries", () => {
  it("lists registered bindings in registration order with their scope", () => {
    const dispose = registerBindings([
      binding({ id: "test.help.one", label: "One", group: "Alpha" }),
      binding({
        id: "test.help.two",
        label: "Two",
        group: "Beta",
        scope: "surface",
        chord: { key: "ArrowUp", alt: true },
        allowInEditable: true,
      }),
    ]);
    try {
      const ids = helpEntries().map((entry) => entry.id);
      expect(ids.indexOf("test.help.one")).toBeLessThan(ids.indexOf("test.help.two"));

      const two = helpEntries().find((entry) => entry.id === "test.help.two");
      expect(two).toMatchObject({
        label: "Two",
        group: "Beta",
        scope: "surface",
        chord: { key: "ArrowUp", alt: true },
        allowInEditable: true,
      });

      const one = helpEntries().find((entry) => entry.id === "test.help.one");
      expect(one?.scope).toBe("global");
      expect(one?.allowInEditable).toBe(false);
    } finally {
      dispose();
    }
  });

  it("dedupes by id and keeps the latest registration's row", () => {
    const disposeFirst = registerBindings([
      binding({ id: "test.help.dup", label: "Old", group: "Alpha" }),
    ]);
    const disposeSecond = registerBindings([
      binding({ id: "test.help.dup", label: "New", group: "Beta" }),
    ]);
    try {
      const rows = helpEntries().filter((entry) => entry.id === "test.help.dup");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ label: "New", group: "Beta" });
    } finally {
      disposeFirst();
      disposeSecond();
      expect(helpEntries().some((entry) => entry.id === "test.help.dup")).toBe(false);
    }
  });
});
