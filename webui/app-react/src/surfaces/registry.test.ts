// The seeded surface table (ui-remaining-surfaces.md section 6 and 5.3). These
// tests read the production registry: the 13 rows, their hosts and default hosts,
// the transfer prerequisites, the one alias per legacy value, the rail defaults
// derived from `defaultHost`, and the registration refusals. Sizes and the
// no-literal rule live in `sizes.test.ts`; keys and opener behavior in
// `instances.test.ts` / `open.test.ts`.

import { describe, expect, it } from "vitest";
import {
  clearSurfaces,
  defaultRailTabs,
  listSurfaces,
  registerSurface,
  surfaceByLegacy,
  surfaceFor,
  surfaceKindOf,
  validateSurface,
} from "./registry";
import { sizeFor } from "./sizes";
import "./index";
import type {
  SurfaceDef,
  SurfaceDefaultHost,
  SurfaceHost,
  SurfaceInstanceRule,
  SurfaceKind,
} from "./types";

interface Row {
  kind: SurfaceKind;
  hosts: SurfaceHost[];
  defaultHost: SurfaceDefaultHost;
  route: boolean;
  popout: boolean;
  instance: SurfaceInstanceRule;
  legacy?: string;
}

/** Section 6, row for row: hosts, default host, route, popout, instance, alias. */
const TABLE: readonly Row[] = [
  { kind: "party", hosts: ["rail-left", "window", "popout"], defaultHost: "rail-left", route: true, popout: true, instance: "chat", legacy: "party-manager" },
  { kind: "lore", hosts: ["rail-left", "window", "popout"], defaultHost: "rail-left", route: true, popout: true, instance: "chat" },
  { kind: "queue", hosts: ["rail-left", "window", "popout"], defaultHost: "rail-left", route: true, popout: true, instance: "chat" },
  { kind: "notifications", hosts: ["rail-right", "window", "popout"], defaultHost: "rail-right", route: true, popout: true, instance: "chat", legacy: "activity" },
  { kind: "media", hosts: ["rail-right", "window", "popout"], defaultHost: "rail-right", route: true, popout: true, instance: "chat", legacy: "media-rail" },
  { kind: "history", hosts: ["window", "popout"], defaultHost: "window", route: true, popout: true, instance: "chat", legacy: "chat-history" },
  { kind: "turn-detail", hosts: ["window", "popout"], defaultHost: "window", route: true, popout: true, instance: "chat+turn", legacy: "turn-detail" },
  { kind: "context", hosts: ["window", "popout"], defaultHost: "window", route: true, popout: true, instance: "chat", legacy: "context" },
  { kind: "starred", hosts: ["window", "popout"], defaultHost: "window", route: true, popout: true, instance: "chat", legacy: "chat-starred" },
  { kind: "lorebook", hosts: ["window", "popout"], defaultHost: "window", route: true, popout: true, instance: "chat", legacy: "chat-lorebook" },
  { kind: "chat-settings", hosts: ["window", "popout"], defaultHost: "window", route: true, popout: true, instance: "chat", legacy: "chat-settings" },
  { kind: "settings", hosts: ["page", "window", "popout"], defaultHost: "page", route: true, popout: true, instance: "global", legacy: "settings" },
  { kind: "guided", hosts: ["window"], defaultHost: "window", route: false, popout: false, instance: "transient" },
];

/** The legacy values that are not surface aliases; `host/url.ts` owns their rows. */
const NON_SURFACE_LEGACY = ["debug", "global-lorebook", "ui-kit"];

/** A valid persisted row; each test overrides exactly the field under test. */
function def(overrides: Partial<SurfaceDef> = {}): SurfaceDef {
  return {
    kind: "party",
    title: "Test surface",
    hosts: ["rail-left", "window", "popout"],
    defaultHost: "rail-left",
    route: true,
    popout: true,
    instance: "chat",
    ...sizeFor("party"),
    transfers: ["left", "popout"],
    load: async () => ({ default: () => null }),
    ...overrides,
  };
}

describe("seeded table", () => {
  it("registers the 13 rows in table order", () => {
    expect(listSurfaces().map((entry) => entry.kind)).toEqual(TABLE.map((row) => row.kind));
  });

  it("gives every row its declared hosts, default host, and permissions", () => {
    for (const row of TABLE) {
      const entry = surfaceFor(row.kind);
      expect(entry, row.kind).toBeDefined();
      expect(entry?.hosts, row.kind).toEqual(row.hosts);
      expect(entry?.defaultHost, row.kind).toBe(row.defaultHost);
      expect(entry?.route, row.kind).toBe(row.route);
      expect(entry?.popout, row.kind).toBe(row.popout);
      expect(entry?.instance, row.kind).toBe(row.instance);
      expect(entry?.legacy, row.kind).toBe(row.legacy);
      expect(entry?.hosts.includes(row.defaultHost), row.kind).toBe(true);
    }
  });

  it("declares a chat-hosted surface without the page host, and one global/paged row", () => {
    // `settings` is the only row whose default host is the page route.
    expect(TABLE.filter((row) => row.defaultHost === "page").map((row) => row.kind)).toEqual([
      "settings",
    ]);
    expect(TABLE.filter((row) => row.instance === "chat+turn").map((row) => row.kind)).toEqual([
      "turn-detail",
    ]);
    expect(TABLE.filter((row) => row.instance === "transient").map((row) => row.kind)).toEqual([
      "guided",
    ]);
  });

  it("derives the rail defaults from defaultHost, never a second list", () => {
    expect(defaultRailTabs()).toEqual({
      left: ["party", "lore", "queue"],
      right: ["notifications", "media"],
    });
  });

  it("maps every legacy alias to its row and leaves the rest undefined", () => {
    const aliased = TABLE.filter((row) => row.legacy !== undefined);
    expect(aliased).toHaveLength(10);
    for (const row of aliased) {
      expect(surfaceByLegacy(row.legacy ?? ""), row.legacy).toBe(surfaceFor(row.kind));
    }
    // The three remaining legacy values are routes, not kind aliases.
    for (const value of NON_SURFACE_LEGACY) expect(surfaceByLegacy(value), value).toBeUndefined();
    expect(surfaceByLegacy("unknown")).toBeUndefined();
    // A current kind name is not an alias: `?window=party` passes through by name.
    expect(surfaceByLegacy("party")).toBeUndefined();
  });

  it("resolves a key by its first kind separator and rejects an unregistered one", () => {
    expect(surfaceKindOf("party")).toBe("party");
    expect(surfaceKindOf("party:alpha")).toBe("party");
    expect(surfaceKindOf("party@chat:12")).toBe("party");
    expect(surfaceKindOf("turn-detail@chat:12#turn:7")).toBe("turn-detail");
    expect(surfaceKindOf("guided:universe:Ashfall")).toBe("guided");
    expect(surfaceKindOf("unknown")).toBeUndefined();
    expect(surfaceKindOf("unknown@chat:1")).toBeUndefined();
    expect(surfaceKindOf("@chat:1")).toBeUndefined();
    expect(surfaceKindOf("")).toBeUndefined();
  });
});

describe("registerSurface", () => {
  it("refuses a duplicate kind", () => {
    expect(() => registerSurface(def({ kind: "party" }))).toThrow(/party.*already registered/);
  });

  it("refuses a duplicate legacy alias and names both kinds", () => {
    expect(() =>
      registerSurface(def({ kind: "ghost-alias" as SurfaceKind, legacy: "party-manager" })),
    ).toThrow(/ghost-alias.*party-manager.*party/);
    expect(listSurfaces()).toHaveLength(TABLE.length);
  });
});

describe("validateSurface", () => {
  const rules: ReadonlyArray<readonly [string, SurfaceDef, RegExp]> = [
    ["no hosts", def({ hosts: [] }), /party.*no hosts/],
    [
      "a default host it does not declare",
      def({ hosts: ["rail-left", "popout"], defaultHost: "window" }),
      /party.*defaultHost.*window/,
    ],
    [
      "a left transfer without the rail-left host",
      def({ hosts: ["window", "popout"], defaultHost: "window", transfers: ["left"] }),
      /party.*left dock transfer/,
    ],
    [
      "a right transfer without the rail-right host",
      def({ transfers: ["right", "popout"] }),
      /party.*right dock transfer/,
    ],
    [
      "a page transfer without the page host",
      def({ transfers: ["left", "page", "popout"] }),
      /party.*page transfer/,
    ],
    [
      "a popout transfer without the popout host",
      def({ hosts: ["rail-left", "window"], transfers: ["popout"] }),
      /party.*popout transfer without/,
    ],
    [
      "a popout transfer while popout is false",
      def({ popout: false }),
      /party.*popout is false/,
    ],
    [
      "a transient surface that offers page or popout",
      def({ kind: "guided", transient: true }),
      /guided.*transient/,
    ],
    [
      "a route: false surface with an alias",
      def({ route: false, legacy: "party-manager" }),
      /party.*route: false.*alias/,
    ],
    [
      "a route: false surface with the page host",
      def({ hosts: ["page", "window"], defaultHost: "page", route: false, transfers: [] }),
      /party.*route: false.*page/,
    ],
  ];

  for (const [name, candidate, message] of rules) {
    it(`refuses ${name}`, () => {
      expect(() => validateSurface(candidate)).toThrow(message);
    });
  }

  it("accepts the seeded rows unchanged", () => {
    for (const entry of listSurfaces()) expect(() => validateSurface(entry)).not.toThrow();
  });
});

// Runs last: it empties the module registry for the rest of the file's scope.
describe("clearSurfaces", () => {
  it("empties the registry", () => {
    expect(listSurfaces().length).toBeGreaterThan(0);
    clearSurfaces();
    expect(listSurfaces()).toEqual([]);
    expect(surfaceFor("party")).toBeUndefined();
    expect(surfaceKindOf("party@chat:12")).toBeUndefined();
    expect(defaultRailTabs()).toEqual({ left: [], right: [] });
  });
});
