// The canonical settings tab map (ui-editor-shell.md 5.1, integration lock
// I-29, D-170). The id list and the legacy tab aliases are route grammar and
// live in `host/url.ts` (ui-integration-remediation R2.1); this module owns one
// metadata row per id, the nav grouping, and the visibility rules. Adding a
// settings page means adding one row here plus its id in the grammar list.
//
// Visibility (5.1/5.4, A-15): a `gate` row is absent until its gate opens, any
// row whose page module is not registered is absent, and an `admin` row is
// absent for a non-admin. Absent means not rendered and not routable -- never a
// broken page -- and a group header never renders without at least one visible
// row.
//
// Legacy ids are data for P1's one-time URL normalizer (5.3), never a second
// route table: `legacySettingsTab` runs once on an old query route and must
// never be applied twice. The old `defaults` (connection roles) and the new
// `defaults` (profile defaults) are different pages with the same string; the
// collision is resolved by the one-shot mapping, not by renaming the new page.

import {
  DEFAULT_SETTINGS_TAB,
  isSettingsRouteTab,
  legacySettingsTab,
  settingsPath,
} from "../host/url";
import type { SettingsRouteTab } from "../host/url";

export { DEFAULT_SETTINGS_TAB, legacySettingsTab };

/** True only for a routable settings id; the grammar list is the owner. */
export const isSettingsTabId = isSettingsRouteTab;

export type SettingsTabId = SettingsRouteTab;

export type SettingsGroup = "Profile" | "Generation" | "Data" | "Account" | "Admin";

/** The one group order; a group with no visible row is dropped, not reordered. */
export const SETTINGS_GROUP_ORDER: readonly SettingsGroup[] = [
  "Profile",
  "Generation",
  "Data",
  "Account",
  "Admin",
];

/**
 * `profile` writes the profile config, `admin` is an operator page (hidden
 * from non-admins), `chat` is reserved for P5's chat-settings host through
 * `EditorShell` (5.1) and no row of this map uses it.
 */
export type SettingsScope = "profile" | "chat" | "admin";

/** `draft` = baseline diff + Save; `command` = immediate writes; `readonly`. */
export type SettingsSaveModel = "draft" | "command" | "readonly";

/** `P4B` rows appear once P4B registers the id; `gate` rows until the gate opens. */
export type SettingsOwner = "P4A" | "P4B" | "gate";

/** The three content bounds (E-10); the page declares one and never a max-width. */
export type SettingsBounds = "form" | "page" | "fill";

export interface SettingsTabEntry {
  id: SettingsTabId;
  label: string;
  group: SettingsGroup;
  scope: SettingsScope;
  saveModel: SettingsSaveModel;
  /** Drain channels of a merged tab (`chat-config` = history + appearance). */
  channels?: readonly string[];
  commands?: boolean;
  bounds: SettingsBounds;
  owner: SettingsOwner;
  gate?: string;
}

/**
 * One row per page, in plan 5.1 order. `as const` keeps every id a literal so
 * `SettingsTabId` and the map cannot drift; `SETTINGS_TAB_COUNT` is derived from
 * this length, which is why the count is not restated anywhere.
 */
export const SETTINGS_TAB_MAP = [
  {
    id: "chat-config",
    label: "Chat Config",
    group: "Profile",
    scope: "profile",
    saveModel: "draft",
    channels: ["history", "appearance"],
    bounds: "page",
    owner: "P4A",
  },
  {
    id: "defaults",
    label: "Defaults",
    group: "Profile",
    scope: "profile",
    saveModel: "draft",
    bounds: "page",
    owner: "P4A",
  },
  {
    id: "compression",
    label: "Compression (browser)",
    group: "Profile",
    scope: "profile",
    saveModel: "draft",
    bounds: "form",
    owner: "P4A",
  },
  {
    id: "scroll",
    label: "Scroll & context",
    group: "Profile",
    scope: "profile",
    saveModel: "draft",
    bounds: "form",
    owner: "P4A",
  },
  {
    id: "connections",
    label: "Connections",
    group: "Generation",
    scope: "profile",
    saveModel: "draft",
    commands: true,
    bounds: "fill",
    owner: "P4B",
  },
  {
    id: "connection-roles",
    label: "Connection roles",
    group: "Generation",
    scope: "profile",
    saveModel: "draft",
    bounds: "form",
    owner: "P4A",
  },
  {
    id: "queue",
    label: "Global queue",
    group: "Generation",
    scope: "profile",
    saveModel: "draft",
    bounds: "form",
    owner: "P4A",
  },
  {
    id: "images",
    label: "Image defaults",
    group: "Generation",
    scope: "profile",
    saveModel: "draft",
    bounds: "form",
    owner: "P4A",
  },
  {
    id: "quick-replies",
    label: "Quick replies",
    group: "Data",
    scope: "profile",
    saveModel: "draft",
    commands: true,
    bounds: "fill",
    owner: "P4B",
  },
  {
    id: "regex",
    label: "Regex rules",
    group: "Data",
    scope: "profile",
    saveModel: "draft",
    commands: true,
    bounds: "fill",
    owner: "P4B",
  },
  {
    id: "shared",
    label: "Shared folders",
    group: "Data",
    scope: "profile",
    saveModel: "command",
    bounds: "page",
    owner: "P4A",
  },
  {
    id: "profile",
    label: "Profile & account",
    group: "Account",
    scope: "profile",
    saveModel: "draft",
    commands: true,
    bounds: "form",
    owner: "P4A",
  },
  {
    id: "about",
    label: "About",
    group: "Account",
    scope: "profile",
    saveModel: "readonly",
    commands: true,
    bounds: "form",
    owner: "P4A",
  },
  {
    id: "debug",
    label: "Debug",
    group: "Account",
    scope: "profile",
    saveModel: "draft",
    commands: true,
    bounds: "page",
    owner: "P4A",
  },
  {
    id: "system",
    label: "Server",
    group: "Admin",
    scope: "admin",
    saveModel: "draft",
    bounds: "form",
    owner: "P4A",
  },
  {
    id: "compression-server",
    label: "Compression (server)",
    group: "Admin",
    scope: "admin",
    saveModel: "draft",
    bounds: "form",
    owner: "gate",
    gate: "D-170 D2 server phase",
  },
  {
    id: "companion",
    label: "Companion",
    group: "Admin",
    scope: "admin",
    saveModel: "command",
    bounds: "form",
    owner: "gate",
    gate: "D-163 / D-170 companion work",
  },
  {
    id: "backup",
    label: "Backup",
    group: "Admin",
    scope: "admin",
    saveModel: "command",
    bounds: "page",
    owner: "P4A",
  },
  {
    id: "users",
    label: "Users",
    group: "Admin",
    scope: "admin",
    saveModel: "draft",
    commands: true,
    bounds: "fill",
    owner: "P4B",
  },
] as const satisfies readonly SettingsTabEntry[];

/** Derived from the map so the row count has exactly one owner. */
export const SETTINGS_TAB_COUNT = SETTINGS_TAB_MAP.length;

export function settingsTabIds(): SettingsTabId[] {
  return SETTINGS_TAB_MAP.map((entry) => entry.id);
}

export function settingsTabEntry(id: string): SettingsTabEntry | undefined {
  return SETTINGS_TAB_MAP.find((entry) => entry.id === id);
}

export interface SettingsVisibilityContext {
  isAdmin: boolean;
  /** Ids P4B has actually registered this session; absent means not shipped. */
  registered?: readonly SettingsTabId[];
}

/**
 * Total visibility filter, map order preserved (amended by A-15). Gates close
 * first, then every row whose page module is not registered, then the admin rows
 * for a non-admin. "Page exists" therefore has one answer (the registry), so a
 * not-yet-landed page is absent and redirecting instead of a live dead link. A
 * redirect uses this list, so an unauthorized page is never named (no existence
 * leak).
 */
export function visibleSettingsTabs(ctx: SettingsVisibilityContext): SettingsTabEntry[] {
  const registered = new Set<string>(ctx.registered ?? []);
  return SETTINGS_TAB_MAP.filter((entry) => {
    if (entry.owner === "gate") return false;
    if (!registered.has(entry.id)) return false;
    if (entry.scope === "admin" && !ctx.isAdmin) return false;
    return true;
  });
}

export interface SettingsGroupBucket {
  group: SettingsGroup;
  entries: SettingsTabEntry[];
}

/**
 * Groups already-visible rows in the fixed group order, dropping every empty
 * group and keeping the incoming order inside a group. `settingsGroups` and the
 * nav both use this, so "empty groups never render" has one implementation.
 */
export function groupSettingsTabs(entries: readonly SettingsTabEntry[]): SettingsGroupBucket[] {
  const buckets: SettingsGroupBucket[] = [];
  for (const group of SETTINGS_GROUP_ORDER) {
    const matched = entries.filter((entry) => entry.group === group);
    if (matched.length > 0) buckets.push({ group, entries: matched });
  }
  return buckets;
}

export function settingsGroups(ctx: SettingsVisibilityContext): SettingsGroupBucket[] {
  return groupSettingsTabs(visibleSettingsTabs(ctx));
}

export interface ResolvedSettingsTab {
  entry: SettingsTabEntry;
  redirect: boolean;
}

/**
 * Resolve a `?tab=`/deep-link value. Unknown, unauthorized, gated, or
 * unregistered input redirects to the first visible page (5.2): no error copy
 * and no named page, so an admin route's existence is never advertised.
 */
export function resolveSettingsTab(
  raw: string | null | undefined,
  ctx: SettingsVisibilityContext,
): ResolvedSettingsTab {
  const visible = visibleSettingsTabs(ctx);
  const requested = raw === null || raw === undefined ? undefined : settingsTabEntry(raw);
  if (requested && visible.some((entry) => entry.id === requested.id)) {
    return { entry: requested, redirect: false };
  }
  const fallback = visible[0] ?? settingsTabEntry(DEFAULT_SETTINGS_TAB) ?? SETTINGS_TAB_MAP[0];
  return { entry: fallback, redirect: true };
}

export const SETTINGS_SPOTLIGHT_PREFIX = "Open Settings: ";

export interface SettingsSpotlightEntry {
  id: SettingsTabId;
  label: string;
  href: string;
}

export interface SettingsSpotlightContext extends SettingsVisibilityContext {
  uiId: string;
}

/**
 * Data for P4A's `registerSpotlightActions` call: visible pages only, complete
 * labels, and the real deep link. This module never imports the spotlight
 * registry (dependency direction stays settings -> host only).
 */
export function settingsSpotlightEntries(ctx: SettingsSpotlightContext): SettingsSpotlightEntry[] {
  return visibleSettingsTabs(ctx).map((entry) => ({
    id: entry.id,
    label: `${SETTINGS_SPOTLIGHT_PREFIX}${entry.label}`,
    href: settingsPath(ctx.uiId, entry.id),
  }));
}
