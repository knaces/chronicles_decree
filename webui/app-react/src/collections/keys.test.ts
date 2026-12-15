// Typed collection keys (ui-collections-guided.md 5.1): format, create memory,
// prune, and the filter-hidden notice. The row id is the last segment, so a
// composite key keeps its prefix when it re-points.

import { describe, expect, it } from "vitest";
import {
  isNewKey,
  keyKind,
  previousSelectionForNew,
  pruneSelection,
  selectionHiddenByFilter,
  selectionKey,
} from "./keys";

describe("selectionKey", () => {
  it("builds every simple and composite key shape", () => {
    expect(selectionKey("secret", "api-key")).toBe("secret:api-key");
    expect(selectionKey("api", 4)).toBe("api:4");
    expect(selectionKey("connection", 7)).toBe("connection:7");
    expect(selectionKey("qr", "alpha")).toBe("qr:alpha");
    expect(selectionKey("rx", "from_provider", "r1")).toBe("rx:from_provider:r1");
    expect(selectionKey("user", 2)).toBe("user:2");
    expect(selectionKey("book", "user", "lore")).toBe("book:user:lore");
    expect(selectionKey("entry", "lore", "bell")).toBe("entry:lore:bell");
    expect(selectionKey("universe", "7L7_Harbor")).toBe("universe:7L7_Harbor");
    expect(selectionKey("character", 3)).toBe("character:3");
    expect(selectionKey("promptbook", "style")).toBe("promptbook:style");
  });

  it("builds the create rows; users has no new key", () => {
    expect(selectionKey("secret", "new")).toBe("secret:new");
    expect(selectionKey("rx", "to_provider", "new")).toBe("rx:to_provider:new");
    expect(selectionKey("entry", "lore", "new")).toBe("entry:lore:new");
    expect(isNewKey("book:new")).toBe(true);
    expect(isNewKey("connection:new")).toBe(true);
    expect(isNewKey("user:new")).toBe(false);
  });
});

describe("keyKind and isNewKey", () => {
  it("reads the first segment and rejects an unknown kind", () => {
    expect(keyKind("connection:4")).toBe("connection");
    expect(keyKind("rx:to_provider:r1")).toBe("rx");
    expect(keyKind("nope:1")).toBeNull();
    expect(keyKind("connection")).toBeNull();
  });

  it("detects every new suffix", () => {
    const creates = [
      "secret:new",
      "api:new",
      "connection:new",
      "qr:new",
      "rx:from_provider:new",
      "book:new",
      "entry:lore:new",
      "universe:new",
      "character:new",
      "promptbook:new",
    ];
    expect(creates.every(isNewKey)).toBe(true);
    expect(isNewKey("secret:key")).toBe(false);
  });
});

describe("selection memory and pruning", () => {
  it("remembers the real row a create row replaced", () => {
    expect(previousSelectionForNew("connection:1", "connection:new")).toBe("connection:1");
    expect(previousSelectionForNew("connection:1", "connection:2")).toBeNull();
    expect(previousSelectionForNew(null, "universe:new")).toBeNull();
    expect(previousSelectionForNew("universe:new", "universe:new")).toBeNull();
  });

  it("keeps a live row and re-points an absent id to the first survivor", () => {
    const rows = [{ id: "1" }, { id: "2" }];
    expect(pruneSelection("connection:2", rows, "connection")).toBe("connection:2");
    expect(pruneSelection("connection:9", rows, "connection")).toBe("connection:1");
    expect(pruneSelection("connection:9", [], "connection")).toBeNull();
  });

  it("keeps a composite prefix when it re-points", () => {
    expect(pruneSelection("rx:from_provider:gone", [{ id: "r1" }], "rx")).toBe(
      "rx:from_provider:r1",
    );
    expect(pruneSelection("entry:lore:gone", [{ id: "bell" }], "entry")).toBe(
      "entry:lore:bell",
    );
  });

  it("never prunes a create row and never adopts another kind", () => {
    expect(pruneSelection("universe:new", [], "universe")).toBe("universe:new");
    expect(pruneSelection("connection:1", [{ id: "1" }], "api")).toBeNull();
  });

  it("reports a selected row hidden by filters, not a create row", () => {
    expect(selectionHiddenByFilter("connection:2", ["1"])).toBe(true);
    expect(selectionHiddenByFilter("connection:2", ["1", "2"])).toBe(false);
    expect(selectionHiddenByFilter("connection:new", [])).toBe(false);
    expect(selectionHiddenByFilter(null, [])).toBe(false);
  });
});
