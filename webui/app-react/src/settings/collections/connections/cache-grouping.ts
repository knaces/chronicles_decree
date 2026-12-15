// Cache grouping for the Connections list (ui-collections-guided.md 6.2, Lit
// `state/connections.ts` `loadCacheGroups`/`cacheMembership`/`filterCacheGroups`).
//
// `GET /connections/cache-groups` is derived server state: the query key carries
// the connections list revision, so any connection write (the list refetches)
// invalidates the groups in the same pass. A failed read keeps the list
// ungrouped and shows an inline error; it never falls back to a client-computed
// grouping.
//
// Grouping is a list mode, not a pane: group and variant headers are
// non-selectable, a member row is the normal connection row moved into a group
// (type in the meta, at most `default` + `same-cache`/`separate-cache`), and a
// member selection resolves to `connection:<id>`, exactly like the flat list.

import { useQuery } from "@tanstack/react-query";
import { cacheGroups } from "../../../api/entities";
import type { CacheGroup, CacheVariant } from "../../../api/entities";
import { CONNECTION_KEYS } from "./queries";
import { typeLabel } from "./rows";
import type { ConnectionRow } from "./rows";

export interface CacheGroupsRead {
  groups: CacheGroup[];
  loading: boolean;
  error: string | null;
  retry(): void;
}

/** The derived cache groups, keyed by the connections list revision. */
export function useCacheGroups(revision: number): CacheGroupsRead {
  const query = useQuery<CacheGroup[]>({
    queryKey: CONNECTION_KEYS.cacheGroups(revision),
    queryFn: cacheGroups,
    retry: false,
  });
  return {
    groups: query.data ?? [],
    loading: query.isFetching,
    error: query.isError
      ? query.error instanceof Error && query.error.message !== ""
        ? query.error.message
        : "The cache groups could not be read."
      : null,
    retry: () => {
      void query.refetch();
    },
  };
}

export interface CacheMembership {
  group: CacheGroup;
  variant: CacheVariant;
}

/** Locates a connection in the server's derived cache groups. */
export function cacheMembership(
  groups: readonly CacheGroup[],
  connectionId: number | null,
): CacheMembership | undefined {
  if (connectionId === null) return undefined;
  for (const group of groups) {
    for (const variant of group.variants) {
      if (variant.connections.some((connection) => connection.id === connectionId)) {
        return { group, variant };
      }
    }
  }
  return undefined;
}

export type CacheSection =
  | { kind: "group"; key: string; model: string; provider: string; endpoint: string }
  | { kind: "variant"; key: string; label: string; separate: boolean }
  | { kind: "member"; key: string; row: ConnectionRow };

/** The group header's copy: `model / provider / endpoint` (6.2). */
export function groupCaption(group: {
  model: string;
  provider: string;
  endpoint: string;
}): string {
  return `${group.model || "no model"} / ${group.provider} / ${group.endpoint || "configured endpoint"}`;
}

/**
 * Projects the filtered connection rows into cache sections. A group survives
 * when at least one member survived the filter; members with no group are kept
 * under one final `Ungrouped` header so grouping never hides a row. The
 * selected connection's group/variant is marked `same-cache`.
 */
export function cacheSections(
  rows: readonly ConnectionRow[],
  groups: readonly CacheGroup[],
  selectedId: number | null,
): CacheSection[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const membership = cacheMembership(groups, selectedId);
  const used = new Set<number>();
  const sections: CacheSection[] = [];

  for (const group of groups) {
    const sameGroup = membership?.group.key === group.key;
    const groupSections: CacheSection[] = [];
    for (const variant of group.variants) {
      const members = variant.connections
        .map((member) => byId.get(member.id))
        .filter((row): row is ConnectionRow => row !== undefined);
      if (members.length === 0) continue;
      const sameVariant = sameGroup && membership?.variant.key === variant.key;
      groupSections.push({
        kind: "variant",
        key: `${group.key}:${variant.key}`,
        label: variant.label,
        separate: sameGroup && !sameVariant,
      });
      for (const row of members) {
        used.add(row.id);
        groupSections.push({
          kind: "member",
          key: row.key,
          row: memberRow(row, sameGroup, sameVariant),
        });
      }
    }
    if (groupSections.length === 0) continue;
    sections.push({
      kind: "group",
      key: group.key,
      model: group.model,
      provider: group.provider,
      endpoint: group.endpoint,
    });
    sections.push(...groupSections);
  }

  const ungrouped = rows.filter((row) => !used.has(row.id));
  if (ungrouped.length > 0) {
    sections.push({
      kind: "group",
      key: "ungrouped",
      model: "Ungrouped",
      provider: "",
      endpoint: "",
    });
    for (const row of ungrouped) {
      sections.push({ kind: "member", key: row.key, row: memberRow(row, false, false) });
    }
  }
  return sections;
}

function memberRow(
  row: ConnectionRow,
  sameGroup: boolean,
  sameVariant: boolean,
): ConnectionRow {
  const badges: string[] = row.badges.filter((badge) => badge === "default");
  if (sameGroup) badges.push(sameVariant ? "same-cache" : "separate-cache");
  return {
    ...row,
    meta: `${typeLabel(row.type)} / ${row.meta}`,
    badges: badges.slice(0, 2),
  };
}
