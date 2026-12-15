// First-party row catalog (ui-state-store.md 6). Addresses are the contract;
// value shapes are placeholders owned by later plans (P2 theme tokens, P4A
// tabs, P5 surfaces). The server has no list of concern names -- this module
// is the only place first-party addresses are written as strings.
//
// `prefs/migration` is deliberately absent until the preview migration lands
// (out of scope here). `surfaces/<surfaceKey>` rows are created per chat scope
// on first mount, never booted, so they are not listed either. The same holds
// for dynamic `windows/<surfaceKey>` rows: they are created on mount and
// `defaultsFor` synthesizes the never-written geometry default (`boot: false`).

export interface CatalogRow {
  namespace: string;
  key: string;
  scope: string;
  boot: boolean;
  defaultValue: unknown;
}

/** The shape of a `windows/<surfaceKey>` row before its first write. */
export const WINDOW_GEOMETRY_DEFAULT = {
  x: null,
  y: null,
  width: null,
  height: null,
  collapsed: false,
} as const;

const ROWS: CatalogRow[] = [
  {
    namespace: "theme",
    key: "active",
    scope: "ui",
    boot: true,
    defaultValue: {
      activeId: "default",
      themes: [{ id: "default", name: "Default", config: {} }],
    },
  },
  { namespace: "layout", key: "shell", scope: "ui", boot: true, defaultValue: { lastClass: "wide" } },
  {
    namespace: "tabs",
    key: "rails",
    scope: "ui",
    boot: true,
    defaultValue: {
      rails: {
        left: { order: [], active: null, pinned: [] },
        right: { order: [], active: null, pinned: [] },
      },
      // The once-ever rail seed marker (P5.1b, `shell/tabs/seed.ts`): it rides
      // this row because the row already owns the rail order.
      seeded: false,
    },
  },
  {
    namespace: "windows",
    key: "registry",
    scope: "ui",
    boot: true,
    defaultValue: { open: [], host: {} },
  },
  { namespace: "windows", key: "popouts", scope: "ui", boot: true, defaultValue: { byKey: {} } },
  { namespace: "prefs", key: "safeMode", scope: "ui", boot: true, defaultValue: false },
  { namespace: "prefs", key: "dockCollapsed", scope: "ui", boot: true, defaultValue: false },
  { namespace: "prefs", key: "imagesCollapsed", scope: "ui", boot: true, defaultValue: false },
  { namespace: "prefs", key: "lastChatId", scope: "ui", boot: true, defaultValue: null },
];

export const CATALOG: readonly CatalogRow[] = ROWS;

export function catalogRows(): CatalogRow[] {
  return [...CATALOG];
}

/** A fresh clone of the shipped default, or undefined for an unknown address. */
export function defaultsFor(namespace: string, key: string, scope = "ui"): unknown {
  const row = CATALOG.find(
    (candidate) =>
      candidate.namespace === namespace && candidate.key === key && candidate.scope === scope,
  );
  if (row) return structuredClone(row.defaultValue);
  // Dynamic window geometry rows are created on mount, never booted; the
  // registry and popouts rows above keep their own shapes.
  if (namespace === "windows" && key !== "registry" && key !== "popouts") {
    return structuredClone(WINDOW_GEOMETRY_DEFAULT);
  }
  return undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Remote wins, except that two plain objects deep-merge so a newer default
 * key appears without dropping keys the server row does not carry.
 */
export function mergeRemote(current: unknown, remote: unknown): unknown {
  if (remote === undefined) return current;
  if (!isPlainObject(current) || !isPlainObject(remote)) return remote;
  const merged: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(remote)) {
    merged[key] =
      isPlainObject(value) && isPlainObject(merged[key])
        ? mergeRemote(merged[key], value)
        : value;
  }
  return merged;
}
