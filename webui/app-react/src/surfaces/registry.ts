// The surface registry (ui-remaining-surfaces.md 5.2/5.3, ui-integration-remediation
// R1.1/RM-2). One module-scoped map, no React context: the window manager, the
// window menu, the popout host, the rail defaults, and the alias lookup all
// resolve through this instance.
//
// `surfaces/index.ts` is the only production module that calls `registerSurface`;
// a surface lands by adding a def there, never by editing a router, a tab list, a
// window, a menu, or a rail. Tests may register their own file-scoped kinds.
//
// Registration is the one validation gate (section 5.1 rules): a duplicate kind or
// a duplicate legacy alias, a default host that is not declared, a transfer whose
// prerequisite host is missing, a transient surface that offers page/popout, and a
// `route: false` surface that carries an alias or a page host are all refused with
// the kind name in the message.

import type { SurfaceDef, SurfaceKind } from "./types";

const registry = new Map<SurfaceKind, SurfaceDef>();

function quote(kind: SurfaceKind): string {
  return `"${kind}"`;
}

/**
 * The section 5.1 rules for one row. `registerSurface` calls it before the def
 * enters the map; tests call it directly to prove a bad row is refused.
 */
export function validateSurface(def: SurfaceDef): void {
  const name = quote(def.kind);
  const size = def.defaultSize;
  if (!size || typeof size.width !== "number" || typeof size.height !== "number") {
    throw new Error(`surfaces: ${name} registered without a defaultSize`);
  }
  if (def.hosts.length === 0) {
    throw new Error(`surfaces: ${name} declares no hosts`);
  }
  if (!def.hosts.includes(def.defaultHost)) {
    throw new Error(`surfaces: ${name} defaultHost "${def.defaultHost}" is not one of its hosts`);
  }
  const transfers = new Set(def.transfers ?? []);
  if (transfers.has("left") && !def.hosts.includes("rail-left")) {
    throw new Error(`surfaces: ${name} offers the left dock transfer without the rail-left host`);
  }
  if (transfers.has("right") && !def.hosts.includes("rail-right")) {
    throw new Error(`surfaces: ${name} offers the right dock transfer without the rail-right host`);
  }
  if (transfers.has("page") && !def.hosts.includes("page")) {
    throw new Error(`surfaces: ${name} offers the page transfer without the page host`);
  }
  if (transfers.has("popout")) {
    if (!def.hosts.includes("popout")) {
      throw new Error(`surfaces: ${name} offers the popout transfer without the popout host`);
    }
    if (!def.popout) {
      throw new Error(`surfaces: ${name} offers the popout transfer while popout is false`);
    }
  }
  if (def.transient === true && (transfers.has("page") || transfers.has("popout"))) {
    throw new Error(`surfaces: ${name} is transient and cannot transfer to page or popout`);
  }
  if (!def.route) {
    if (def.legacy !== undefined) {
      throw new Error(`surfaces: ${name} is route: false and cannot carry a legacy alias`);
    }
    if (def.hosts.includes("page")) {
      throw new Error(`surfaces: ${name} is route: false and cannot declare the page host`);
    }
  }
}

/**
 * `registerSurface` throws on a duplicate kind, a duplicate legacy alias, or a row
 * that fails `validateSurface`: a second seed would silently replace the first, and
 * two kinds sharing an alias would make the legacy route ambiguous.
 */
export function registerSurface(def: SurfaceDef): void {
  if (registry.has(def.kind)) {
    throw new Error(`surfaces: "${def.kind}" is already registered`);
  }
  validateSurface(def);
  if (def.legacy !== undefined) {
    const owner = surfaceByLegacy(def.legacy);
    if (owner !== undefined) {
      throw new Error(
        `surfaces: "${def.kind}" cannot claim alias "${def.legacy}", already registered by "${owner.kind}"`,
      );
    }
  }
  registry.set(def.kind, def);
}

export function surfaceFor(kind: SurfaceKind): SurfaceDef | undefined {
  return registry.get(kind);
}

/**
 * The window key grammar is `<kind>`, `<kind>:<id>` (the manager's legacy form), or
 * `<kind>@…`/`<kind>#…` (the instance-key grammar, `party@chat:12`). Only the
 * segment before the FIRST `:` or `@` names a kind, so `guided:universe:Ashfall`
 * and `turn-detail@chat:12#turn:7` both resolve. An unregistered segment is not a
 * kind.
 */
export function surfaceKindOf(key: string): SurfaceKind | undefined {
  const cut = key.search(/[:@]/);
  const candidate = cut < 0 ? key : key.slice(0, cut);
  if (candidate.length === 0) return undefined;
  const kind = candidate as SurfaceKind;
  return registry.has(kind) ? kind : undefined;
}

export function listSurfaces(): SurfaceDef[] {
  return [...registry.values()];
}

/** The def that claims one legacy `?window=` value, or undefined. */
export function surfaceByLegacy(alias: string): SurfaceDef | undefined {
  for (const def of registry.values()) {
    if (def.legacy === alias) return def;
  }
  return undefined;
}

/**
 * The rail defaults derived from `defaultHost` (section 6, "Rail defaults"): left
 * `[party, lore, queue]`, right `[notifications, media]`, in registration order.
 * Never a second hardcoded list -- a new rail surface joins by declaring the host.
 */
export function defaultRailTabs(): { left: SurfaceKind[]; right: SurfaceKind[] } {
  const left: SurfaceKind[] = [];
  const right: SurfaceKind[] = [];
  for (const def of registry.values()) {
    if (def.defaultHost === "rail-left") left.push(def.kind);
    else if (def.defaultHost === "rail-right") right.push(def.kind);
  }
  return { left, right };
}

/** Test-only. */
export function clearSurfaces(): void {
  registry.clear();
}
