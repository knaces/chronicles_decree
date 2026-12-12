// @vitest-environment happy-dom
// The U-3 probe: Escape closes exactly one layer, and an open menu absorbs it
// before the window behind the menu can close. Layers rank by kind, and the
// one listener claims the key in the capture phase.

import { describe, expect, it, vi } from "vitest";
import { createOverlayStack } from "./overlay-stack";

interface FakeKeyEvent {
  event: KeyboardEvent;
  prevented(): number;
  stopped(): number;
}

function keyEvent(
  overrides: {
    key?: string;
    defaultPrevented?: boolean;
    isComposing?: boolean;
    target?: EventTarget | null;
  } = {},
): FakeKeyEvent {
  let prevented = 0;
  let stopped = 0;
  const event = {
    key: overrides.key ?? "Escape",
    defaultPrevented: overrides.defaultPrevented ?? false,
    isComposing: overrides.isComposing ?? false,
    target: overrides.target ?? null,
    preventDefault() {
      prevented += 1;
    },
    stopPropagation() {
      stopped += 1;
    },
  } as unknown as KeyboardEvent;
  return { event, prevented: () => prevented, stopped: () => stopped };
}

function fakeBindingTarget() {
  const listeners = new Set<(event: KeyboardEvent) => void>();
  let adds = 0;
  let removes = 0;
  return {
    target: {
      addEventListener(_type: string, listener: (event: KeyboardEvent) => void) {
        adds += 1;
        listeners.add(listener);
      },
      removeEventListener(_type: string, listener: (event: KeyboardEvent) => void) {
        removes += 1;
        listeners.delete(listener);
      },
    },
    emit(event: KeyboardEvent): void {
      for (const listener of [...listeners]) listener(event);
    },
    adds: () => adds,
    removes: () => removes,
    live: () => listeners.size,
  };
}

describe("overlay stack", () => {
  it("reports empty when no layer is mounted", () => {
    const stack = createOverlayStack({ hasOpenMenu: () => false });
    expect(stack.size()).toBe(0);
    expect(stack.top()).toBeNull();
    expect(stack.handleEscape()).toBe("empty");
  });

  it("closes a window-only stack through its onEsc", () => {
    const stack = createOverlayStack({ hasOpenMenu: () => false });
    const onEsc = vi.fn();
    const id = stack.push({ kind: "window", onEsc });

    expect(stack.size()).toBe(1);
    expect(stack.top()?.id).toBe(id);
    expect(stack.isTop(id)).toBe(true);
    expect(stack.handleEscape()).toBe("closed");
    expect(onEsc).toHaveBeenCalledTimes(1);
  });

  it("closes only the top layer when a dialog is pushed over a window", () => {
    const stack = createOverlayStack({ hasOpenMenu: () => false });
    const windowEsc = vi.fn();
    const dialogEsc = vi.fn();
    const windowId = stack.push({ kind: "window", onEsc: windowEsc });
    const dialogId = stack.push({ kind: "dialog", onEsc: dialogEsc });

    expect(stack.isTop(dialogId)).toBe(true);
    expect(stack.isTop(windowId)).toBe(false);
    expect(stack.handleEscape()).toBe("closed");
    expect(dialogEsc).toHaveBeenCalledTimes(1);
    expect(windowEsc).not.toHaveBeenCalled();
    expect(stack.size()).toBe(2);

    // Closing the dialog removes its entry; the next Escape reaches the window.
    stack.remove(dialogId);
    expect(stack.handleEscape()).toBe("closed");
    expect(windowEsc).toHaveBeenCalledTimes(1);
  });

  it("blocks Escape while a menu is open, then closes the window after it shuts", () => {
    let menuOpen = true;
    const stack = createOverlayStack({ hasOpenMenu: () => menuOpen });
    const onEsc = vi.fn();
    stack.push({ kind: "window", onEsc });

    expect(stack.handleEscape()).toBe("blocked");
    expect(onEsc).not.toHaveBeenCalled();
    expect(stack.size()).toBe(1);

    menuOpen = false;
    expect(stack.handleEscape()).toBe("closed");
    expect(onEsc).toHaveBeenCalledTimes(1);
  });

  it("answers self for a layer that owns its own Escape and leaves it on top", () => {
    const stack = createOverlayStack({ hasOpenMenu: () => false });
    const windowEsc = vi.fn();
    stack.push({ kind: "window", onEsc: windowEsc });
    const dialogId = stack.push({ kind: "dialog" });

    expect(stack.handleEscape()).toBe("self");
    expect(windowEsc).not.toHaveBeenCalled();
    expect(stack.isTop(dialogId)).toBe(true);
    expect(stack.size()).toBe(2);

    stack.remove(dialogId);
    expect(stack.handleEscape()).toBe("closed");
    expect(windowEsc).toHaveBeenCalledTimes(1);
  });

  it("removes entries and clears the stack", () => {
    const stack = createOverlayStack({ hasOpenMenu: () => false });
    const first = stack.push({ kind: "window", onEsc: () => {} });
    const second = stack.push({ kind: "lightbox", onEsc: () => {} });

    stack.remove(first);
    expect(stack.size()).toBe(1);
    expect(stack.top()?.id).toBe(second);
    stack.remove("missing");
    expect(stack.size()).toBe(1);

    stack.clear();
    expect(stack.size()).toBe(0);
    expect(stack.handleEscape()).toBe("empty");
  });
});

describe("overlay stack rank", () => {
  it("keeps a dialog above a window that is pushed after it", () => {
    const stack = createOverlayStack({ hasOpenMenu: () => false });
    const dialogId = stack.push({ kind: "dialog", onEsc: () => {} });
    const windowId = stack.push({ kind: "window", onEsc: () => {} });

    expect(stack.top()?.id).toBe(dialogId);
    expect(stack.isTop(windowId)).toBe(false);
    expect(stack.size()).toBe(2);
  });

  it("ranks the spotlight above both a dialog and a window", () => {
    const stack = createOverlayStack({ hasOpenMenu: () => false });
    stack.push({ kind: "window", onEsc: () => {} });
    stack.push({ kind: "dialog", onEsc: () => {} });
    const spotlightId = stack.push({ kind: "spotlight", onEsc: () => {} });

    expect(stack.top()?.id).toBe(spotlightId);

    // A dialog opened after the spotlight still sits one rank below it.
    const lateDialog = stack.push({ kind: "dialog", onEsc: () => {} });
    expect(stack.top()?.id).toBe(spotlightId);
    expect(stack.isTop(lateDialog)).toBe(false);
  });

  it("gives two windows to the latest push", () => {
    const stack = createOverlayStack({ hasOpenMenu: () => false });
    const first = stack.push({ kind: "window", onEsc: () => {} });
    const second = stack.push({ kind: "window", onEsc: () => {} });

    expect(stack.top()?.id).toBe(second);
    stack.remove(second);
    expect(stack.top()?.id).toBe(first);
  });

  it("breaks the dialog/lightbox tie by push order", () => {
    const stack = createOverlayStack({ hasOpenMenu: () => false });
    const dialogId = stack.push({ kind: "dialog", onEsc: () => {} });
    const lightboxId = stack.push({ kind: "lightbox", onEsc: () => {} });

    expect(stack.top()?.id).toBe(lightboxId);
    stack.remove(lightboxId);

    const secondDialog = stack.push({ kind: "dialog", onEsc: () => {} });
    expect(stack.top()?.id).toBe(secondDialog);
    expect(stack.isTop(dialogId)).toBe(false);
  });
});

describe("overlay stack binding", () => {
  it("attaches one listener, suppresses editable/composing/default-prevented keys, and disposes", () => {
    const stack = createOverlayStack({ hasOpenMenu: () => false });
    const onEsc = vi.fn();
    stack.push({ kind: "window", onEsc });
    const fake = fakeBindingTarget();

    const dispose = stack.bind(fake.target);
    const second = stack.bind(fake.target);
    expect(fake.adds()).toBe(1);
    expect(second).toBe(dispose);

    fake.emit(keyEvent({ key: "a" }).event);
    fake.emit(keyEvent({ defaultPrevented: true }).event);
    fake.emit(keyEvent({ isComposing: true }).event);
    fake.emit(
      keyEvent({ target: { tagName: "INPUT" } as unknown as EventTarget }).event,
    );
    expect(onEsc).not.toHaveBeenCalled();

    const escape = keyEvent();
    fake.emit(escape.event);
    expect(onEsc).toHaveBeenCalledTimes(1);
    expect(escape.prevented()).toBe(1);
    expect(escape.stopped()).toBe(1);

    dispose();
    expect(fake.removes()).toBe(1);
    expect(fake.live()).toBe(0);
    fake.emit(keyEvent().event);
    expect(onEsc).toHaveBeenCalledTimes(1);

    const rebind = stack.bind(fake.target);
    expect(fake.adds()).toBe(2);
    rebind();
    expect(fake.removes()).toBe(2);
  });

  it("does not prevent the default Escape for a self-owned layer", () => {
    const stack = createOverlayStack({ hasOpenMenu: () => false });
    stack.push({ kind: "spotlight" });
    const fake = fakeBindingTarget();
    const dispose = stack.bind(fake.target);

    const escape = keyEvent();
    fake.emit(escape.event);
    expect(escape.prevented()).toBe(0);
    expect(escape.stopped()).toBe(0);
    expect(stack.size()).toBe(1);

    dispose();
  });
});

describe("overlay stack capture phase", () => {
  /** Esc must be dispatched on a child: on `document` itself every listener is
   *  at-target and `stopPropagation` would not stop its siblings. */
  function childElement(): HTMLDivElement {
    const child = document.createElement("div");
    document.body.appendChild(child);
    return child;
  }

  function pressEscape(target: Element): KeyboardEvent {
    const event = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    target.dispatchEvent(event);
    return event;
  }

  it("consumes Escape before a document bubble listener sees it", () => {
    const stack = createOverlayStack({ hasOpenMenu: () => false });
    const onEsc = vi.fn();
    stack.push({ kind: "window", onEsc });
    const child = childElement();
    const bubble = vi.fn();
    document.addEventListener("keydown", bubble);
    const dispose = stack.bind();
    try {
      const event = pressEscape(child);
      expect(onEsc).toHaveBeenCalledTimes(1);
      expect(event.defaultPrevented).toBe(true);
      expect(bubble).not.toHaveBeenCalled();
    } finally {
      dispose();
      document.removeEventListener("keydown", bubble);
      child.remove();
    }
  });

  it("leaves the default Escape alone for a self-owned layer", () => {
    const stack = createOverlayStack({ hasOpenMenu: () => false });
    stack.push({ kind: "spotlight" });
    const child = childElement();
    const bubble = vi.fn();
    document.addEventListener("keydown", bubble);
    const dispose = stack.bind();
    try {
      const event = pressEscape(child);
      expect(event.defaultPrevented).toBe(false);
      expect(bubble).toHaveBeenCalledTimes(1);
      expect(stack.size()).toBe(1);
    } finally {
      dispose();
      document.removeEventListener("keydown", bubble);
      child.remove();
    }
  });
});
