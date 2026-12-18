import { defineStore } from 'pinia';
import { computed, reactive, ref } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { sync } from '@/sync';
import type { RecordDoc } from '@/sync';
import type {
  EntryInputStrict,
  EntryRecord,
  LorebookEntriesReorderRequestStrict,
  LorebookEntryUpdateRequestStrict,
} from '../contracts/wire.generated';
import { MAX_BULK, runBulk } from './collections-core';
import { sortLorebookEntries, uniqueIds } from './lorebook-core';
import type {
  LorebookBulkAction,
  LorebookBulkFailure,
  LorebookBulkProgress,
  LorebookBulkResult,
} from './lorebook-core';
import { isRecord, toUiError } from './helpers';
import { withStepUp } from './step-up';
import type { UiError } from './types';

// Per-book lorebook entries cache + CRUD + bulk commands. Entries are kept in
// canonical sort order (`position` asc then id); 404 deletes count as success;
// update conflicts surface the 409 error (with `current`) under errors[bookId].
// Bulk enable/disable/delete run client-side per-item loops (no server bulk).

function isNotFound(error: unknown): boolean {
  const ui = toUiError(error);
  return ui.status === 404 || ui.code === 'not_found';
}

export type LorebookEntryUpdateInput = Omit<
  LorebookEntryUpdateRequestStrict,
  'expected_revision'
> & { expected_revision?: number };

export const useLorebookStore = defineStore('lorebook', () => {
  const loading = reactive<Record<string, boolean>>({});
  const errors = reactive<Record<string, UiError | null>>({});
  const bulkProgress = ref<LorebookBulkProgress | null>(null);
  /** Books whose list was requested in this window (empty books stay loaded). */
  const loadedBooks = reactive(new Set<string>());

  const entryDocs = useObservable(sync.observeRecords<EntryRecord>('lorebook_entry'), {
    initialValue: [] as RecordDoc<EntryRecord>[],
    onError: (err: unknown) => {
      // Page-level load errors are surfaced through loadEntries; observe
      // failures are recorded on a sentinel key.
      errors._observe = toUiError(err);
    },
  });

  /** Sorted entries per book derived from the shared lorebook_entry records. */
  const entriesByBook = computed<Record<string, EntryRecord[]>>(() => {
    const grouped = new Map<string, EntryRecord[]>();
    for (const doc of entryDocs.value ?? []) {
      const entry = doc.data;
      if (!entry || typeof entry.book_id !== 'string') continue;
      const list = grouped.get(entry.book_id);
      if (list) list.push(entry);
      else grouped.set(entry.book_id, [entry]);
    }
    const out: Record<string, EntryRecord[]> = {};
    for (const [bookId, entries] of grouped) {
      out[bookId] = sortLorebookEntries(entries);
    }
    for (const bookId of loadedBooks) {
      if (!(bookId in out)) out[bookId] = [];
    }
    return out;
  });

  function getEntries(bookId: string): EntryRecord[] {
    return entriesByBook.value[bookId] ?? [];
  }

  function entryById(bookId: string, entryId: string): EntryRecord | undefined {
    return getEntries(bookId).find((entry) => entry.id === entryId);
  }

  function noteError(bookId: string, error: unknown): UiError {
    const ui = toUiError(error);
    errors[bookId] = ui;
    return ui;
  }

  /** List entries for a book (cached unless `force`). */
  async function loadEntries(
    bookId: string,
    force = false,
  ): Promise<EntryRecord[] | null> {
    if (!bookId) return null;
    if (!force && loadedBooks.has(bookId)) return getEntries(bookId);
    if (loading[bookId]) return getEntries(bookId);
    loading[bookId] = true;
    errors[bookId] = null;
    try {
      const items = await withStepUp(() => sync.library.lorebooks.entries.list(bookId));
      loadedBooks.add(bookId);
      return sortLorebookEntries(items);
    } catch (err) {
      noteError(bookId, err);
      return null;
    } finally {
      loading[bookId] = false;
    }
  }

  /** Create an entry (`{key, position?, spec}`); server echo is sorted in. */
  async function createEntry(
    bookId: string,
    body: EntryInputStrict,
  ): Promise<EntryRecord | null> {
    if (!bookId) return null;
    errors[bookId] = null;
    try {
      const entry = await withStepUp(() =>
        sync.library.lorebooks.entries.create(bookId, body),
      );
      if (!loadedBooks.has(bookId)) {
        // Keep the cache authoritative when not yet loaded.
        await loadEntries(bookId, true);
      }
      return entry;
    } catch (err) {
      noteError(bookId, err);
      return null;
    }
  }

  /**
   * Update an entry (PUT flat body with `expected_revision`; defaults to the
   * cached entry's revision). 409 stores the conflict error under
   * errors[bookId]; cache is left untouched.
   */
  async function updateEntry(
    bookId: string,
    entryId: string,
    body: LorebookEntryUpdateInput,
  ): Promise<EntryRecord | null> {
    if (!bookId) return null;
    const existing = entryById(bookId, entryId);
    const payload: LorebookEntryUpdateRequestStrict = {
      expected_revision: body.expected_revision ?? existing?.revision ?? 0,
    };
    if (body.key !== undefined) payload.key = body.key;
    if (body.position !== undefined) payload.position = body.position;
    if (body.spec !== undefined) payload.spec = body.spec;
    errors[bookId] = null;
    try {
      const entry = await withStepUp(() =>
        sync.library.lorebooks.entries.update(bookId, entryId, payload),
      );
      return entry;
    } catch (err) {
      noteError(bookId, err);
      return null;
    }
  }

  /**
   * Reorder entries with a complete id permutation and book revision CAS
   * (POST /lorebooks/{id}/entries/reorder). Returns the server-ordered entries;
   * conflicts/errors surface under errors[bookId].
   */
  async function reorderEntries(
    bookId: string,
    entryIds: string[],
    expectedRevision: number,
  ): Promise<EntryRecord[] | null> {
    if (!bookId) return null;
    const body: LorebookEntriesReorderRequestStrict = {
      entry_ids: [...entryIds],
      expected_revision: expectedRevision,
    };
    errors[bookId] = null;
    try {
      const entries = await withStepUp(() =>
        sync.library.lorebooks.entries.reorder(bookId, body),
      );
      return sortLorebookEntries(entries);
    } catch (err) {
      noteError(bookId, err);
      return null;
    }
  }

  /** Delete an entry; 404 counts as success and removes it from the cache. */
  async function deleteEntry(
    bookId: string,
    entryId: string,
    expectedRevision?: number,
  ): Promise<boolean> {
    if (!bookId) return false;
    const existing = entryById(bookId, entryId);
    const expected = expectedRevision ?? existing?.revision ?? 0;
    errors[bookId] = null;
    try {
      await withStepUp(() =>
        sync.library.lorebooks.entries.delete(bookId, entryId, {
          expected_revision: expected,
        }),
      );
      return true;
    } catch (err) {
      if (isNotFound(err)) {
        return true;
      }
      noteError(bookId, err);
      return false;
    }
  }

  function failureResult(
    bookId: string,
    action: LorebookBulkAction,
    total: number,
    ids: string[],
    error: UiError,
    overLimit = false,
  ): LorebookBulkResult {
    return {
      ok: false,
      bookId,
      action,
      total,
      succeeded: [],
      failures: ids.map((id) => ({ id, error })),
      overLimit,
    };
  }

  /**
   * Bulk enable/disable/delete with a hard cap of MAX_BULK (100), running
   * per-item CRUD serially (no server bulk routes). Partial failures are
   * returned in the result (and the updated cache reflects successes).
   */
  async function bulkEntries(
    bookId: string,
    action: LorebookBulkAction,
    ids: string[],
  ): Promise<LorebookBulkResult | null> {
    if (!bookId) return null;
    const unique = uniqueIds(ids);
    const total = unique.length;
    if (total > MAX_BULK) {
      const ui: UiError = {
        message: `Bulk actions are limited to ${MAX_BULK} items`,
        code: 'validation',
      };
      errors[bookId] = ui;
      return {
        ok: false,
        bookId,
        action,
        total,
        succeeded: [],
        failures: [],
        overLimit: true,
      };
    }
    if (total === 0) {
      return { ok: true, bookId, action, total: 0, succeeded: [], failures: [], overLimit: false };
    }
    errors[bookId] = null;
    bulkProgress.value = { bookId, action, done: 0, total, running: true };

    if (action === 'delete') {
      const runResult = await runBulk({
        ids: unique,
        limit: MAX_BULK,
        run: async (id) => {
          const existing = entryById(bookId, id);
          try {
            await withStepUp(() =>
              sync.library.lorebooks.entries.delete(bookId, id, {
                expected_revision: existing?.revision ?? 0,
              }),
            );
          } catch (err) {
            if (!isNotFound(err)) throw err;
          }
        },
        onProgress: (done, count) => {
          if (bulkProgress.value) {
            bulkProgress.value = { ...bulkProgress.value, done, total: count };
          }
        },
      });
      const succeededIds = [...runResult.succeeded];
      const failures: LorebookBulkFailure[] = runResult.failures.map((failure) => ({
        id: failure.id,
        error: failure.error,
      }));
      bulkProgress.value = {
        bookId,
        action,
        done: runResult.attempted,
        total,
        running: false,
      };
      return {
        ok: failures.length === 0,
        bookId,
        action,
        total,
        succeeded: succeededIds,
        failures,
        overLimit: false,
      };
    }

    // enable | disable: per-entry spec.enabled update with expected_revision.
    const enabled = action === 'enable';
    const runResult = await runBulk({
      ids: unique,
      limit: MAX_BULK,
      run: async (id) => {
        const existing = entryById(bookId, id);
        if (!existing) {
          throw { message: 'Entry is not loaded', code: 'not_found' } as UiError;
        }
        if (!isRecord(existing.spec)) {
          throw {
            message: 'Entry spec is not an object; cannot toggle enabled',
            code: 'validation',
          } as UiError;
        }
        const nextSpec = { ...existing.spec, enabled };
        await withStepUp(() =>
          sync.library.lorebooks.entries.update(bookId, id, {
            expected_revision: existing.revision,
            spec: nextSpec,
          }),
        );
      },
      onProgress: (done, count) => {
        if (bulkProgress.value) {
          bulkProgress.value = { ...bulkProgress.value, done, total: count };
        }
      },
    });
    const succeededIds = [...runResult.succeeded];
    const failures: LorebookBulkFailure[] = runResult.failures.map((failure) => ({
      id: failure.id,
      error: failure.error,
    }));
    bulkProgress.value = {
      bookId,
      action,
      done: runResult.attempted,
      total,
      running: false,
    };
    return {
      ok: failures.length === 0,
      bookId,
      action,
      total,
      succeeded: succeededIds,
      failures,
      overLimit: false,
    };
  }

  /** Mark cached list stale so the next loadEntries refetches. */
  function invalidate(bookId: string): void {
    loadedBooks.delete(bookId);
  }

  function clearError(bookId: string): void {
    errors[bookId] = null;
  }

  function clearBulkProgress(): void {
    bulkProgress.value = null;
  }

  return {
    // state
    entriesByBook,
    loading,
    errors,
    bulkProgress,
    // readers
    getEntries,
    entryById,
    // actions
    loadEntries,
    createEntry,
    updateEntry,
    reorderEntries,
    deleteEntry,
    bulkEntries,
    invalidate,
    clearError,
    clearBulkProgress,
  };
});

export type {
  LorebookBulkAction,
  LorebookBulkFailure,
  LorebookBulkProgress,
  LorebookBulkResult,
} from './lorebook-core';
