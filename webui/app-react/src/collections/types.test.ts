// The closed key vocabulary (ui-collections-guided.md 5.1). Type-level
// completeness is the contract; the runtime assertion keeps the documented
// shapes visible in the suite.

import { describe, expect, it } from "vitest";
import type { CollectionId, EntryKey } from "./types";

describe("collection key vocabulary", () => {
  it("names every P4B collection", () => {
    const collections: CollectionId[] = [
      "settings:connections",
      "settings:quick-replies",
      "settings:regex",
      "settings:users",
      "library:universes",
      "library:characters",
      "library:promptbook",
      "library:lorebook",
    ];
    expect(collections).toHaveLength(8);
  });

  it("accepts every documented entry key, including create rows", () => {
    const keys: EntryKey[] = [
      "secret:key",
      "api:1",
      "connection:1",
      "qr:alpha",
      "rx:from_provider:r1",
      "user:1",
      "book:user:lore",
      "entry:lore:bell",
      "universe:7L7_Harbor",
      "character:1",
      "promptbook:style",
      "secret:new",
      "api:new",
      "connection:new",
      "qr:new",
      "rx:to_provider:new",
      "book:new",
      "entry:lore:new",
      "universe:new",
      "character:new",
      "promptbook:new",
    ];
    expect(keys.every((key) => key.includes(":"))).toBe(true);
  });
});
