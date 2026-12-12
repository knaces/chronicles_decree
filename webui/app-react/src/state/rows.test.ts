import { describe, expect, it } from "vitest";
import type { RowStore } from "../host/ui-state-row";
import { fakeContext, fakeRowStore } from "../test/rows";
import { findRowStore, getRow } from "./rows";

function expectNoWrites(store: RowStore) {
  expect(store.set).not.toHaveBeenCalled();
  expect(store.patch).not.toHaveBeenCalled();
  expect(store.flush).not.toHaveBeenCalled();
}

describe("findRowStore", () => {
  it("resolves a row by address with the default ui scope", () => {
    const theme = fakeRowStore({ namespace: "theme", key: "active" }, { activeId: "forest" });
    const context = fakeContext(theme);

    expect(findRowStore(context, "theme", "active")).toBe(theme);
  });

  it("resolves a non-default scope and never falls back to another scope", () => {
    const chatLayout = fakeRowStore(
      { namespace: "layout", key: "shell", scope: "chat:abc" },
      { left: 280 },
    );
    const context = fakeContext(chatLayout);

    expect(findRowStore(context, "layout", "shell", "chat:abc")).toBe(chatLayout);
    expect(findRowStore(context, "layout", "shell")).toBeUndefined();
  });

  it("returns undefined for a missing row and issues no write", () => {
    const theme = fakeRowStore({ namespace: "theme", key: "active" }, { activeId: "forest" });
    const context = fakeContext(theme);

    expect(findRowStore(context, "prefs", "safeMode")).toBeUndefined();
    expectNoWrites(theme);
  });
});

describe("getRow", () => {
  it("returns the stored value", () => {
    const safeMode = fakeRowStore({ namespace: "prefs", key: "safeMode" }, true);
    const context = fakeContext(safeMode);

    expect(getRow<boolean>(context, "prefs", "safeMode")).toBe(true);
  });

  it("returns undefined without a store and without writing anything", () => {
    const theme = fakeRowStore({ namespace: "theme", key: "active" }, { activeId: "forest" });
    const context = fakeContext(theme);

    expect(getRow(context, "prefs", "safeMode")).toBeUndefined();
    expectNoWrites(theme);
  });
});
