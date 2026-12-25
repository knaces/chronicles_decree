import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { BehaviorSubject } from 'rxjs';

const mocks = vi.hoisted(() => ({
  status$: null as unknown as BehaviorSubject<unknown>,
  subjects: {} as Record<string, BehaviorSubject<unknown[]>>,
  universesList: vi.fn(),
  charactersList: vi.fn(),
  promptbookList: vi.fn(),
  lorebooksList: vi.fn(),
  quickRepliesList: vi.fn(),
}));

vi.mock('@/sync', async () => {
  const { BOOTING_SYNC_STATUS } = await import('@/sync/worker-rpc');
  const { BehaviorSubject, of } = await import('rxjs');
  mocks.status$ = new BehaviorSubject<unknown>({ state: 'authenticated', account: null });
  return {
    BOOTING_SYNC_STATUS,
    sync: {
      status$: mocks.status$,
      observeRecords: (kind: string) => mocks.subjects[kind]?.asObservable() ?? of([]),
      library: {
        universes: { list: mocks.universesList },
        characters: { list: mocks.charactersList },
        promptbook: { list: mocks.promptbookList },
        lorebooks: { list: mocks.lorebooksList },
        quickReplies: { list: mocks.quickRepliesList },
      },
    },
  };
});

import { useCollectionsStore } from '../collections';

function doc(kind: string, id: string, data: unknown) {
  return { kind, id, data, updatedAt: 1 };
}

function fixture(id: string, label: string, extra: Record<string, unknown> = {}) {
  return { id, display_name: label, name: id, revision: 1, tags: [], ...extra };
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.resetAllMocks();
  mocks.status$.next({ state: 'authenticated', account: null });
  mocks.subjects = {
    universe: new BehaviorSubject<unknown[]>([]),
    character: new BehaviorSubject<unknown[]>([]),
    promptbook: new BehaviorSubject<unknown[]>([]),
    lorebook: new BehaviorSubject<unknown[]>([]),
    quick_reply: new BehaviorSubject<unknown[]>([]),
  };
});

describe('collections store record mirrors', () => {
  it('drives all five catalog arrays from sync.observeRecords emissions', async () => {
    const collections = useCollectionsStore();
    mocks.subjects.universe!.next([
      doc('universe', 'u2', fixture('u2', 'Zeta world')),
      doc('universe', 'u1', fixture('u1', 'Alpha world')),
    ]);
    mocks.subjects.character!.next([
      doc('character', 'c1', fixture('c1', 'Mara Vell')),
    ]);
    mocks.subjects.promptbook!.next([
      doc('promptbook', 'pb1', fixture('pb1', 'director')),
    ]);
    mocks.subjects.lorebook!.next([
      doc('lorebook', 'lb1', fixture('lb1', 'Lore')),
    ]);
    mocks.subjects.quick_reply!.next([
      doc('quick_reply', 'q2', fixture('q2', 'Second', { position: 1 })),
      doc('quick_reply', 'q1', fixture('q1', 'First', { position: 0 })),
    ]);
    await nextTick();

    expect(collections.universes.map((item) => item.id)).toEqual(['u1', 'u2']);
    expect(collections.characters.map((item) => item.id)).toEqual(['c1']);
    expect(collections.promptbookEntries.map((item) => item.id)).toEqual(['pb1']);
    expect(collections.lorebooks.map((item) => item.id)).toEqual(['lb1']);
    expect(collections.quickReplies.map((item) => item.id)).toEqual(['q1', 'q2']);
    // Mirrors update the arrays without marking the catalog as loaded.
    expect(collections.loaded.universes).toBe(false);
  });

  it('is loaded only once the listed rows are visible, and never copies the response', async () => {
    const row = doc('universe', 'u1', fixture('u1', 'Alpha'));
    // The worker has committed the row, but the live query has not reported it.
    mocks.universesList.mockImplementationOnce(async () => {
      mocks.subjects.universe = new BehaviorSubject<unknown[]>([row]);
      return [fixture('response-only', 'Response')];
    });
    const collections = useCollectionsStore();
    await collections.ensureLoaded('universes');
    expect(collections.loaded.universes).toBe(true);
    expect(collections.universes.map((item) => item.id)).toEqual(['u1']);
  });

  it('loads again after the worker wiped the mirror with the session', async () => {
    mocks.universesList.mockResolvedValue([]);
    const collections = useCollectionsStore();
    await collections.ensureLoaded('universes');
    mocks.status$.next({ state: 'booting', account: null });
    mocks.status$.next({ state: 'authenticated', account: null });
    expect(collections.loaded.universes).toBe(true);
    mocks.status$.next({ state: 'anonymous', account: null });
    expect(collections.loaded.universes).toBe(false);
  });

  it('surfaces per-kind mirror errors and clears them with clearError', async () => {
    const collections = useCollectionsStore();
    mocks.subjects.universe!.error(new Error('mirror offline'));
    await nextTick();
    expect(collections.errors.universes?.message).toBe('mirror offline');
    expect(collections.errors.characters).toBeNull();
    collections.clearError('universes');
    expect(collections.errors.universes).toBeNull();
  });
});
