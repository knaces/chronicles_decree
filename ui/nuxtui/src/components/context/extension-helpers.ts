// Pure helpers for the read-only extension data viewer: defensive parsing of
// raw definition envelopes, grouping/sorting of `{ext_uid, namespace, entry}`
// records, generic definition-driven table columns/cells, and raw fallback
// envelopes. No store/DOM access.
import type { ExtensionRecordView } from '@/contracts/wire.generated';
import { prettyJson } from './context-helpers';

export interface ExtensionFieldDef {
  name: string;
  type?: string;
  label?: string;
}

export interface ExtensionNamespaceDef {
  name: string;
  label: string;
  fields: ExtensionFieldDef[];
  section?: string;
  description?: string;
  columns?: string[];
  /** How the State panel shows the records (see state-view.ts). */
  display?: unknown;
  schema?: unknown;
}

export interface ExtensionDefinition {
  extUid: string;
  title: string;
  name: string;
  description?: string;
  namespaces: ExtensionNamespaceDef[];
  /** Original server definition envelope (verbatim). */
  raw: unknown;
}

export interface ExtensionRecordGroup {
  key: string;
  extUid: string;
  namespace: string;
  records: ExtensionRecordView[];
}

export interface ExtensionColumn {
  key: string;
  label: string;
  type?: string;
}

export interface ExtensionTableRow {
  entry: string;
  revision: number;
  updated_at: number;
  cells: Record<string, string>;
  value: unknown;
}

export interface ExtensionRawRecord {
  ext_uid: string;
  namespace: string;
  entry: string;
  value: unknown;
  revision: number;
  created_at: number;
  updated_at: number;
}

export interface ExtensionGroupView {
  key: string;
  extUid: string;
  namespace: string;
  definition: ExtensionDefinition | null;
  namespaceDef: ExtensionNamespaceDef | null;
  columns: ExtensionColumn[];
  rows: ExtensionTableRow[];
  records: ExtensionRecordView[];
  mode: 'table' | 'raw';
  notice: string | null;
}

export const MISSING_DEFINITION_NOTICE =
  'Records from missing definitions are not injected into prompts.';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function parseField(raw: unknown): ExtensionFieldDef | null {
  if (!isPlainObject(raw)) return null;
  const name = readTrimmedString(raw.name);
  if (!name) return null;
  const field: ExtensionFieldDef = { name };
  const type = readTrimmedString(raw.type);
  if (type) field.type = type;
  const label = readTrimmedString(raw.label);
  if (label) field.label = label;
  return field;
}

function parseNamespace(raw: unknown): ExtensionNamespaceDef | null {
  if (!isPlainObject(raw)) return null;
  const name = readTrimmedString(raw.name);
  if (!name) return null;
  const fields: ExtensionFieldDef[] = [];
  const seenFields = new Set<string>();
  if (Array.isArray(raw.fields)) {
    for (const rawField of raw.fields) {
      const field = parseField(rawField);
      if (!field || seenFields.has(field.name)) continue;
      seenFields.add(field.name);
      fields.push(field);
    }
  }
  const namespaceDef: ExtensionNamespaceDef = {
    name,
    label: readTrimmedString(raw.label) || name,
    fields,
  };
  const section = readTrimmedString(raw.section);
  if (section) namespaceDef.section = section;
  const description = readTrimmedString(raw.description);
  if (description) namespaceDef.description = description;
  if (Array.isArray(raw.columns)) {
    const columns = raw.columns
      .map((column) => readTrimmedString(column))
      .filter((column) => column.length > 0);
    if (columns.length > 0) namespaceDef.columns = columns;
  }
  if (raw.display !== undefined) namespaceDef.display = raw.display;
  if (raw.schema !== undefined) namespaceDef.schema = raw.schema;
  return namespaceDef;
}

/**
 * Parse raw definition envelopes defensively: non-object entries and
 * definitions without a non-empty unique `ext_uid` are skipped; malformed
 * `namespaces`/`fields` become empty.
 */
export function parseExtensionDefinitions(
  rawDefinitions: readonly unknown[] | null | undefined,
): ExtensionDefinition[] {
  const out: ExtensionDefinition[] = [];
  if (!Array.isArray(rawDefinitions)) return out;
  const seen = new Set<string>();
  for (const raw of rawDefinitions) {
    if (!isPlainObject(raw)) continue;
    const extUid = readTrimmedString(raw.ext_uid);
    if (!extUid || seen.has(extUid)) continue;
    seen.add(extUid);
    const namespaces: ExtensionNamespaceDef[] = [];
    const seenNamespaces = new Set<string>();
    if (Array.isArray(raw.namespaces)) {
      for (const rawNamespace of raw.namespaces) {
        const namespaceDef = parseNamespace(rawNamespace);
        if (!namespaceDef || seenNamespaces.has(namespaceDef.name)) continue;
        seenNamespaces.add(namespaceDef.name);
        namespaces.push(namespaceDef);
      }
    }
    const name = readTrimmedString(raw.name) || extUid;
    const title = readTrimmedString(raw.title) || name;
    const definition: ExtensionDefinition = {
      extUid,
      title,
      name,
      namespaces,
      raw,
    };
    const description = readTrimmedString(raw.description);
    if (description) definition.description = description;
    out.push(definition);
  }
  return out;
}

/** Map definitions by `ext_uid` (first declaration wins, matching parse). */
export function definitionsByExtUid(
  definitions: readonly ExtensionDefinition[] | null | undefined,
): Map<string, ExtensionDefinition> {
  const map = new Map<string, ExtensionDefinition>();
  if (!Array.isArray(definitions)) return map;
  for (const definition of definitions) {
    if (!map.has(definition.extUid)) map.set(definition.extUid, definition);
  }
  return map;
}

export function definitionForExtUid(
  definitions: readonly ExtensionDefinition[] | null | undefined,
  extUid: string | null | undefined,
): ExtensionDefinition | null {
  if (!extUid) return null;
  return definitionsByExtUid(definitions).get(extUid) ?? null;
}

export function namespaceForDefinition(
  definition: ExtensionDefinition | null | undefined,
  namespaceName: string | null | undefined,
): ExtensionNamespaceDef | null {
  if (!definition || !namespaceName) return null;
  return definition.namespaces.find((entry) => entry.name === namespaceName) ?? null;
}

export function extensionDisplayTitle(
  definition: ExtensionDefinition | null | undefined,
  extUid: string,
): string {
  if (!definition) return extUid;
  if (definition.title.trim().length > 0) return definition.title;
  if (definition.name.trim().length > 0) return definition.name;
  return extUid;
}

function isRecordLike(raw: unknown): raw is ExtensionRecordView {
  return (
    isPlainObject(raw) &&
    typeof raw.ext_uid === 'string' &&
    typeof raw.namespace === 'string' &&
    typeof raw.entry === 'string'
  );
}

/** Group records by `(ext_uid, namespace)`, sorted by ext/namespace/entry. */
export function groupExtensionRecords(
  records: readonly ExtensionRecordView[] | null | undefined,
): ExtensionRecordGroup[] {
  const groups = new Map<string, ExtensionRecordGroup>();
  if (!Array.isArray(records)) return [];
  for (const record of records) {
    if (!isRecordLike(record)) continue;
    const key = `${record.ext_uid}\u0000${record.namespace}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, extUid: record.ext_uid, namespace: record.namespace, records: [] };
      groups.set(key, group);
    }
    group.records.push(record);
  }
  const out = [...groups.values()];
  for (const group of out) {
    group.records.sort(
      (a, b) => a.entry.localeCompare(b.entry) || (a.revision ?? 0) - (b.revision ?? 0),
    );
  }
  out.sort(
    (a, b) => a.extUid.localeCompare(b.extUid) || a.namespace.localeCompare(b.namespace),
  );
  return out;
}

// --- Columns + cells -------------------------------------------------------

export function humanizeFieldName(name: string): string {
  const spaced = name.replace(/[_-]+/g, ' ').trim();
  if (spaced.length === 0) return name;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Generic table columns from the definition namespace fields (empty -> []). */
export function extensionColumns(
  namespace: ExtensionNamespaceDef | null | undefined,
): ExtensionColumn[] {
  if (!namespace) return [];
  return namespace.fields.map((field) => {
    const column: ExtensionColumn = {
      key: field.name,
      label: field.label || humanizeFieldName(field.name),
    };
    if (field.type) column.type = field.type;
    return column;
  });
}

/** Safe table cell text: primitives as-is, objects/arrays compact JSON, missing dash. */
export function formatExtensionCell(value: unknown): string {
  if (value === undefined || value === null) return '-';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'bigint') return value.toString();
  try {
    const json = JSON.stringify(value);
    return json === undefined ? String(value) : json;
  } catch {
    return String(value);
  }
}

function readField(value: unknown, field: string): unknown {
  if (!isPlainObject(value)) return undefined;
  return field in value ? value[field] : undefined;
}

export function extensionTableRows(
  records: readonly ExtensionRecordView[],
  columns: readonly ExtensionColumn[],
): ExtensionTableRow[] {
  return records.map((record) => {
    const cells: Record<string, string> = {};
    for (const column of columns) {
      cells[column.key] = formatExtensionCell(readField(record.value, column.key));
    }
    return {
      entry: record.entry,
      revision: record.revision,
      updated_at: record.updated_at,
      cells,
      value: record.value,
    };
  });
}

// --- Raw fallback ----------------------------------------------------------

export function rawExtensionRecord(record: ExtensionRecordView): ExtensionRawRecord {
  return {
    ext_uid: record.ext_uid,
    namespace: record.namespace,
    entry: record.entry,
    value: record.value,
    revision: record.revision,
    created_at: record.created_at,
    updated_at: record.updated_at,
  };
}

export function extensionJson(value: unknown): string {
  return prettyJson(value);
}

export function extensionRecordJson(record: ExtensionRecordView): string {
  return extensionJson(rawExtensionRecord(record));
}

export function extensionValueJson(record: ExtensionRecordView): string {
  return extensionJson(record.value);
}

export function extensionDefinitionsJson(rawDefinitions: readonly unknown[] | null | undefined): string {
  return extensionJson(Array.isArray(rawDefinitions) ? rawDefinitions : []);
}

export function extensionRecordKey(record: ExtensionRecordView): string {
  return `${record.ext_uid}\u0000${record.namespace}\u0000${record.entry}`;
}

/**
 * Decide how one `(ext_uid, namespace)` group renders: table when the
 * definition declares fields and every value is an object; otherwise raw
 * fallback with an explicit notice for missing definition/namespace, no
 * columns, or non-object values. Trusted renderer override is looked up by the
 * caller before this decision.
 */
export function extensionGroupView(
  group: ExtensionRecordGroup,
  definitions: readonly ExtensionDefinition[] | null | undefined,
): ExtensionGroupView {
  const definition = definitionForExtUid(definitions, group.extUid);
  const namespaceDef = namespaceForDefinition(definition, group.namespace);
  const columns = extensionColumns(namespaceDef);
  const rows = extensionTableRows(group.records, columns);
  const allObjects =
    group.records.length > 0 && group.records.every((record) => isPlainObject(record.value));
  let mode: 'table' | 'raw' = 'raw';
  let notice: string | null = null;
  if (!definition) {
    notice = `No definition found for extension "${group.extUid}". ${MISSING_DEFINITION_NOTICE}`;
  } else if (!namespaceDef) {
    notice = `No definition found for namespace "${group.namespace}" in extension "${group.extUid}". ${MISSING_DEFINITION_NOTICE}`;
  } else if (columns.length === 0) {
    notice = `Namespace "${group.namespace}" declares no fields; showing raw records.`;
  } else if (!allObjects) {
    notice = `Records in namespace "${group.namespace}" are not object values; showing raw JSON.`;
  } else {
    mode = 'table';
  }
  return {
    key: group.key,
    extUid: group.extUid,
    namespace: group.namespace,
    definition,
    namespaceDef,
    columns,
    rows,
    records: group.records,
    mode,
    notice,
  };
}

/** Parse definitions + group records into per-group view models. */
export function extensionGroupViews(
  records: readonly ExtensionRecordView[] | null | undefined,
  rawDefinitions: readonly unknown[] | null | undefined,
): ExtensionGroupView[] {
  const definitions = parseExtensionDefinitions(rawDefinitions);
  return groupExtensionRecords(records).map((group) => extensionGroupView(group, definitions));
}
