// The Phase 6 closed-state matrix sweep (ui-remaining-surfaces.md section 6): the
// production seed still equals the locked surface table. `./index` is the only
// production module that registers rows, so importing it here is the whole setup.
// The expected table is literal data, not a projection of the registry: a drift in
// a host, default host, size, instance rule, popout permission, legacy alias,
// transient flag, or route permission fails the row. Hosts compare as sorted
// arrays, so declaration order inside a row is not asserted.
//
// `dev` is dev-entry only (`dev/kitchen-sink.tsx`) and must not appear among the 13
// production kinds. `load` is only checked for shape; the modules are never invoked.

import { describe, expect, it } from "vitest";
import { listSurfaces } from "./registry";
import "./index";
import type {
  SurfaceDefaultHost,
  SurfaceHost,
  SurfaceInstanceRule,
  SurfaceKind,
  SurfaceSize,
} from "./types";

const FLOOR: SurfaceSize = { width: 320, height: 240 };

/** Every host the section 6 table may name. */
const HOSTS: readonly SurfaceHost[] = ["rail-left", "rail-right", "window", "page", "popout"];

interface SurfaceRow {
  kind: SurfaceKind;
  hosts: readonly SurfaceHost[];
  defaultHost: SurfaceDefaultHost;
  size: SurfaceSize;
  instance: SurfaceInstanceRule;
  popout: boolean;
  route: boolean;
  legacy?: string;
  transient?: true;
}

/** The locked section 6 row order, top to bottom. */
const SECTION_6: SurfaceRow[] = [
  {
    kind: "party",
    hosts: ["rail-left", "window", "popout"],
    defaultHost: "rail-left",
    size: { width: 420, height: 640 },
    instance: "chat",
    popout: true,
    route: true,
    legacy: "party-manager",
  },
  {
    kind: "lore",
    hosts: ["rail-left", "window", "popout"],
    defaultHost: "rail-left",
    size: { width: 420, height: 640 },
    instance: "chat",
    popout: true,
    route: true,
  },
  {
    kind: "queue",
    hosts: ["rail-left", "window", "popout"],
    defaultHost: "rail-left",
    size: { width: 380, height: 560 },
    instance: "chat",
    popout: true,
    route: true,
  },
  {
    kind: "notifications",
    hosts: ["rail-right", "window", "popout"],
    defaultHost: "rail-right",
    size: { width: 420, height: 720 },
    instance: "chat",
    popout: true,
    route: true,
    legacy: "activity",
  },
  {
    kind: "media",
    hosts: ["rail-right", "window", "popout"],
    defaultHost: "rail-right",
    size: { width: 720, height: 520 },
    instance: "chat",
    popout: true,
    route: true,
    legacy: "media-rail",
  },
  {
    kind: "history",
    hosts: ["window", "popout"],
    defaultHost: "window",
    size: { width: 420, height: 720 },
    instance: "chat",
    popout: true,
    route: true,
    legacy: "chat-history",
  },
  {
    kind: "turn-detail",
    hosts: ["window", "popout"],
    defaultHost: "window",
    size: { width: 720, height: 640 },
    instance: "chat+turn",
    popout: true,
    route: true,
    legacy: "turn-detail",
  },
  {
    kind: "context",
    hosts: ["window", "popout"],
    defaultHost: "window",
    size: { width: 720, height: 640 },
    instance: "chat",
    popout: true,
    route: true,
    legacy: "context",
  },
  {
    kind: "starred",
    hosts: ["window", "popout"],
    defaultHost: "window",
    size: { width: 420, height: 560 },
    instance: "chat",
    popout: true,
    route: true,
    legacy: "chat-starred",
  },
  {
    kind: "lorebook",
    hosts: ["window", "popout"],
    defaultHost: "window",
    size: { width: 1100, height: 760 },
    instance: "chat",
    popout: true,
    route: true,
    legacy: "chat-lorebook",
  },
  {
    kind: "chat-settings",
    hosts: ["window", "popout"],
    defaultHost: "window",
    size: { width: 720, height: 640 },
    instance: "chat",
    popout: true,
    route: true,
    legacy: "chat-settings",
  },
  {
    kind: "settings",
    hosts: ["page", "window", "popout"],
    defaultHost: "page",
    size: { width: 960, height: 720 },
    instance: "global",
    popout: true,
    route: true,
    legacy: "settings",
  },
  {
    kind: "guided",
    hosts: ["window"],
    defaultHost: "window",
    size: { width: 960, height: 720 },
    instance: "transient",
    popout: false,
    route: false,
    transient: true,
  },
];

describe("section 6 closed-state matrix sweep", () => {
  const defs = listSurfaces();
  const byKind = new Map(defs.map((def) => [def.kind, def]));

  it("registers exactly the 13 production kinds in section 6 order", () => {
    expect(defs.map((def) => def.kind)).toEqual(SECTION_6.map((row) => row.kind));
    expect(new Set(defs.map((def) => def.kind)).size).toBe(defs.length);
    expect(defs.map((def) => def.kind)).not.toContain("dev" as SurfaceKind);
  });

  it.each(SECTION_6)("locks the $kind row", (row) => {
    const def = byKind.get(row.kind);
    expect(def, `${row.kind} is not registered`).toBeDefined();
    if (def === undefined) return;

    expect([...def.hosts].sort(), `${row.kind} hosts`).toEqual([...row.hosts].sort());
    expect(def.defaultHost, `${row.kind} defaultHost`).toBe(row.defaultHost);
    expect(def.defaultSize, `${row.kind} defaultSize`).toEqual(row.size);
    expect(def.minSize, `${row.kind} minSize`).toEqual(FLOOR);
    expect(def.instance, `${row.kind} instance`).toBe(row.instance);
    expect(def.popout, `${row.kind} popout`).toBe(row.popout);
    expect(def.route, `${row.kind} route`).toBe(row.route);
    expect(def.legacy, `${row.kind} legacy`).toBe(row.legacy);
    expect(def.transient === true, `${row.kind} transient`).toBe(row.transient === true);
    expect(typeof def.load, `${row.kind} load`).toBe("function");

    // A host list is a set: no host repeated, no host outside the vocabulary.
    expect(new Set(def.hosts).size, `${row.kind} duplicate host`).toBe(def.hosts.length);
    for (const host of def.hosts) {
      expect(HOSTS, `${row.kind} host "${host}"`).toContain(host);
    }
  });

  it("backs every offered transfer with its host and popout permission", () => {
    for (const def of defs) {
      const transfers = def.transfers ?? [];
      if (transfers.includes("left")) {
        expect(def.hosts, `${def.kind} left transfer`).toContain("rail-left");
      }
      if (transfers.includes("right")) {
        expect(def.hosts, `${def.kind} right transfer`).toContain("rail-right");
      }
      if (transfers.includes("popout")) {
        expect(def.popout, `${def.kind} popout transfer`).toBe(true);
      }
    }
  });

  it("keeps the programmatic-only route exclusive to guided", () => {
    expect(defs.filter((def) => !def.route).map((def) => def.kind)).toEqual(["guided"]);
  });
});
