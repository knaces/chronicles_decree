// The collection surface registry (ui-collections-guided.md 5.1/6.1), mirroring
// `settings/page-registry.ts`. Adding a collection is one new file at
// `src/settings/collections/<tab>/surface.tsx` plus its existing tab-map row --
// never an edit to a shared module, so the four collections land in parallel.
//
// The glob excludes `*.test.tsx`: a test module is not a declaration. An empty
// registry is valid (the four collection pages redirect to the first settings
// page until their surface lands); structural failures (no `surface` export,
// duplicate id, id outside `COLLECTION_TAB_IDS`) throw at module load instead of
// rendering a broken page.

import {
  COLLECTION_TAB_IDS,
  isCollectionTab,
} from "./collection-tabs";
import type { CollectionTabId } from "./collection-tabs";
import type { CollectionSurfaceDef, CollectionSurfaceModule } from "./surface";

const modules = import.meta.glob<CollectionSurfaceModule>(
  ["./*/surface.tsx", "!./*/surface.test.tsx"],
  { eager: true },
);

/**
 * Validates discovered modules into a collection-tab-ordered map. Exported so
 * the registry invariants are testable without touching the file system.
 */
export function buildCollectionSurfaces(
  discovered: Readonly<Record<string, CollectionSurfaceModule>>,
): ReadonlyMap<CollectionTabId, CollectionSurfaceDef> {
  const found = new Map<CollectionTabId, CollectionSurfaceDef>();
  for (const [path, module] of Object.entries(discovered)) {
    const surface = module?.surface;
    if (!surface || typeof surface !== "object") {
      throw new Error(`collection surface registry: ${path} does not export \`surface\``);
    }
    const id: unknown = surface.id;
    if (typeof id !== "string" || !isCollectionTab(id)) {
      throw new Error(
        `collection surface registry: ${path} declares id "${String(id)}" that is not a collection tab`,
      );
    }
    if (found.has(id)) {
      throw new Error(`collection surface registry: duplicate surface id "${id}"`);
    }
    found.set(id, surface);
  }

  const ordered = new Map<CollectionTabId, CollectionSurfaceDef>();
  for (const id of COLLECTION_TAB_IDS) {
    const surface = found.get(id);
    if (surface) ordered.set(id, surface);
  }
  return ordered;
}

export const COLLECTION_SURFACES: ReadonlyMap<CollectionTabId, CollectionSurfaceDef> =
  buildCollectionSurfaces(modules);

/** The surface for one collection tab, or `undefined` until its module lands. */
export function collectionSurfaceFor(id: CollectionTabId): CollectionSurfaceDef | undefined {
  return COLLECTION_SURFACES.get(id);
}

/** Registered collection ids in tab-map order (nav and redirect both read it). */
export function registeredCollectionTabs(): CollectionTabId[] {
  return [...COLLECTION_SURFACES.keys()];
}
