// Editor surface identity and host rules (ui-editor-shell.md 4.4, E-04/E-05/E-06).
// Pure declaration: no writers, no I/O, no router, no React state. A surface is
// defined once and hosted by the page route or the P2 window layer; the host
// changes, the surface id and the draft key do not.
//
// Host rules:
// - page:   the EditorShell header owns title/badge/transfer; Open in window + Close.
// - window: the P2 window title bar REPLACES the shell header; Expand to page +
//           Pop out + Close and no Dock. `EditorShell` renders body/footer only.
// - popout: the compact EditorShell header; Close (guarded) only.
// - rail:   rejected for editors; a 260px rail is not an editor.
// - dialog: prompts and creates only; not a transfer host.
// Single instance: open(id) activates the current host, never a second instance.
// Transfer runs the leave guard before any host record is written; a dirty
// surface cannot pop out (E-06). `EditorSurfaceHost` (the router/page host) is
// P1's component, not this module's, so none is exported here.

import type { ReactNode } from "react";
import { isEditorBound } from "./bounds";
import type { EditorBound, EditorHost, EditorScope } from "./types";

export type EditorSurfaceId = `settings:${string}` | `library:${string}`;

/** Transfer hosts. `rail` and `dialog` are structurally absent (E-05/E-07).
 * Named apart from P1's `EditorSurfaceHost` component, which owns the router
 * and page mount. */
export type EditorTransferHost = "page" | "window" | "popout";

export interface EditorSurfaceDef {
  id: EditorSurfaceId;
  title: string;
  icon: ReactNode;
  scope: EditorScope;
  allowedHosts: EditorTransferHost[];
  bounds: EditorBound;
  saveModel: "draft" | "command" | "readonly";
  commands?: boolean;
  render(): ReactNode;
}

const SURFACE_HOSTS: readonly EditorTransferHost[] = ["page", "window", "popout"];

function isSurfaceHost(value: unknown): value is EditorTransferHost {
  return typeof value === "string" && (SURFACE_HOSTS as readonly string[]).includes(value);
}

/**
 * Validates the declaration at registration time. A wrong host, bound, or title
 * fails loudly instead of rendering a shell the host table cannot place.
 */
export function defineSurface(def: EditorSurfaceDef): EditorSurfaceDef {
  if (typeof def.title !== "string" || def.title.trim() === "") {
    throw new Error(`editor surface "${def.id}": title is required`);
  }
  if (def.bounds === undefined) {
    throw new Error(`editor surface "${def.id}": bounds is required`);
  }
  if (!isEditorBound(def.bounds)) {
    throw new Error(
      `editor surface "${def.id}": unknown bounds "${String(def.bounds)}"; use form, page, or fill`,
    );
  }
  if (!Array.isArray(def.allowedHosts)) {
    throw new Error(`editor surface "${def.id}": allowedHosts must be a list`);
  }
  if (def.allowedHosts.length === 0) {
    throw new Error(`editor surface "${def.id}": at least one host is required`);
  }
  for (const host of def.allowedHosts) {
    if (!isSurfaceHost(host)) {
      throw new Error(
        `editor surface "${def.id}": host "${String(host)}" is not allowed; editors use page, window, or popout (never rail)`,
      );
    }
  }
  return def;
}

/** A dialog is never a transfer host, so it never passes `canHost`. */
export function canHost(def: EditorSurfaceDef, host: EditorHost): boolean {
  if (host === "dialog") return false;
  return def.allowedHosts.includes(host);
}

/** E-06: a dirty draft cannot pop out (no cross-document draft sync). */
export function popoutAllowed(def: EditorSurfaceDef, dirty: boolean): boolean {
  return !dirty && canHost(def, "popout");
}

export function surfaceIdFor(kind: "settings" | "library", id: string): EditorSurfaceId {
  return `${kind}:${id}` as EditorSurfaceId;
}
