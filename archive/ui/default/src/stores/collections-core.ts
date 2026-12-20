import type { UiError, CollectionEntity } from './types';
export type { CollectionEntity } from './types';
import {
  cloneValue,
  deleteByPath,
  entityLabel,
  getByPath,
  isRecord,
  jsonEqual,
  setByPath,
  toUiError,
} from './helpers';

// Pure collection workspace draft model, filtering/sorting, and bulk runner.

export const COLLECTION_KINDS = [
  'universes',
  'characters',
  'lorebooks',
  'promptbook',
  'quickReplies',
  'connections',
  'apis',
  'secrets',
  // Settings-group workspaces are owned by useSettingsStore; the state slots
  // remain valid collection kinds so workspace state stays uniform.
  'imagesDefaults',
  'scroll',
  'queue',
  'roles',
  'defaults',
  'guided',
  'shared',
  'users',
  'backups',
] as const;
export type CollectionKind = (typeof COLLECTION_KINDS)[number];

export interface CollectionSort {
  key: string;
  dir: 'asc' | 'desc';
}

export interface CollectionFilters {
  [key: string]: string | undefined;
}

export interface CollectionFilterInput {
  search: string;
  filters: CollectionFilters;
  sort: CollectionSort | null;
}

export interface CollectionConflict {
  current: CollectionEntity | null;
}

export interface CollectionDraft {
  entityId: string | null;
  baseline: CollectionEntity | null;
  value: Record<string, unknown>;
  dirty: boolean;
  saving: boolean;
  savedAt: number | null;
  /** Increments on every edit; compared across a save to keep edits made during save. */
  editSeq: number;
  error: UiError | null;
  conflict: CollectionConflict | null;
}

export interface DirtyDraftSummary {
  kind: CollectionKind;
  entityId: string | null;
  isNew: boolean;
  label: string;
  dirty: boolean;
  saving: boolean;
}

export interface CollectionWorkspaceState {
  kind: CollectionKind;
  search: string;
  filters: CollectionFilters;
  sort: CollectionSort | null;
  selectedId: string | null;
  creating: boolean;
  selection: string[];
  draft: CollectionDraft | null;
  loading: boolean;
  loaded: boolean;
  error: UiError | null;
  /** Extra list query (e.g. shared folder scope). */
  query: Record<string, string> | null;
}

/** Keys that are server-owned or computed; stripped from create bodies and diffs. */
const READONLY_KEYS = new Set([
  'id',
  'created_at',
  'updated_at',
  'created_by',
  'version',
  'fingerprint',
  'revision',
  'display_name',
  'home',
  'book_id',
]);

export function createWorkspaceState(kind: CollectionKind): CollectionWorkspaceState {
  return {
    kind,
    search: '',
    filters: {},
    sort: null,
    selectedId: null,
    creating: false,
    selection: [],
    draft: null,
    loading: false,
    loaded: false,
    error: null,
    query: null,
  };
}

/** Drop server-owned keys before sending a create body. */
export function stripReadonly(value: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (READONLY_KEYS.has(key)) continue;
    if (entry === undefined) continue;
    out[key] = cloneValue(entry);
  }
  return out;
}

/**
 * Compute an update patch: writable keys whose value differs from the baseline.
 * Keys removed from the draft are sent as null (clear/delete semantics).
 */
export function diffPatch(
  value: Record<string, unknown>,
  baseline: Record<string, unknown> | null,
): Record<string, unknown> {
  const base = baseline ?? {};
  const keys = new Set([...Object.keys(value), ...Object.keys(base)]);
  const patch: Record<string, unknown> = {};
  for (const key of keys) {
    if (READONLY_KEYS.has(key)) continue;
    const next = value[key];
    const prev = base[key];
    if (next === undefined && prev === undefined) continue;
    if (!jsonEqual(next, prev)) {
      patch[key] = next === undefined ? null : cloneValue(next);
    }
  }
  return patch;
}

export function isDraftDirty(
  value: Record<string, unknown>,
  baseline: Record<string, unknown> | null,
): boolean {
  return !jsonEqual(value, baseline ?? {});
}

export function createDraft(
  entityId: string | null,
  baseline: CollectionEntity | null,
  initialValues?: Record<string, unknown>,
): CollectionDraft {
  let value: Record<string, unknown>;
  let baselineValue: Record<string, unknown> | null;
  if (baseline) {
    value = cloneValue(baseline) as Record<string, unknown>;
    baselineValue = cloneValue(baseline) as Record<string, unknown>;
  } else {
    value = cloneValue(initialValues ?? {});
    baselineValue = cloneValue(initialValues ?? {});
  }
  return {
    entityId,
    baseline: baselineValue ? (baselineValue as CollectionEntity) : null,
    value,
    dirty: false,
    saving: false,
    savedAt: null,
    editSeq: 0,
    error: null,
    conflict: null,
  };
}

function withDirty(draft: CollectionDraft, value: Record<string, unknown>): CollectionDraft {
  const baselineObj = draft.baseline as Record<string, unknown> | null;
  return {
    ...draft,
    value,
    dirty: draft.entityId === null ? !jsonEqual(value, baselineObj ?? {}) : isDraftDirty(value, baselineObj),
    editSeq: draft.editSeq + 1,
    error: null,
  };
}

export function applyDraftPatch(
  draft: CollectionDraft,
  patch: Record<string, unknown>,
): CollectionDraft {
  const value: Record<string, unknown> = { ...draft.value };
  for (const [key, entry] of Object.entries(patch)) {
    if (READONLY_KEYS.has(key)) continue;
    if (entry === undefined) delete value[key];
    else value[key] = cloneValue(entry);
  }
  return withDirty(draft, value);
}

export function applyDraftField(
  draft: CollectionDraft,
  path: string,
  value: unknown,
): CollectionDraft {
  const next = setByPath(draft.value, path, cloneValue(value));
  return withDirty(draft, next);
}

export function resetDraftField(draft: CollectionDraft, path: string): CollectionDraft {
  const baseline = (draft.baseline as Record<string, unknown> | null) ?? null;
  const baseValue = baseline ? getByPath(baseline, path) : undefined;
  const next =
    baseValue === undefined
      ? deleteByPath(draft.value, path)
      : setByPath(draft.value, path, cloneValue(baseValue));
  return withDirty(draft, next);
}

/**
 * Adopt a save success: baseline always becomes the server echo; clean drafts
 * adopt the echo value; edits made during save keep the user's value and stay
 * dirty relative to the new baseline.
 */
export function applySaveSuccess(
  draft: CollectionDraft,
  saved: CollectionEntity,
  editSeqAtStart: number,
  savedAt: number,
): CollectionDraft {
  const echo = cloneValue(saved) as Record<string, unknown>;
  const editedDuringSave = draft.editSeq !== editSeqAtStart;
  const value = editedDuringSave ? draft.value : cloneValue(saved) as Record<string, unknown>;
  return {
    ...draft,
    entityId: saved.id,
    baseline: cloneValue(saved) as CollectionEntity,
    value,
    dirty: editedDuringSave ? !jsonEqual(value, echo) : false,
    saving: false,
    savedAt,
    error: null,
    conflict: null,
  };
}

export function applySaveConflict(
  draft: CollectionDraft,
  error: unknown,
  current: CollectionEntity | null,
): CollectionDraft {
  return {
    ...draft,
    saving: false,
    error: toUiError(error),
    conflict: { current },
  };
}

export function applySaveError(draft: CollectionDraft, error: unknown): CollectionDraft {
  return {
    ...draft,
    saving: false,
    error: toUiError(error),
  };
}

/** Adopt the current server entity on Reload (discard local edits). */
export function applyReloadFromCurrent(
  draft: CollectionDraft,
  current: CollectionEntity,
): CollectionDraft {
  const value = cloneValue(current) as Record<string, unknown>;
  return {
    ...draft,
    entityId: current.id,
    baseline: cloneValue(current) as CollectionEntity,
    value,
    dirty: false,
    saving: false,
    savedAt: null,
    error: null,
    conflict: null,
  };
}

/** Overwrite: rebase the dirty draft onto the current server token before saving. */
export function rebaseDraftOnCurrent(
  draft: CollectionDraft,
  current: CollectionEntity,
): CollectionDraft {
  return {
    ...draft,
    baseline: cloneValue(current) as CollectionEntity,
    dirty: isDraftDirty(draft.value, current as Record<string, unknown>),
    conflict: null,
    error: null,
  };
}

export function draftSummary(
  kind: CollectionKind,
  draft: CollectionDraft,
): DirtyDraftSummary {
  const label =
    draft.entityId === null
      ? `New ${kind.replace(/s$/, '')}`
      : entityLabel((draft.value as CollectionEntity) ?? draft.baseline);
  return {
    kind,
    entityId: draft.entityId,
    isNew: draft.entityId === null,
    label,
    dirty: draft.dirty,
    saving: draft.saving,
  };
}

// --- Filtering / sorting ----------------------------------------------------

function searchableText(entity: CollectionEntity): string {
  const parts: string[] = [];
  for (const key of [
    'name',
    'display_name',
    'title',
    'description',
    'username',
    'shortcut',
    'category',
    'filename',
    'note',
    'kind',
    'section',
    'model',
    'protocol',
  ]) {
    const value = entity[key];
    if (typeof value === 'string') parts.push(value);
  }
  if (Array.isArray(entity.tags)) {
    for (const tag of entity.tags) if (typeof tag === 'string') parts.push(tag);
  }
  if (typeof entity.id === 'string') parts.push(entity.id);
  return parts.join(' ').toLowerCase();
}

function matchesFilters(entity: CollectionEntity, filters: CollectionFilters): boolean {
  for (const [key, raw] of Object.entries(filters)) {
    if (raw === undefined || raw === null || raw === '') continue;
    const needle = String(raw).toLowerCase();
    if (key === 'tag' || key === 'tags') {
      const tags = Array.isArray(entity.tags) ? entity.tags : [];
      if (!tags.some((tag) => String(tag).toLowerCase() === needle)) return false;
      continue;
    }
    const value = entity[key];
    if (Array.isArray(value)) {
      if (!value.some((entry) => String(entry).toLowerCase() === needle)) return false;
    } else if (typeof value === 'boolean') {
      if (String(value) !== needle) return false;
    } else if (value === undefined || value === null) {
      return false;
    } else if (String(value).toLowerCase() !== needle) {
      return false;
    }
  }
  return true;
}

function compareValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === undefined || a === null) return 1;
  if (b === undefined || b === null) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  return String(a).localeCompare(String(b), undefined, { sensitivity: 'base' });
}

/**
 * Filter (search text + filter chips) and sort collection entities.
 * Selection is stored separately so selected ids survive filter changes.
 */
export function filterEntities(
  entities: readonly CollectionEntity[],
  input: CollectionFilterInput,
): CollectionEntity[] {
  const needle = input.search.trim().toLowerCase();
  let out = entities.filter((entity) => {
    if (needle && !searchableText(entity).includes(needle)) return false;
    return matchesFilters(entity, input.filters);
  });
  if (input.sort) {
    const { key, dir } = input.sort;
    const factor = dir === 'desc' ? -1 : 1;
    out = [...out].sort((a, b) => {
      const av = getByPath(a, key);
      const bv = getByPath(b, key);
      // Missing values always sort last regardless of direction.
      if (av === undefined || av === null) return bv === undefined || bv === null ? 0 : 1;
      if (bv === undefined || bv === null) return -1;
      const cmp = compareValues(av, bv);
      if (cmp !== 0) return cmp * factor;
      return compareValues(a.id, b.id);
    });
  }
  return out;
}

export function hiddenSelectedCount(
  selection: readonly string[],
  visible: readonly CollectionEntity[],
): number {
  const visibleIds = new Set(visible.map((entity) => entity.id));
  return selection.filter((id) => !visibleIds.has(id)).length;
}

// --- Bulk runner ------------------------------------------------------------

export const MAX_BULK = 100;

export interface BulkFailure {
  id: string;
  error: UiError;
}

export interface BulkRunResult {
  attempted: number;
  succeeded: string[];
  failures: BulkFailure[];
  /** True when the input exceeded the cap and nothing ran. */
  overLimit: boolean;
  total: number;
}

/**
 * Run a serial bulk operation with a hard cap and progress callback. Partial
 * failures are collected and kept; remaining ids still run.
 */
export async function runBulk(input: {
  ids: readonly string[];
  limit?: number;
  run: (id: string) => Promise<unknown>;
  onProgress?: (done: number, total: number) => void;
}): Promise<BulkRunResult> {
  const limit = input.limit ?? MAX_BULK;
  const ids = [...new Set(input.ids)];
  const total = ids.length;
  if (total > limit) {
    return { attempted: 0, succeeded: [], failures: [], overLimit: true, total };
  }
  const succeeded: string[] = [];
  const failures: BulkFailure[] = [];
  let done = 0;
  for (const id of ids) {
    try {
      await input.run(id);
      succeeded.push(id);
    } catch (err) {
      failures.push({ id, error: toUiError(err) });
    }
    done++;
    input.onProgress?.(done, total);
  }
  return { attempted: done, succeeded, failures, overLimit: false, total };
}

/** Readonly helper: pick an entity's writable fields (UI field lists use this). */
export function writableFields(value: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (READONLY_KEYS.has(key)) continue;
    out[key] = entry;
  }
  return out;
}

export function asEntity(value: unknown): CollectionEntity | null {
  if (!isRecord(value)) return null;
  if (typeof value.id === 'string' && value.id.length > 0) return value as CollectionEntity;
  // Some server DTOs (secrets, shared files, backups) are keyed by `name`.
  if (typeof value.name === 'string' && value.name.length > 0) {
    return { ...value, id: value.name } as CollectionEntity;
  }
  return null;
}
