// Navigator projections for the connections collection (ui-collections-guided.md
// 6.2). Pure: no React, no fetch, no writer. One row shape per kind, with the
// exact meta line and badge set 6.2 specifies, plus the filtering/sorting the
// three panels share.
//
// Heights: secrets 56, APIs 56, connections 60, cache headers 60. The base
// `CollectionRow` owns the 56px row and the check/kebab affordances; a
// connection row is 60px because it carries the default star, so the panel
// renders it with its own slot height while reusing the base row where the
// contract fits.

import type { API, Connection, ConnectionType, SecretInfo } from "../../../api/entities";
import type { EntryKey } from "../../../collections/types";
import { selectionKey } from "../../../collections/keys";

export type PanelKind = "secret" | "api" | "connection";

/** Row heights per 6.2; a panel's own header height lives with the panel. */
export const ROW_HEIGHT: Readonly<Record<PanelKind, 56 | 60>> = {
  secret: 56,
  api: 56,
  connection: 60,
};

/** Cache group and variant headers share the connection row height. */
export const CACHE_HEADER_HEIGHT = 60;

/** The three create rows, pinned at the top of their panel and never filtered. */
export const NEW_SELECTION = {
  secret: "secret:new",
  api: "api:new",
  connection: "connection:new",
} as const satisfies Record<PanelKind, EntryKey>;

/** Typed selection key for one row (`connection:3`, `secret:alpha`, `api:2`). */
export function rowKey(kind: "secret", name: string): EntryKey;
export function rowKey(kind: "api" | "connection", id: number): EntryKey;
export function rowKey(kind: PanelKind, id: string | number): EntryKey {
  return kind === "secret"
    ? selectionKey("secret", String(id))
    : selectionKey(kind, Number(id));
}

/** True when a key is one of the three create rows. */
export function isCreateKey(key: string): boolean {
  return (
    key === NEW_SELECTION.secret ||
    key === NEW_SELECTION.api ||
    key === NEW_SELECTION.connection
  );
}

/** The typed kind of a selection key, or null for an unparseable/foreign key. */
export function selectionKind(key: string | null): PanelKind | null {
  if (key === null) return null;
  const index = key.indexOf(":");
  if (index <= 0) return null;
  const kind = key.slice(0, index);
  return kind === "secret" || kind === "api" || kind === "connection" ? kind : null;
}

/** The id segment of a selection key (a name for secrets). */
export function selectionId(key: string): string {
  return key.slice(key.lastIndexOf(":") + 1);
}

/** The 6.2 display label of one connection type (`image_textgen` -> `image textgen`). */
export function typeLabel(type: ConnectionType | string): string {
  return String(type).replace(/_/g, " ");
}

// ------------------------------------------------------------------- rows ---

export interface SecretRow {
  key: string;
  name: string;
  account: string;
  meta: string;
}

export interface ApiRow {
  key: string;
  id: number;
  title: string;
  meta: string;
}

export interface ConnectionRow {
  key: string;
  id: number;
  title: string;
  meta: string;
  type: ConnectionType;
  badges: string[];
}

/** The API picker label: `name / protocol #id` (Lit `apiLabel`). */
export function apiLabel(api: API | undefined, fallbackId?: number): string {
  if (!api) return fallbackId === undefined ? "api" : `api #${fallbackId}`;
  return `${api.name || api.protocol} / ${api.protocol} #${api.id}`;
}

/** Secrets: name; meta `account / in use / write-only`. */
export function secretRow(secret: SecretInfo, inUse: boolean): SecretRow {
  return {
    key: rowKey("secret", secret.name),
    name: secret.name,
    account: secret.account,
    meta: `${secret.account || "no account"} / ${inUse ? "in use" : "write-only"}`,
  };
}

/** APIs: name (or `<protocol> API`); meta `protocol / #id / endpoint / N connections`. */
export function apiRow(api: API, connectionCount: number): ApiRow {
  return {
    key: rowKey("api", api.id),
    id: api.id,
    title: api.name || `${api.protocol} API`,
    meta: `${api.protocol} / #${api.id} / ${api.connection || "configured endpoint"} / ${connectionCount} connection(s)`,
  };
}

export interface ConnectionRowOptions {
  /** `apiLabel` of the row's API. */
  api: string;
  /** True when the connection is the stored profile default of any role. */
  isDefault: boolean;
  /** The default role labels, for the star tooltip. */
  defaultRoles?: readonly string[];
}

/** Connections: name; meta `API label / model`; type + `default` badges. */
export function connectionRow(
  connection: Connection,
  options: ConnectionRowOptions,
): ConnectionRow {
  const badges = [typeLabel(connection.type)];
  if (options.isDefault) badges.push("default");
  return {
    key: rowKey("connection", connection.id),
    id: connection.id,
    title: connection.name,
    meta: `${options.api} / ${connection.config?.model || "no model"}`,
    type: connection.type,
    badges,
  };
}

/** Default-role labels joined for the star's tooltip (`profile defaults: ...`). */
export function defaultsTitle(roles: readonly string[]): string {
  return roles.length > 0 ? `profile defaults: ${roles.join(", ")}` : "set profile default";
}

// -------------------------------------------------------------- filtering ---

function matches(query: string, ...parts: Array<string | number | undefined | null>): boolean {
  if (query === "") return true;
  return parts.some((part) => String(part ?? "").toLowerCase().includes(query));
}

export function filterSecretRows(rows: readonly SecretRow[], rawQuery: string): SecretRow[] {
  const query = rawQuery.trim().toLowerCase();
  return rows.filter((row) => matches(query, row.name, row.account));
}

export function filterApiRows(rows: readonly ApiRow[], rawQuery: string): ApiRow[] {
  const query = rawQuery.trim().toLowerCase();
  return rows.filter((row) => matches(query, row.title, row.meta));
}

export function filterConnectionRows(
  rows: readonly ConnectionRow[],
  rawQuery: string,
  typeFilter: string,
): ConnectionRow[] {
  const query = rawQuery.trim().toLowerCase();
  return rows.filter(
    (row) => (typeFilter === "" || row.type === typeFilter) && matches(query, row.title, row.meta, row.type),
  );
}

// ----------------------------------------------------------------- sorting ---

export interface RowSort {
  id: string;
  label: string;
}

export const SECRET_SORTS: readonly RowSort[] = [
  { id: "name", label: "Name" },
  { id: "account", label: "Account" },
];

export const API_SORTS: readonly RowSort[] = [
  { id: "name", label: "Name" },
  { id: "protocol", label: "Protocol" },
];

export const CONNECTION_SORTS: readonly RowSort[] = [
  { id: "name", label: "Name" },
  { id: "type", label: "Type" },
];

function compare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: "base" });
}

export function sortSecretRows(rows: readonly SecretRow[], sortId: string): SecretRow[] {
  return [...rows].sort((a, b) =>
    sortId === "account" ? compare(a.account, b.account) || compare(a.name, b.name) : compare(a.name, b.name),
  );
}

export function sortApiRows(rows: readonly ApiRow[], sortId: string): ApiRow[] {
  return [...rows].sort((a, b) =>
    sortId === "protocol" ? compare(a.meta, b.meta) || compare(a.title, b.title) : compare(a.title, b.title),
  );
}

export function sortConnectionRows(
  rows: readonly ConnectionRow[],
  sortId: string,
): ConnectionRow[] {
  return [...rows].sort((a, b) =>
    sortId === "type" ? compare(a.type, b.type) || compare(a.title, b.title) : compare(a.title, b.title),
  );
}

/** True when a filter (query or type) is active, for the filter-empty state. */
export function filterActive(query: string, typeFilter = ""): boolean {
  return query.trim() !== "" || typeFilter !== "";
}

