// Chat stream binding module (ui-foundation.md 13.3 D-14): the surface-scoped
// Alt+Arrow chords, their labels, and their routing. No registry listener here.

import { describe, expect, it, vi } from "vitest";
import { createKeyRegistry, mountScope } from "../../shell/key-scope";
import { overlayStack } from "../../shell/overlay-stack";
import { streamBindings } from "./stream-bindings";

function keyEvent(key: string, modifiers: { altKey?: boolean } = {}): {
  event: KeyboardEvent;
  prevented(): number;
} {
  let prevented = 0;
  const event = {
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: modifiers.altKey ?? false,
    target: null,
    defaultPrevented: false,
    isComposing: false,
    preventDefault: () => {
      prevented += 1;
    },
  } as unknown as KeyboardEvent;
  return { event, prevented: () => prevented };
}

function actions() {
  return {
    previousTurn: vi.fn(),
    nextTurn: vi.fn(),
    latest: vi.fn(),
    variant: vi.fn(),
  };
}

describe("streamBindings", () => {
  it("declares the surface chat ids, chords, and labels", () => {
    const bindings = streamBindings(actions());
    expect(
      bindings.map(({ id, label, group, scope, chord }) => ({
        id,
        label,
        group,
        scope,
        chord,
      })),
    ).toEqual([
      {
        id: "chat.stream.previousTurn",
        label: "Previous turn",
        group: "Chat",
        scope: "surface",
        chord: { key: "ArrowUp", alt: true },
      },
      {
        id: "chat.stream.nextTurn",
        label: "Next turn",
        group: "Chat",
        scope: "surface",
        chord: { key: "ArrowDown", alt: true },
      },
      {
        id: "chat.stream.latest",
        label: "Jump to latest",
        group: "Chat",
        scope: "surface",
        chord: { key: "End", alt: true },
      },
      {
        id: "chat.stream.previousVariant",
        label: "Previous variant",
        group: "Chat",
        scope: "surface",
        chord: { key: "ArrowLeft", alt: true },
      },
      {
        id: "chat.stream.nextVariant",
        label: "Next variant",
        group: "Chat",
        scope: "surface",
        chord: { key: "ArrowRight", alt: true },
      },
    ]);
  });

  it("routes each chord to its action while the surface scope is mounted", () => {
    const routes = actions();
    const registry = createKeyRegistry(streamBindings(routes));
    const scope = mountScope("surface");
    try {
      const up = keyEvent("ArrowUp", { altKey: true });
      expect(registry.handle(up.event)).toBe(true);
      expect(routes.previousTurn).toHaveBeenCalledTimes(1);
      // The chord consumes the browser's own gesture (Alt+Left is Back).
      expect(up.prevented()).toBe(1);

      expect(registry.handle(keyEvent("ArrowDown", { altKey: true }).event)).toBe(true);
      expect(routes.nextTurn).toHaveBeenCalledTimes(1);

      expect(registry.handle(keyEvent("End", { altKey: true }).event)).toBe(true);
      expect(routes.latest).toHaveBeenCalledTimes(1);

      const left = keyEvent("ArrowLeft", { altKey: true });
      expect(registry.handle(left.event)).toBe(true);
      expect(routes.variant).toHaveBeenLastCalledWith(-1);
      expect(left.prevented()).toBe(1);

      expect(registry.handle(keyEvent("ArrowRight", { altKey: true }).event)).toBe(true);
      expect(routes.variant).toHaveBeenLastCalledWith(1);

      // The same key without Alt is not a stream chord.
      expect(registry.handle(keyEvent("ArrowUp").event)).toBe(false);
      expect(routes.previousTurn).toHaveBeenCalledTimes(1);
    } finally {
      scope();
    }
  });

  it("stays inert while a dialog owns focus", () => {
    const routes = actions();
    const registry = createKeyRegistry(streamBindings(routes));
    const scope = mountScope("surface");
    const entry = overlayStack.push({ kind: "dialog", onEsc: vi.fn() });
    try {
      expect(registry.handle(keyEvent("ArrowUp", { altKey: true }).event)).toBe(false);
      expect(routes.previousTurn).not.toHaveBeenCalled();
    } finally {
      overlayStack.remove(entry);
      scope();
    }
  });
});
