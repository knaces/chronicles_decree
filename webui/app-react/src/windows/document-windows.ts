// The document's window port (ui-integration-remediation RM-1, R3.1). The
// window layer is the one document-global window service, and a non-window
// module (guided now; P5 rail/context surfaces later) must reach that exact
// manager and tab registry without a React context and without the router
// importing a feature. This module is the kind-agnostic slot they read.
//
// Last-bind-wins within one document: the slot holds one pair, not a stack. The
// dev kitchen sink mounts a second layer inside the app document, so while it
// lives it temporarily owns the slot; its unmount simply clears the slot and
// restores nothing. Consumers must therefore treat an absent slot as
// "unavailable", and a stale unmount must never clear a newer bind.
//
// No React and no feature vocabulary: the port is the window layer's own
// dependency, and this module carries no guided import edge.

import type { TabRegistry } from "../shell/tabs/registry";
import type { WindowManager } from "./window-manager";

export interface DocumentWindows {
  manager: WindowManager;
  tabs: TabRegistry;
  /**
   * Keys this document renders outside the manager's open set (a popout route
   * seeded directly from `/window/<kind>`); `surfaces/open.ts` keeps their tab
   * defs adopted so a direct popout URL paints its body.
   */
  pinnedKeys?: readonly string[];
}

let slot: DocumentWindows | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) listener();
}

/**
 * Publishes the current document's port. Returns a guarded disposer: it clears
 * the slot only while the slot still holds this exact object, so an old layer
 * unmounting after a newer bind cannot take the newer pair away.
 */
export function bindDocumentWindows(next: DocumentWindows): () => void {
  slot = next;
  notify();
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (slot !== next) return;
    slot = null;
    notify();
  };
}

/** The live document port; `undefined` means no layer has published one. */
export function documentWindows(): DocumentWindows | undefined {
  return slot ?? undefined;
}

/** Fires on every bind and every clear; dependency-free like `guidedStore`. */
export function subscribeDocumentWindows(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
