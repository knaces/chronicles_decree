// The library surface registry (ui-collections-guided.md 6.7), mirroring
// `settings/collections/registry.ts`. Adding a library is one new file at
// `src/library/collections/<kind>/surface.tsx` plus nothing else; an empty
// registry is valid (a library page redirects to the landing route until its
// surface lands). Structural failures (no `surface` export, duplicate id, id
// outside `LIBRARY_KINDS`) throw at module load.

import { LIBRARY_KINDS, isLibraryKind } from "./kinds";
import type { LibraryKind } from "./kinds";
import type { LibrarySurfaceDef, LibrarySurfaceModule } from "./surface";

const modules = import.meta.glob<LibrarySurfaceModule>(
  ["./collections/*/surface.tsx", "!./collections/*/surface.test.tsx"],
  { eager: true },
);

/**
 * Validates discovered modules into a kind-ordered map. Exported so the registry
 * invariants are testable without touching the file system.
 */
export function buildLibrarySurfaces(
  discovered: Readonly<Record<string, LibrarySurfaceModule>>,
): ReadonlyMap<LibraryKind, LibrarySurfaceDef> {
  const found = new Map<LibraryKind, LibrarySurfaceDef>();
  for (const [path, module] of Object.entries(discovered)) {
    const surface = module?.surface;
    if (!surface || typeof surface !== "object") {
      throw new Error(`library surface registry: ${path} does not export \`surface\``);
    }
    const id: unknown = surface.id;
    if (typeof id !== "string" || !isLibraryKind(id)) {
      throw new Error(
        `library surface registry: ${path} declares id "${String(id)}" that is not a library kind`,
      );
    }
    if (found.has(id)) {
      throw new Error(`library surface registry: duplicate surface id "${id}"`);
    }
    found.set(id, surface);
  }

  const ordered = new Map<LibraryKind, LibrarySurfaceDef>();
  for (const kind of LIBRARY_KINDS) {
    const surface = found.get(kind);
    if (surface) ordered.set(kind, surface);
  }
  return ordered;
}

export const LIBRARY_SURFACES: ReadonlyMap<LibraryKind, LibrarySurfaceDef> =
  buildLibrarySurfaces(modules);

/** The surface for one kind, or `undefined` until its module lands. */
export function librarySurfaceFor(kind: LibraryKind): LibrarySurfaceDef | undefined {
  return LIBRARY_SURFACES.get(kind);
}

/** Registered kinds in nav order (the page host reads it for resolution). */
export function registeredLibraryKinds(): LibraryKind[] {
  return [...LIBRARY_SURFACES.keys()];
}
