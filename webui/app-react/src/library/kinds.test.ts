// Library kind vocabulary (ui-collections-guided.md 5.5): the four routable
// kinds, their titles, their surface ids, and the grammar the router gates with.
// A kind outside this list is not routable (`library/$kind` redirects), so the
// page host never sees one.

import { describe, expect, it } from "vitest";
import {
  LIBRARY_KINDS,
  isLibraryKind,
  librarySurfaceId,
  libraryTitle,
} from "./kinds";
import { surfaceIdFor } from "../editor/editor-surface";

describe("library kinds", () => {
  it("names the four kinds in nav order", () => {
    expect([...LIBRARY_KINDS]).toEqual([
      "universes",
      "characters",
      "promptbook",
      "lorebook",
    ]);
    for (const kind of LIBRARY_KINDS) expect(isLibraryKind(kind)).toBe(true);
  });

  it("rejects every other value", () => {
    for (const value of ["lore", "universe", "characters ", "", "Connections"]) {
      expect(isLibraryKind(value), value).toBe(false);
    }
  });

  it("titles every kind", () => {
    expect(libraryTitle("universes")).toBe("Universes");
    expect(libraryTitle("characters")).toBe("Characters");
    expect(libraryTitle("promptbook")).toBe("Promptbook");
    expect(libraryTitle("lorebook")).toBe("Lorebook");
  });

  it("builds the library surface id through the editor owner", () => {
    for (const kind of LIBRARY_KINDS) {
      expect(librarySurfaceId(kind)).toBe(`library:${kind}`);
      expect(librarySurfaceId(kind)).toBe(surfaceIdFor("library", kind));
    }
  });
});
