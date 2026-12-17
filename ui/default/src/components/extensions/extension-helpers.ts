import type { JsonObject, JsonValue } from '@/contracts/common';
import type {
  ExtensionDefinitionView,
  ExtensionNamespaceDef,
  ExtensionRecord,
} from '@/stores';

// Pure extension-viewer helpers: normalized definition-driven columns,
// fallback key inference when definitions/namespaces are missing, field value
// reads, and display formatting for the generic table/raw viewer. Records are
// the server `ExtensionRecordView` shape `{ext_uid, namespace, entry, value,
// revision, created_at, updated_at}` with numeric ms timestamps.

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
  value: JsonValue;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function recordValue(record: ExtensionRecord): JsonValue {
  return record.value as JsonValue;
}

export function humanizeFieldName(name: string): string {
  const spaced = name.replace(/[_-]+/g, ' ').trim();
  if (spaced.length === 0) return name;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function extensionDisplayTitle(
  definition: ExtensionDefinitionView | null,
  extUid: string,
): string {
  if (!definition) return extUid;
  const title = definition.title;
  if (typeof title === 'string' && title.trim().length > 0) return title;
  const name = definition.name;
  if (typeof name === 'string' && name.trim().length > 0) return name;
  return extUid;
}

export function namespaceDefinition(
  definition: ExtensionDefinitionView | null,
  namespaceName: string | null | undefined,
): ExtensionNamespaceDef | null {
  if (!definition || !namespaceName || !Array.isArray(definition.namespaces)) return null;
  return definition.namespaces.find((entry) => entry.name === namespaceName) ?? null;
}

interface FieldDef {
  name?: string;
  label?: string;
  type?: string;
}

function readFields(namespace: ExtensionNamespaceDef | null): FieldDef[] {
  if (!namespace) return [];
  const raw = (namespace as Record<string, unknown>).fields;
  if (!Array.isArray(raw)) return [];
  const out: FieldDef[] = [];
  for (const entry of raw) {
    if (!isPlainObject(entry)) continue;
    const field: FieldDef = {};
    if (typeof entry.name === 'string') field.name = entry.name;
    if (typeof entry.label === 'string') field.label = entry.label;
    if (typeof entry.type === 'string') field.type = entry.type;
    out.push(field);
  }
  return out;
}

function readColumns(namespace: ExtensionNamespaceDef | null): string[] {
  if (!namespace) return [];
  const raw = (namespace as Record<string, unknown>).columns;
  if (!Array.isArray(raw)) return [];
  return raw.filter((key): key is string => typeof key === 'string' && key.length > 0);
}

function fieldLabelMap(fields: readonly FieldDef[]): Map<string, FieldDef> {
  const map = new Map<string, FieldDef>();
  for (const field of fields) {
    if (field.name) map.set(field.name, field);
  }
  return map;
}

function inferKeys(records: readonly ExtensionRecord[]): string[] {
  const keys = new Set<string>();
  for (const record of records) {
    if (!isPlainObject(record.value)) continue;
    for (const key of Object.keys(record.value)) keys.add(key);
  }
  return [...keys].sort();
}

/**
 * Columns for the generic table: namespace.columns first (labels from fields),
 * then declared fields, then keys inferred from record object values.
 */
export function extensionColumns(
  definition: ExtensionDefinitionView | null,
  namespace: ExtensionNamespaceDef | null,
  records: readonly ExtensionRecord[],
): ExtensionColumn[] {
  const fields = readFields(namespace);
  const byName = fieldLabelMap(fields);
  const columns: ExtensionColumn[] = [];
  const seen = new Set<string>();

  const declaredColumns = readColumns(namespace);
  if (declaredColumns.length > 0) {
    for (const key of declaredColumns) {
      if (seen.has(key)) continue;
      seen.add(key);
      const field = byName.get(key);
      const column: ExtensionColumn = { key, label: field?.label ?? humanizeFieldName(key) };
      if (field?.type) column.type = field.type;
      columns.push(column);
    }
    return columns;
  }

  if (fields.length > 0) {
    for (const field of fields) {
      if (!field.name || seen.has(field.name)) continue;
      seen.add(field.name);
      const column: ExtensionColumn = {
        key: field.name,
        label: field.label ?? humanizeFieldName(field.name),
      };
      if (field.type) column.type = field.type;
      columns.push(column);
    }
    return columns;
  }

  // Missing definition/schema: fall back to keys seen across object records.
  void definition;
  for (const key of inferKeys(records)) {
    if (seen.has(key)) continue;
    seen.add(key);
    columns.push({ key, label: humanizeFieldName(key) });
  }
  return columns;
}

/** Read a field value: exact key first, then dotted path through objects. */
export function readFieldValue(value: JsonValue, path: string): JsonValue | undefined {
  if (!path) return undefined;
  if (isPlainObject(value) && path in value) {
    return value[path] as JsonValue;
  }
  let current: unknown = value;
  for (const part of path.split('.')) {
    if (Array.isArray(current)) {
      const index = Number(part);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) return undefined;
      current = current[index];
    } else if (isPlainObject(current) && part in current) {
      current = current[part];
    } else {
      return undefined;
    }
  }
  return current as JsonValue | undefined;
}

export function formatExtensionValue(value: JsonValue | undefined): string {
  if (value === undefined) return '';
  if (value === null) return '--';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Flat rows for the generic value table (cells pre-formatted by column key). */
export function extensionTableRows(
  records: readonly ExtensionRecord[],
  columns: readonly ExtensionColumn[],
): ExtensionTableRow[] {
  return records.map((record) => {
    const value = recordValue(record);
    const cells: Record<string, string> = {};
    for (const column of columns) {
      cells[column.key] = formatExtensionValue(readFieldValue(value, column.key));
    }
    return {
      entry: record.entry,
      revision: record.revision,
      updated_at: record.updated_at,
      cells,
      value,
    };
  });
}

export function extensionRawJson(value: JsonValue): string {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

export function extensionRecordFor(
  records: readonly ExtensionRecord[],
  entry: string | null | undefined,
): ExtensionRecord | null {
  if (!entry) return null;
  return records.find((record) => record.entry === entry) ?? null;
}

/** True when records exist for a namespace but no definition declares it. */
export function isUndefinedNamespace(
  definition: ExtensionDefinitionView | null,
  namespaceName: string | null | undefined,
  records: readonly ExtensionRecord[],
): boolean {
  if (!namespaceName) return false;
  if (namespaceDefinition(definition, namespaceName)) return false;
  return records.some((record) => record.namespace === namespaceName);
}

export interface ExtensionValueRecord {
  ext_uid: string;
  namespace: string;
  entry: string;
  value: JsonValue;
  revision: number;
  created_at: number;
  updated_at: number;
}

/** Raw JSON envelope for the raw-mode viewer of one record. */
export function rawExtensionRecord(record: ExtensionRecord): ExtensionValueRecord {
  return {
    ext_uid: record.ext_uid,
    namespace: record.namespace,
    entry: record.entry,
    value: recordValue(record),
    revision: record.revision,
    created_at: record.created_at,
    updated_at: record.updated_at,
  };
}

export function asValueObject(value: JsonValue): JsonObject | null {
  return isPlainObject(value) ? (value as JsonObject) : null;
}
