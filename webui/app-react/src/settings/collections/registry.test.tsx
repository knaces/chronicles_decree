// Collection registry invariants (ui-collections-guided.md 5.1/6.1): tab-map
// order regardless of discovery order, and a loud failure for a broken module.
// The completeness gate derives its expectations from `COLLECTION_TAB_IDS`, never
// from a second list, so a landed surface is always one of the four.

import { describe, expect, it } from "vitest";
import type { ReactElement } from "react";
import {
  COLLECTION_TAB_IDS,
  isCollectionTab,
} from "./collection-tabs";
import {
  buildCollectionSurfaces,
  COLLECTION_SURFACES,
  collectionSurfaceFor,
  registeredCollectionTabs,
} from "./registry";
import type { CollectionSurfaceDef, CollectionSurfaceModule } from "./surface";
import type { CollectionTabId } from "./collection-tabs";

function fakeSurface(id: CollectionTabId): CollectionSurfaceDef {
  return {
    id,
    title: id,
    render: (): ReactElement => <div />,
  };
}

function moduleFor(id: CollectionTabId): CollectionSurfaceModule {
  return { surface: fakeSurface(id) };
}

describe("collection surface registry", () => {
  it("keeps the collection tab order regardless of discovery order", () => {
    const surfaces = buildCollectionSurfaces({
      "./regex/surface.tsx": moduleFor("regex"),
      "./connections/surface.tsx": moduleFor("connections"),
      "./users/surface.tsx": moduleFor("users"),
    });
    expect([...surfaces.keys()]).toEqual(["connections", "regex", "users"]);
  });

  it("rejects a module without a surface export", () => {
    expect(() =>
      buildCollectionSurfaces({ "./x/surface.tsx": {} as CollectionSurfaceModule }),
    ).toThrow(/does not export `surface`/);
  });

  it("rejects a duplicate surface id", () => {
    expect(() =>
      buildCollectionSurfaces({
        "./a/surface.tsx": moduleFor("connections"),
        "./b/surface.tsx": moduleFor("connections"),
      }),
    ).toThrow(/duplicate/);
  });

  it("rejects an id outside the collection tabs", () => {
    expect(() =>
      buildCollectionSurfaces({
        "./a/surface.tsx": {
          surface: { id: "chat-config", title: "Chat Config", render: () => null },
        } as unknown as CollectionSurfaceModule,
      }),
    ).toThrow(/not a collection tab/);
  });

  it("exposes only collection ids and answers from the one map", () => {
    for (const id of COLLECTION_SURFACES.keys()) {
      expect(isCollectionTab(id)).toBe(true);
    }
    expect(registeredCollectionTabs()).toEqual([...COLLECTION_SURFACES.keys()]);
    for (const id of COLLECTION_TAB_IDS) {
      const surface = collectionSurfaceFor(id);
      expect(surface === undefined).toBe(!COLLECTION_SURFACES.has(id));
      if (surface) expect(surface.id).toBe(id);
    }
  });

  it("starts empty until a surface module lands", () => {
    // P4B lands the four surfaces in parallel; an empty registry is valid and
    // the host redirects instead of rendering a missing page.
    expect(COLLECTION_SURFACES.size).toBeLessThanOrEqual(COLLECTION_TAB_IDS.length);
    for (const [id, surface] of COLLECTION_SURFACES) {
      expect(surface.id, id).toBe(id);
      expect(surface.title.length, id).toBeGreaterThan(0);
      expect(typeof surface.render, id).toBe("function");
    }
  });
});
