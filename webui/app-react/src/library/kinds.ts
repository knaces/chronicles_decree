// The library kinds' presentation metadata (ui-collections-guided.md 5.5, 6.7).
// The route grammar owns the kind list (ui-integration-remediation RM-4,
// `host/url.ts`); this module keeps the title and the surface id and re-exports
// the list, the type, and the validator under the names the library surfaces
// already use, so the vocabulary still has one owner.

import { surfaceIdFor } from "../editor/editor-surface";
import type { EditorSurfaceId } from "../editor/editor-surface";
import { LIBRARY_ROUTE_KINDS, isLibraryRouteKind } from "../host/url";
import type { LibraryRouteKind } from "../host/url";

/** The library kinds, in nav order (grammar order, re-exported). */
export const LIBRARY_KINDS = LIBRARY_ROUTE_KINDS;

export type LibraryKind = LibraryRouteKind;

/** True only for a routable library kind. */
export const isLibraryKind = isLibraryRouteKind;

const TITLES: Record<LibraryKind, string> = {
  universes: "Universes",
  characters: "Characters",
  promptbook: "Promptbook",
  lorebook: "Lorebook",
};

/** The page/shell title of one kind. */
export function libraryTitle(kind: LibraryKind): string {
  return TITLES[kind];
}

/** `library:<kind>`, the surface id the editor hosts and the draft store share. */
export function librarySurfaceId(kind: LibraryKind): EditorSurfaceId {
  return surfaceIdFor("library", kind);
}
