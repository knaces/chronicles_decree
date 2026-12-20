import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { BehaviorSubject } from 'rxjs';

const mocks = vi.hoisted(() => ({
  subjects: {} as Record<string, BehaviorSubject<unknown[]>>,
  universesList: vi.fn(),
  charactersList: vi.fn(),
  promptbookList: vi.fn(),
  lorebooksList: vi.fn(),
  quickRepliesList: vi.fn(),
}));

vi.mock('@/sync', async () => {
  const { BOOTING_SYNC_STATUS } = await import('@/sync/worker-rpc');
  const { of } = await import('rxjs');
  return {
    BOOTING_SYNC_STATUS,
    sync: {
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

  it('keeps list snapshots immediate and then reconciles with later mirror emissions', async () => {
    const card = (id: string, label: string, revision = 1) => ({
      id,
      display_name: label,
      name: id,
      revision,
      created_at: 1,
      created_by: 'admin',
      created_date: '2026-01-01',
      data: {},
      fingerprint: 'fp',
      tags: [],
      updated_at: 1,
      version: '1.0',
    });
    mocks.universesList.mockResolvedValueOnce([card('u1', 'Alpha')]);
    const collections = useCollectionsStore();
    await collections.ensureLoaded('universes');
    expect(collections.universes.map((item) => item.id)).toEqual(['u1']);
    expect(collections.loaded.universes).toBe(true);
    expect(mocks.universesList).toHaveBeenCalledTimes(1);

    mocks.subjects.universe!.next([
      doc('universe', 'u1', card('u1', 'Alpha Renamed', 2)),
      doc('universe', 'u2', card('u2', 'Beta', 1)),
    ]);
    await nextTick();
    expect(collections.universes.map((item) => item.id)).toEqual(['u1', 'u2']);
    expect((collections.universes[0] as { revision: number }).revision).toBe(2);
    expect(mocks.universesList).toHaveBeenCalledTimes(1);

    // Refreshing still forces a list fetch (authoritative snapshot).
    mocks.universesList.mockResolvedValueOnce([card('u2', 'Beta', 1)]);
    await collections.refresh('universes');
    expect(collections.universes.map((item) => item.id)).toEqual(['u2']);
    expect(mocks.universesList).toHaveBeenCalledTimes(2);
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
