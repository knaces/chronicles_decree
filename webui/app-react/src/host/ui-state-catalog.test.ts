import { describe, expect, it } from "vitest";
import {
  CATALOG,
  WINDOW_GEOMETRY_DEFAULT,
  catalogRows,
  defaultsFor,
  mergeRemote,
} from "./ui-state-catalog";

describe("catalog", () => {
  it("has unique addresses", () => {
    const seen = new Set<string>();
    for (const row of CATALOG) {
      const key = `${row.namespace}/${row.key}@${row.scope}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
      expect(row.scope).toBe("ui");
      expect(row.boot).toBe(true);
    }
  });

  it("returns a copy of the row list", () => {
    const rows = catalogRows();
    rows.pop();
    expect(catalogRows()).toHaveLength(CATALOG.length);
  });

  it("returns a fresh clone from defaultsFor", () => {
    const first = defaultsFor("theme", "active") as {
      activeId: string;
      themes: Array<{ id: string; name: string; config: unknown }>;
    };
    expect(first).toEqual({
      activeId: "default",
      themes: [{ id: "default", name: "Default", config: {} }],
    });

    first.themes.push({ id: "extra", name: "Extra", config: {} });
    first.activeId = "extra";

    const second = defaultsFor("theme", "active") as { activeId: string; themes: unknown[] };
    expect(second.activeId).toBe("default");
    expect(second.themes).toHaveLength(1);
    expect(CATALOG.find((row) => row.key === "active")?.defaultValue).toEqual({
      activeId: "default",
      themes: [{ id: "default", name: "Default", config: {} }],
    });
  });

  it("returns undefined for an unknown address", () => {
    expect(defaultsFor("nope", "missing")).toBeUndefined();
    expect(defaultsFor("prefs", "safeMode")).toBe(false);
    expect(defaultsFor("prefs", "lastChatId")).toBeNull();
  });

  it("ships the empty window registry and synthesizes geometry defaults", () => {
    expect(defaultsFor("windows", "registry")).toEqual({ open: [], host: {} });
    expect(defaultsFor("windows", "popouts")).toEqual({ byKey: {} });

    const geometry = defaultsFor("windows", "surface.one") as {
      x: number | null;
      y: number | null;
      width: number | null;
      height: number | null;
      collapsed: boolean;
    };
    expect(geometry).toEqual(WINDOW_GEOMETRY_DEFAULT);

    geometry.x = 40;
    expect(defaultsFor("windows", "surface.one")).toEqual(WINDOW_GEOMETRY_DEFAULT);
  });
});

describe("mergeRemote", () => {
  it("preserves current-only keys and lets remote win", () => {
    const current = { activeId: "default", themes: [{ id: "a" }], legacy: true };
    const remote = { activeId: "custom", themes: [{ id: "b" }] };
    expect(mergeRemote(current, remote)).toEqual({
      activeId: "custom",
      themes: [{ id: "b" }],
      legacy: true,
    });
  });

  it("deep-merges nested objects", () => {
    expect(mergeRemote({ wide: { left: 1, right: 2 } }, { wide: { left: 9 } })).toEqual({
      wide: { left: 9, right: 2 },
    });
  });

  it("falls back to the current value when remote is absent", () => {
    const current = { a: 1 };
    expect(mergeRemote(current, undefined)).toBe(current);
    expect(mergeRemote({ a: 1 }, false)).toBe(false);
  });
});
