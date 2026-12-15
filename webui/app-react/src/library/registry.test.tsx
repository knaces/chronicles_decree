// Library registry invariants (ui-collections-guided.md 6.7): kind order
// regardless of discovery order, and a loud failure for a broken module. The
// expectations derive from `LIBRARY_KINDS`, never from a second list.

import { describe, expect, it } from "vitest";
import type { ReactElement } from "react";
import { LIBRARY_KINDS, isLibraryKind } from "./kinds";
import type { LibraryKind } from "./kinds";
import {
  buildLibrarySurfaces,
  LIBRARY_SURFACES,
  librarySurfaceFor,
  registeredLibraryKinds,
} from "./registry";
import type { LibrarySurfaceDef, LibrarySurfaceModule } from "./surface";

function fakeSurface(id: LibraryKind): LibrarySurfaceDef {
  return {
    id,
    title: id,
    render: (): ReactElement => <div />,
  };
}

function moduleFor(id: LibraryKind): LibrarySurfaceModule {
  return { surface: fakeSurface(id) };
}

describe("library surface registry", () => {
  it("keeps the kind order regardless of discovery order", () => {
    const surfaces = buildLibrarySurfaces({
      "./collections/promptbook/surface.tsx": moduleFor("promptbook"),
      "./collections/universes/surface.tsx": moduleFor("universes"),
      "./collections/lorebook/surface.tsx": moduleFor("lorebook"),
    });
    expect([...surfaces.keys()]).toEqual(["universes", "promptbook", "lorebook"]);
  });

  it("rejects a module without a surface export", () => {
    expect(() =>
      buildLibrarySurfaces({ "./collections/x/surface.tsx": {} as LibrarySurfaceModule }),
    ).toThrow(/does not export `surface`/);
  });

  it("rejects a duplicate surface id", () => {
    expect(() =>
      buildLibrarySurfaces({
        "./collections/a/surface.tsx": moduleFor("lorebook"),
        "./collections/b/surface.tsx": moduleFor("lorebook"),
      }),
    ).toThrow(/duplicate/);
  });

  it("rejects an id outside the library kinds", () => {
    expect(() =>
      buildLibrarySurfaces({
        "./collections/a/surface.tsx": {
          surface: { id: "connections", title: "Connections", render: () => null },
        } as unknown as LibrarySurfaceModule,
      }),
    ).toThrow(/not a library kind/);
  });

  it("exposes only library kinds and answers from the one map", () => {
    for (const kind of LIBRARY_SURFACES.keys()) {
      expect(isLibraryKind(kind)).toBe(true);
    }
    expect(registeredLibraryKinds()).toEqual([...LIBRARY_SURFACES.keys()]);
    for (const kind of LIBRARY_KINDS) {
      const surface = librarySurfaceFor(kind);
      expect(surface === undefined).toBe(!LIBRARY_SURFACES.has(kind));
      if (surface) expect(surface.id).toBe(kind);
    }
  });

  it("starts empty until a surface module lands", () => {
    expect(LIBRARY_SURFACES.size).toBeLessThanOrEqual(LIBRARY_KINDS.length);
    for (const [kind, surface] of LIBRARY_SURFACES) {
      expect(surface.id, kind).toBe(kind);
      expect(surface.title.length, kind).toBeGreaterThan(0);
      expect(typeof surface.render, kind).toBe("function");
    }
  });
});
