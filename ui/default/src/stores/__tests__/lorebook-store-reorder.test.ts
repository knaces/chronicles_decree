import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { Subject } from 'rxjs';
import type { RecordDoc } from '@/sync';
import type { EntryRecord } from '../../contracts/wire.generated';

const mocks = vi.hoisted(() => ({
  entryDocs$: undefined as unknown as Subject<RecordDoc<EntryRecord>[]>,
  reorder: vi.fn(),
}));

vi.mock('@/sync', async () => {
  const { Subject, of } = await import('rxjs');
  const entryDocs$ = new Subject<RecordDoc<EntryRecord>[]>();
  mocks.entryDocs$ = entryDocs$;
  const status = {
    state: 'authenticated',
    capabilities: null,
    authStatus: null,
    account: null,
    authMode: 'single',
    hasAccounts: true,
    setupAllowed: false,
    needsSetup: false,
    error: null,
    online: true,
    updatedAt: 1,
  };
  const sync = {
    status$: of(status),
    observeRecords: (kind: string) =>
      kind === 'lorebook_entry' ? entryDocs$.asObservable() : new Subject().asObservable(),
    library: {
      lorebooks: {
        entries: {
          list: vi.fn(),
          create: vi.fn(),
          update: vi.fn(),
          delete: vi.fn(),
          reorder: mocks.reorder,
        },
      },
    },
  };
  return { sync };
});

import { useLorebookStore } from '../lorebook';

function makeEntry(id: string, position: number, revision = 1): EntryRecord {
  return {
    id,
    book_id: 'b1',
    key: id,
    position,
    spec: { enabled: true, description: `entry ${id}` },
    revision,
    created_at: 1,
    updated_at: 1,
  };
}

function emitEntries(entries: EntryRecord[]): void {
  mocks.entryDocs$.next(
    entries.map((entry) => ({
      kind: 'lorebook_entry',
      id: entry.id,
      data: entry,
      updatedAt: 1,
    })),
  );
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.resetAllMocks();
});

describe('lorebook store entry reorder', () => {
  it('sends the complete permutation with book revision CAS and returns sorted entries', async () => {
    const store = useLorebookStore();
    emitEntries([makeEntry('a', 0), makeEntry('b', 1)]);
    expect(store.getEntries('b1').map((entry) => entry.id)).toEqual(['a', 'b']);

    const reordered = [makeEntry('b', 0, 2), makeEntry('a', 1, 2)];
    mocks.reorder.mockResolvedValueOnce([reordered[1], reordered[0]]);
    const result = await store.reorderEntries('b1', ['b', 'a'], 5);
    expect(mocks.reorder).toHaveBeenCalledWith('b1', {
      entry_ids: ['b', 'a'],
      expected_revision: 5,
    });
    expect(result?.map((entry) => entry.id)).toEqual(['b', 'a']);
    expect(store.errors.b1).toBeNull();

    emitEntries(reordered);
    expect(store.getEntries('b1').map((entry) => entry.id)).toEqual(['b', 'a']);
  });

  it('surfaces conflict errors under the book key and returns null', async () => {
    const store = useLorebookStore();
    emitEntries([makeEntry('a', 0), makeEntry('b', 1)]);
    mocks.reorder.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'lorebook revision conflict',
      current: { id: 'b1', revision: 6 },
    });
    const result = await store.reorderEntries('b1', ['b', 'a'], 5);
    expect(result).toBeNull();
    expect(store.errors.b1).toMatchObject({
      status: 409,
      code: 'conflict',
      message: 'lorebook revision conflict',
    });
    expect(store.getEntries('b1').map((entry) => entry.id)).toEqual(['a', 'b']);
  });
});
