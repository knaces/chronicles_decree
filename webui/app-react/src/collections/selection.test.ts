// Selection semantics for the collection base (ui-editor-shell.md 6): typed key,
// survives filtering, pruned after a delete, nearest sibling on delete. Pure
// module, node environment.

import { describe, expect, it } from "vitest";
import {
  isSelected,
  nextSelectionAfterDelete,
  parseSelectionKey,
  preserveSelection,
  selectionKey,
} from "./selection";

describe("selection keys", () => {
  it("round-trips kind and id", () => {
    expect(selectionKey("connection", "abc")).toBe("connection:abc");
    expect(parseSelectionKey("connection:abc")).toEqual({ kind: "connection", id: "abc" });
  });

  it("rejects a missing, extra, or empty segment", () => {
    expect(parseSelectionKey("connection")).toBeNull();
    expect(parseSelectionKey("a:b:c")).toBeNull();
    expect(parseSelectionKey(":abc")).toBeNull();
    expect(parseSelectionKey("connection:")).toBeNull();
    expect(parseSelectionKey("")).toBeNull();
  });

  it("compares kind and id, never a bare id", () => {
    expect(isSelected("connection:abc", "connection", "abc")).toBe(true);
    expect(isSelected("regex:abc", "connection", "abc")).toBe(false);
    expect(isSelected("connection:abc", "connection", "abd")).toBe(false);
    expect(isSelected(null, "connection", "abc")).toBe(false);
    expect(isSelected("connection:abc", "connection", "x:y")).toBe(false);
  });
});

describe("preserveSelection", () => {
  const rows = [{ id: "a" }, { id: "b" }];

  it("keeps the selection when the row is still present", () => {
    expect(preserveSelection("connection:b", rows, "connection")).toBe("connection:b");
  });

  it("keeps the selection through a filtered subset that still holds the row", () => {
    expect(preserveSelection("connection:b", [{ id: "b" }], "connection")).toBe("connection:b");
  });

  it("prunes the selection when the row is gone instead of re-pointing it", () => {
    expect(preserveSelection("connection:b", [{ id: "a" }], "connection")).toBeNull();
    expect(preserveSelection("connection:b", [], "connection")).toBeNull();
  });

  it("drops a key of another kind and a null selection", () => {
    expect(preserveSelection("regex:b", rows, "connection")).toBeNull();
    expect(preserveSelection(null, rows, "connection")).toBeNull();
    expect(preserveSelection("garbage", rows, "connection")).toBeNull();
  });
});

describe("nextSelectionAfterDelete", () => {
  it("prefers the next sibling", () => {
    const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(nextSelectionAfterDelete(rows, "connection", "b")).toBe("connection:c");
  });

  it("falls back to the previous sibling for the last row", () => {
    const rows = [{ id: "a" }, { id: "b" }];
    expect(nextSelectionAfterDelete(rows, "connection", "b")).toBe("connection:a");
  });

  it("returns null when no sibling remains or the row is absent", () => {
    expect(nextSelectionAfterDelete([{ id: "a" }], "connection", "a")).toBeNull();
    expect(nextSelectionAfterDelete([], "connection", "a")).toBeNull();
    expect(nextSelectionAfterDelete([{ id: "a" }, { id: "b" }], "connection", "zz")).toBeNull();
  });
});
