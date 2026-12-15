// Guided launch seam (ui-collections-guided.md 5.5, 9.1; ui-integration-remediation
// R3.1/RM-1).
//
// The host surfaces (universe, character) ask to open the guided window; the
// document's app-level window layer owns how. Its published port
// (`windows/document-windows.ts`) is the one seam: the manager adds the
// transient key and the registry renders the body through a tab def whose module
// is loaded lazily, so no page mounts a layer and no eagerly loaded module pulls
// `src/guided/window` into the main bundle.
//
// The key grammar is `guided:<kind>:<hostEntityKey>`; `hostSurfaceId` is not in
// it, so the request is retained in a module map keyed by the same id and the
// body adapter resolves it with `guidedRequestFor`. A second open of the same
// key focuses the existing window (the manager owns that decision) and never
// duplicates the tab def.
//
// No published port means no window can open: `openGuided` answers `false` and
// the surface disables its entry point instead of rendering a button that does
// nothing. `useGuidedLauncherAvailable` re-reads the port so an entry point
// rendered before the layer's effect enables itself on bind.

import { Suspense, createElement, lazy, useSyncExternalStore } from "react";
import type { TabDef } from "../shell/tabs/registry";
import { sizeFor } from "../surfaces/sizes";
import type { SurfaceProps } from "../surfaces/types";
import { documentWindows, subscribeDocumentWindows } from "../windows/document-windows";
import type { DocumentWindows } from "../windows/document-windows";
import type { GuidedKind } from "./types";

/** One launch: which host draft the window targets and which kind to run. */
export interface GuidedOpenRequest {
  /** e.g. `library:universes`. */
  hostSurfaceId: string;
  /** The host entity key: a card name, a character id, or `new`. */
  hostEntityKey: string;
  kind: GuidedKind;
}

/** The transient window id: one instance per kind and host entity key. */
export function guidedTabId(request: GuidedOpenRequest): string {
  return `guided:${request.kind}:${request.hostEntityKey}`;
}

const GuidedBody = lazy(async () => {
  const module = await import("../surfaces/bodies/guided");
  return { default: module.default };
});

interface TabRegistration {
  /** The document that hosted the def; a rebound port needs a fresh register. */
  port: DocumentWindows;
  dispose: () => void;
}

const requests = new Map<string, GuidedOpenRequest>();
const definitions = new Map<string, TabRegistration>();
const listeners = new Set<() => void>();

/** One tab def per open key; the body resolves the request by `windowKey`. */
function tabDefFor(key: string, kind: GuidedKind): TabDef {
  return {
    id: key,
    kind: "guided",
    title: `Guided: ${kind}`,
    render: () =>
      createElement(
        Suspense,
        { fallback: null },
        createElement(GuidedBody, { windowKey: key, kind: "guided" } satisfies SurfaceProps),
      ),
    defaultHost: "window",
    defaultSize: sizeFor("guided").defaultSize,
  };
}

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function disposeDef(key: string): void {
  definitions.get(key)?.dispose();
  definitions.delete(key);
}

/**
 * A key that left the port manager's open set no longer has a body or a request;
 * the manager notifies on every open/close, so this is the one cleanup path for
 * the window `X`, Esc, Finish, and Cancel alike. Only defs registered by the
 * current port are pruned, so a temporarily bound dev layer cannot drop the app
 * document's open windows.
 */
function prune(): void {
  const port = documentWindows();
  if (port === undefined) return;
  const open = port.manager.snapshot().open;
  let changed = false;
  for (const [key, entry] of [...definitions]) {
    if (entry.port !== port) continue;
    if (open.includes(key)) continue;
    disposeDef(key);
    requests.delete(key);
    changed = true;
  }
  if (changed) notify();
}

// The prune subscription follows the published manager. A cleared slot stops it
// and leaves existing defs in the registry that already hosts them; no new launch
// resolves until a layer publishes again (last-bind-wins, `document-windows.ts`).
let prunePort: DocumentWindows | null = null;
let stopPrune: (() => void) | null = null;

function syncPort(): void {
  const port = documentWindows() ?? null;
  if (port === prunePort) return;
  stopPrune?.();
  stopPrune = null;
  const previous = prunePort;
  prunePort = port;
  if (port === null) {
    // The cleared document's defs are gone with its registry; requests are
    // session data and reset so a stale key never resolves after a rebind.
    if (previous !== null) {
      for (const [key, entry] of [...definitions]) {
        if (entry.port === previous) disposeDef(key);
      }
    }
    requests.clear();
    notify();
    return;
  }
  stopPrune = port.manager.subscribe(prune);
  prune();
}

subscribeDocumentWindows(syncPort);
syncPort();

/** True while a document layer has published its port (imperative form). */
export function guidedLauncherAvailable(): boolean {
  return documentWindows() !== undefined;
}

/** The same answer, re-rendered when the port binds or clears. */
export function useGuidedLauncherAvailable(): boolean {
  return useSyncExternalStore(subscribeDocumentWindows, guidedLauncherAvailable);
}

/** The host draft one open key targets; absent for a document with no launcher. */
export function guidedRequestFor(key: string): GuidedOpenRequest | undefined {
  return requests.get(key);
}

/** Change listener for the request map; `guidedStore`-style, no framework. */
export function subscribeGuidedRequests(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Closes one guided window through the document manager; the session stays. */
export function closeGuided(key: string): void {
  const port = documentWindows();
  if (port === undefined) return;
  void port.manager.close(key, { force: true });
}

/**
 * Opens the guided window for one host draft. Returns `false` with no published
 * port or when the key's surface kind is unregistered; a second call for the same
 * key focuses the existing window.
 */
export function openGuided(request: GuidedOpenRequest): boolean {
  const port = documentWindows();
  if (port === undefined) return false;
  const key = guidedTabId(request);
  requests.set(key, request);
  const existing = definitions.get(key);
  if (existing === undefined) {
    definitions.set(key, { port, dispose: port.tabs.register(tabDefFor(key, request.kind)) });
  } else if (existing.port !== port) {
    // A different document (dev layer, popout) owns the slot now: the def must
    // live in the registry that renders this window.
    existing.dispose();
    definitions.set(key, { port, dispose: port.tabs.register(tabDefFor(key, request.kind)) });
  }
  const result = port.manager.open(key);
  if (result === "unknown") {
    // The def would never render; drop both records instead of leaking them.
    disposeDef(key);
    requests.delete(key);
    notify();
    return false;
  }
  notify();
  return true;
}
