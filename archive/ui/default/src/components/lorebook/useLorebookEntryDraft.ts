import { ref } from 'vue';
import type { Ref } from 'vue';
import { useLorebookStore } from '@/stores';
import type {
  ActionResult,
  CollectionDraft,
  CollectionEntity,
  LorebookEntryUpdateInput,
  UiError,
} from '@/stores';
import type { EntryInputStrict, EntryRecord } from '@/contracts/wire.generated';
import { deepEqualJson, isPlainObject } from '../collections/collection-helpers';
import {
  createDefaultLoreSpec,
  isEntryConflictError,
  specRecord,
  validateLoreEntryDraft,
} from './lorebook-helpers';

// Entry editor draft controller backed by useLorebookStore over the real
// EntryRecord { key, position, spec } shape. Keeps the CollectionEditorShell
// contract (dirty/saving/savedAt/error/conflict/value) while all persistence,
// revision CAS conflicts (409 with current), and cache updates go through the
// lorebook store actions.

function clone<T>(value: T): T {
  if (value === undefined || value === null) return value;
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

function setIn(target: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  const parts = path.split('.');
  const root: Record<string, unknown> = { ...target };
  let cursor = root;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i] as string;
    const next = cursor[key];
    cursor[key] = isPlainObject(next) ? { ...next } : {};
    cursor = cursor[key] as Record<string, unknown>;
  }
  const last = parts[parts.length - 1] as string;
  if (value === undefined) delete cursor[last];
  else cursor[last] = clone(value);
  return root;
}

function draftValueFromRecord(record: EntryRecord): Record<string, unknown> {
  const value: Record<string, unknown> = {
    key: record.key,
    spec: specRecord(clone(record.spec)),
  };
  if (typeof record.position === 'number') value.position = record.position;
  return value;
}

function asEntryRecord(current: unknown): EntryRecord | null {
  if (!isPlainObject(current)) return null;
  if (typeof current.id !== 'string' || current.id.length === 0) return null;
  if (typeof current.key !== 'string') return null;
  return clone(current) as unknown as EntryRecord;
}

export interface LorebookEntryDraftBackend {
  entryById: (bookId: string, entryId: string) => EntryRecord | undefined;
  loadEntries: (bookId: string, force?: boolean) => Promise<unknown>;
  getError: (bookId: string) => UiError | null | undefined;
  createEntry: (bookId: string, body: EntryInputStrict) => Promise<EntryRecord | null>;
  updateEntry: (
    bookId: string,
    entryId: string,
    body: LorebookEntryUpdateInput,
  ) => Promise<EntryRecord | null>;
}

function profileEntryBackend(): LorebookEntryDraftBackend {
  const lorebook = useLorebookStore();
  return {
    entryById: (bookId, entryId) => lorebook.entryById(bookId, entryId),
    loadEntries: (bookId, force) => lorebook.loadEntries(bookId, force),
    getError: (bookId) => lorebook.errors[bookId],
    createEntry: (bookId, body) => lorebook.createEntry(bookId, body),
    updateEntry: (bookId, entryId, body) => lorebook.updateEntry(bookId, entryId, body),
  };
}

function storeError(backend: LorebookEntryDraftBackend, bookId: string, fallback: string): UiError {
  return backend.getError(bookId) ?? { message: fallback, code: 'error' };
}

export interface EntryDraftSyncOptions {
  /** When true, adopt the server `enabled` flag from spec into a dirty value. */
  enabledChanged?: boolean;
}

export interface EntryDraftApi {
  draft: Ref<CollectionDraft | null>;
  beginEdit: (bookId: string, entryId: string) => boolean;
  startCreate: (options?: { position?: number }) => void;
  setField: (path: string, value: unknown) => void;
  discard: () => void;
  save: (bookId: string) => Promise<ActionResult<EntryRecord>>;
  reload: (bookId: string) => Promise<boolean>;
  overwrite: (bookId: string) => Promise<ActionResult<EntryRecord>>;
  /** Keep a draft aligned with a changed cached entry (row toggle/bulk/cache refresh). */
  syncFromCache: (entry: EntryRecord | null, options?: EntryDraftSyncOptions) => void;
}

export function useLorebookEntryDraft(
  backend?: LorebookEntryDraftBackend,
): EntryDraftApi {
  const store = backend ?? profileEntryBackend();
  const draft = ref<CollectionDraft | null>(null);
  let baselineRecord: EntryRecord | null = null;
  let newBaselineValue: Record<string, unknown> | null = null;
  let generation = 0;

  function adoptEntry(entry: EntryRecord, savedAt: number | null = null): void {
    generation += 1;
    baselineRecord = clone(entry);
    newBaselineValue = null;
    draft.value = {
      entityId: entry.id,
      baseline: clone(entry) as unknown as CollectionEntity,
      value: draftValueFromRecord(entry),
      dirty: false,
      saving: false,
      savedAt,
      editSeq: 0,
      error: null,
      conflict: null,
    };
  }

  function currentBaselineValue(): Record<string, unknown> {
    if (baselineRecord) return draftValueFromRecord(baselineRecord);
    return newBaselineValue ?? {};
  }

  function recomputeDirty(): void {
    const current = draft.value;
    if (!current) return;
    current.dirty = !deepEqualJson(current.value, currentBaselineValue());
  }

  function beginEdit(bookId: string, entryId: string): boolean {
    const entry = store.entryById(bookId, entryId);
    if (!entry) return false;
    adoptEntry(entry);
    return true;
  }

  function startCreate(options: { position?: number } = {}): void {
    generation += 1;
    baselineRecord = null;
    const value: Record<string, unknown> = { key: '', spec: createDefaultLoreSpec() };
    if (
      typeof options.position === 'number' &&
      Number.isFinite(options.position) &&
      options.position >= 0
    ) {
      value.position = Math.trunc(options.position);
    }
    newBaselineValue = clone(value);
    draft.value = {
      entityId: null,
      baseline: null,
      value,
      dirty: false,
      saving: false,
      savedAt: null,
      editSeq: 0,
      error: null,
      conflict: null,
    };
  }

  function setField(path: string, value: unknown): void {
    const current = draft.value;
    if (!current) return;
    draft.value = {
      ...current,
      value: setIn(current.value, path, value),
      editSeq: current.editSeq + 1,
      error: null,
    };
    recomputeDirty();
  }

  function discard(): void {
    generation += 1;
    baselineRecord = null;
    newBaselineValue = null;
    draft.value = null;
  }

  function applySaveSuccess(saved: EntryRecord, editSeqAtStart: number): void {
    const current = draft.value;
    if (!current) return;
    const editedDuring = current.editSeq !== editSeqAtStart;
    const echoValue = draftValueFromRecord(saved);
    baselineRecord = clone(saved);
    newBaselineValue = null;
    draft.value = {
      ...current,
      entityId: saved.id,
      baseline: clone(saved) as unknown as CollectionEntity,
      value: editedDuring ? current.value : echoValue,
      dirty: editedDuring ? !deepEqualJson(current.value, echoValue) : false,
      saving: false,
      savedAt: Date.now(),
      error: null,
      conflict: null,
    };
  }

  function markCleanNoop(): void {
    const latest = draft.value;
    if (!latest) return;
    const echo = baselineRecord ? draftValueFromRecord(baselineRecord) : latest.value;
    draft.value = {
      ...latest,
      value: deepEqualJson(latest.value, echo) ? echo : latest.value,
      saving: false,
      dirty: !deepEqualJson(latest.value, echo),
      savedAt: Date.now(),
      error: null,
      conflict: null,
    };
  }

  async function save(bookId: string): Promise<ActionResult<EntryRecord>> {
    const current = draft.value;
    if (!current) return { ok: false, reason: 'No entry draft to save' };
    if (current.saving) return { ok: false, reason: 'Save already in flight' };
    if (!bookId) return { ok: false, reason: 'No lorebook selected' };
    if (current.entityId !== null && !current.dirty && baselineRecord) {
      return { ok: true, value: clone(baselineRecord) };
    }
    const issues = validateLoreEntryDraft(current.value);
    if (issues.length > 0) {
      const error: UiError = {
        message: issues[0]?.message ?? 'Fix validation issues before saving',
        code: 'validation',
      };
      return { ok: false, error };
    }
    const gen = generation;
    const editSeqAtStart = current.editSeq;
    draft.value = { ...current, saving: true, error: null };

    if (current.entityId === null) {
      const spec = isPlainObject(current.value.spec) ? current.value.spec : {};
      const body: EntryInputStrict = {
        key: (typeof current.value.key === 'string' ? current.value.key : '').trim(),
        spec,
      };
      if (typeof current.value.position === 'number' && Number.isFinite(current.value.position)) {
        body.position = Math.trunc(current.value.position);
      }
      const created = await store.createEntry(bookId, body);
      if (gen !== generation) return { ok: false, reason: 'Draft changed during save' };
      if (!created) {
        const ui = storeError(store, bookId, 'Could not create entry');
        const latest = draft.value;
        if (latest) draft.value = { ...latest, saving: false, error: ui };
        return { ok: false, error: ui };
      }
      applySaveSuccess(created, editSeqAtStart);
      return { ok: true, value: created };
    }

    const entryId = current.entityId;
    if (!baselineRecord) {
      const ui: UiError = { message: 'Entry baseline is missing; reload the entry', code: 'not_found' };
      const latest = draft.value;
      if (latest) draft.value = { ...latest, saving: false, error: ui };
      return { ok: false, error: ui };
    }
    const baselineValue = draftValueFromRecord(baselineRecord);
    const body: LorebookEntryUpdateInput = { expected_revision: baselineRecord.revision };
    let changed = false;
    const nextKey = (typeof current.value.key === 'string' ? current.value.key : '').trim();
    if (nextKey !== baselineRecord.key) {
      body.key = nextKey;
      changed = true;
    }
    if (
      typeof current.value.position === 'number' &&
      Number.isFinite(current.value.position) &&
      Math.trunc(current.value.position) !== baselineRecord.position
    ) {
      body.position = Math.trunc(current.value.position);
      changed = true;
    }
    const nextSpec = isPlainObject(current.value.spec) ? current.value.spec : {};
    if (!deepEqualJson(nextSpec, specRecord(baselineValue.spec))) {
      body.spec = nextSpec;
      changed = true;
    }
    if (!changed) {
      markCleanNoop();
      return { ok: true, value: clone(baselineRecord) };
    }
    const saved = await store.updateEntry(bookId, entryId, body);
    if (gen !== generation) return { ok: false, reason: 'Draft changed during save' };
    if (!saved) {
      const ui = storeError(store, bookId, 'Could not save entry');
      const latest = draft.value;
      if (latest) {
        if (isEntryConflictError(ui)) {
          draft.value = {
            ...latest,
            saving: false,
            dirty: true,
            error: ui,
            conflict: { current: asEntryRecord(ui.current) as unknown as CollectionEntity | null },
          };
        } else {
          draft.value = { ...latest, saving: false, error: ui };
        }
      }
      return { ok: false, error: ui };
    }
    applySaveSuccess(saved, editSeqAtStart);
    return { ok: true, value: saved };
  }

  async function reload(bookId: string): Promise<boolean> {
    const current = draft.value;
    const entryId = current?.entityId ?? null;
    if (!current || !entryId) return false;
    const conflictCurrent = asEntryRecord(current.conflict?.current);
    const loaded = await store.loadEntries(bookId, true);
    let entry: EntryRecord | null = loaded ? store.entryById(bookId, entryId) ?? null : null;
    if (!entry && conflictCurrent) entry = conflictCurrent;
    if (!entry) {
      const ui: UiError = store.getError(bookId) ?? {
        message: 'The entry no longer exists on the server',
        code: 'not_found',
      };
      const latest = draft.value;
      if (latest) draft.value = { ...latest, saving: false, error: ui, conflict: null };
      return false;
    }
    adoptEntry(entry);
    return true;
  }

  async function overwrite(bookId: string): Promise<ActionResult<EntryRecord>> {
    const current = draft.value;
    const entryId = current?.entityId ?? null;
    if (!current || !entryId) return { ok: false, reason: 'No entry draft to overwrite' };
    let serverCurrent = asEntryRecord(current.conflict?.current);
    if (!serverCurrent) {
      await store.loadEntries(bookId, true);
      const cached = store.entryById(bookId, entryId);
      if (cached) serverCurrent = clone(cached);
    }
    if (!serverCurrent) {
      const ui: UiError = store.getError(bookId) ?? {
        message: 'No server version is available to overwrite',
        code: 'conflict',
      };
      const latest = draft.value;
      if (latest) draft.value = { ...latest, saving: false, error: ui };
      return { ok: false, error: ui };
    }
    baselineRecord = clone(serverCurrent);
    newBaselineValue = null;
    const latest = draft.value ?? current;
    draft.value = {
      ...latest,
      baseline: clone(serverCurrent) as unknown as CollectionEntity,
      conflict: null,
      error: null,
      dirty: !deepEqualJson(latest.value, draftValueFromRecord(serverCurrent)),
    };
    return save(bookId);
  }

  function syncFromCache(entry: EntryRecord | null, options: EntryDraftSyncOptions = {}): void {
    const current = draft.value;
    if (!current || !entry || current.entityId !== entry.id || current.saving) return;
    const nextBaseline = clone(entry);
    baselineRecord = nextBaseline;
    newBaselineValue = null;
    const baselineValue = draftValueFromRecord(nextBaseline);
    if (!current.dirty) {
      draft.value = {
        ...current,
        baseline: nextBaseline as unknown as CollectionEntity,
        value: baselineValue,
        dirty: false,
        error: null,
        conflict: null,
      };
      return;
    }
    let nextValue = current.value;
    if (options.enabledChanged) {
      const echoSpec = specRecord(entry.spec);
      const nextSpec = clone(specRecord(current.value.spec));
      if (typeof echoSpec.enabled === 'boolean') nextSpec.enabled = echoSpec.enabled;
      else delete nextSpec.enabled;
      nextValue = { ...current.value, spec: nextSpec };
    }
    draft.value = {
      ...current,
      baseline: nextBaseline as unknown as CollectionEntity,
      value: nextValue,
      dirty: !deepEqualJson(nextValue, baselineValue),
    };
  }

  return {
    draft,
    beginEdit,
    startCreate,
    setField,
    discard,
    save,
    reload,
    overwrite,
    syncFromCache,
  };
}
