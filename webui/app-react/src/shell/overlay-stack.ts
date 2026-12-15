// The single Escape owner (ui-foundation.md F-20, U-3, 6.7).
//
// Menus and popovers are Mantine surfaces, not stack layers: Mantine closes
// them first, so they are never pushed here. `handleEscape` still consults the
// DOM before touching the stack -- a menu opened inside a window answers
// "blocked", which is why Escape closes the menu and leaves the window open
// instead of closing the window behind it.
//
// Layers rank by kind, not by mount order: a dialog or lightbox outranks a
// window and the spotlight outranks both, so a window remounting under an open
// dialog can never steal Escape. Ties within a rank go to the latest push.
// Dialogs and spotlight push their own entry with an `onEsc` that closes the
// Mantine surface; an entry without `onEsc` answers "self" and stays on top.
// Only the top entry can close, so one Escape always consumes exactly one
// layer. Mantine's modal answers Escape at window capture before this listener
// runs, so a surface has one of two contracts: either it disables Mantine's
// Escape (`closeOnEscape={false}`, as `shortcut-help` does, leaving this stack
// the sole owner) or it keeps its entry until the event finishes (dialogs do
// via a deferred remove) -- otherwise the same key would close the layer below
// as well.

import { isEditableTarget } from "./key-scope";

export type OverlayKind = "window" | "dialog" | "spotlight" | "lightbox";

const KIND_RANK: Record<OverlayKind, number> = {
  window: 0,
  dialog: 1,
  lightbox: 1,
  spotlight: 2,
};

export interface OverlayEntry {
  id: string;
  kind: OverlayKind;
  onEsc?: () => void;
}

export type EscapeOutcome = "closed" | "self" | "blocked" | "empty";

/** Minimal listener host so a test (or a popout document) can be injected. */
export interface EscapeBindingTarget {
  addEventListener: Function;
  removeEventListener: Function;
}

let sequence = 0;

function defaultHasOpenMenu(): boolean {
  if (typeof document === "undefined") return false;
  return document.querySelector('[role="menu"], [data-ui-esc-blocker]') !== null;
}

export function createOverlayStack(options: { hasOpenMenu?: () => boolean } = {}) {
  const entries: OverlayEntry[] = [];
  const hasOpenMenu = options.hasOpenMenu ?? defaultHasOpenMenu;
  let binding: (() => void) | null = null;

  const stack = {
    /** One mounted layer per call; the id is what `remove` takes. */
    push(entry: { kind: OverlayKind; onEsc?: () => void }): string {
      sequence += 1;
      const id = `overlay-${sequence}`;
      entries.push({ ...entry, id });
      return id;
    },
    /** Unknown or already removed ids are ignored (idempotent-safe). */
    remove(id: string): void {
      const index = entries.findIndex((entry) => entry.id === id);
      if (index >= 0) entries.splice(index, 1);
    },
    top(): OverlayEntry | null {
      // Highest rank wins; `>=` keeps the latest push on a tie.
      let best: OverlayEntry | null = null;
      for (const entry of entries) {
        if (!best || KIND_RANK[entry.kind] >= KIND_RANK[best.kind]) best = entry;
      }
      return best;
    },
    size(): number {
      return entries.length;
    },
    isTop(id: string): boolean {
      return stack.top()?.id === id;
    },
    clear(): void {
      entries.length = 0;
    },
    /**
     * One layer per Escape. An open menu (or an explicit blocker) consumes the
     * key first; an empty stack is a no-op; a layer with no `onEsc` leaves
     * itself open because Mantine owns its Escape handling.
     */
    handleEscape(): EscapeOutcome {
      if (hasOpenMenu()) return "blocked";
      const entry = stack.top();
      if (!entry) return "empty";
      if (entry.onEsc) {
        entry.onEsc();
        return "closed";
      }
      return "self";
    },
    /**
     * Mounts the one document `keydown` listener in the capture phase. A second
     * call while a bind is live returns the existing disposer, so a stray mount
     * cannot attach a duplicate listener (and a popout can share the owner).
     */
    bind(target?: EscapeBindingTarget): () => void {
      if (binding) return binding;
      const owner: EscapeBindingTarget | undefined =
        target ??
        (typeof document === "undefined"
          ? undefined
          : (document as unknown as EscapeBindingTarget));
      if (!owner) return () => {};

      const listener = (event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        if (event.defaultPrevented || event.isComposing) return;
        if (isEditableTarget(event.target)) return;
        if (stack.handleEscape() !== "closed") return;
        // Only a layer that actually closed consumes the key; a "self" layer
        // leaves the default alone for the surface that owns its Escape.
        event.preventDefault();
        event.stopPropagation?.();
      };

      owner.addEventListener("keydown", listener, true);
      const dispose = () => {
        owner.removeEventListener("keydown", listener, true);
        if (binding === dispose) binding = null;
      };
      binding = dispose;
      return dispose;
    },
  };

  return stack;
}

export type OverlayStack = ReturnType<typeof createOverlayStack>;

/** The shell's singleton; windows push on mount and remove on unmount. */
export const overlayStack = createOverlayStack();
