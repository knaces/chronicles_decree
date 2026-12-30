import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { BehaviorSubject } from 'rxjs';
import type {
  Book,
  Card,
  EntryRecord,
  PromptbookEntry,
  QuickReply,
  Sheet,
} from '@/contracts/wire.generated';

const mocks = vi.hoisted(() => ({
  entries$: null as null | BehaviorSubject<unknown[]>,
  jobs$: null as null | BehaviorSubject<unknown[]>,
  uiState$: null as null | BehaviorSubject<unknown[]>,
  library: {
    universes: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    characters: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    lorebooks: {
      list: vi.fn(),
      get: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      entries: {
        list: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
        reorder: vi.fn(),
      },
    },
    promptbook: { list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    quickReplies: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), reorder: vi.fn() },
    bundles: {
      exportBundle: vi.fn(),
      exportArchive: vi.fn(),
      importBundle: vi.fn(),
      importArchive: vi.fn(),
    },
    templates: { list: vi.fn(), import: vi.fn() },
    sillyTavern: { preview: vi.fn(), import: vi.fn() },
  },
  media: {
    assetBytesUrl: vi.fn(
      (kind: 'characters' | 'universes', id: string, assetId: string) =>
        `/${kind}/${encodeURIComponent(id)}/media/${encodeURIComponent(assetId)}/bytes`,
    ),
    list: vi.fn(),
    upload: vi.fn(),
    uploadRaw: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  characterImage: vi.fn(),
  universeImage: vi.fn(),
}));

vi.mock('@/sync', async () => {
  const { BOOTING_SYNC_STATUS } = await import('@/sync/worker-rpc');
  const { of } = await import('rxjs');
  const { createMirrorMock } = await import('./mirror-mock');
  const mirror = createMirrorMock();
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
  return {
    BOOTING_SYNC_STATUS,
    sync: {
      status$: of(status),
      auth: { stepUp: vi.fn(async () => ({ step_up: true })) },
      observeRecords: (kind: string) =>
        kind === 'lorebook_entry' ? mocks.entries$!.asObservable() : mirror.observeRecords(kind),
      observeJobs: () => mocks.jobs$!.asObservable(),
      observeUiState: () => mocks.uiState$!.asObservable(),
      observeOutbox: () => of([]),
      observeUiStateHydrated: () => of(true),
      characterImage: (...args: unknown[]) => mocks.characterImage(...args),
      universeImage: (...args: unknown[]) => mocks.universeImage(...args),
      library: mirror.library(mocks.library),
      media: mocks.media,
    },
  };
});

import { sortEntryRecords, useLibraryStore } from '../library';
import { useCollectionsStore } from '../collections';

function card(revision = 1, name = 'The Ember Tavern'): Card {
  return {
    created_at: 1,
    created_by: 'admin',
    created_date: '2026-01-01',
    data: {},
    display_name: name,
    fingerprint: 'fp-u1',
    id: 'u1',
    name: `20260101_${name}`,
    revision,
    tags: [],
    updated_at: 1,
    version: '1.0',
  };
}

function sheet(revision = 1, name = 'Mara Vell'): Sheet {
  return {
    created_at: 1,
    created_by: 'admin',
    created_date: '2026-01-01',
    data: {
      description: { description: 'desc' },
    },
    display_name: name,
    fingerprint: 'fp-ch1',
    id: 'ch1',
    name: `20260101_${name}`,
    persona: false,
    revision,
    tags: [],
    updated_at: 1,
    version: '1.0',
  };
}

function book(revision = 1, id = 'b1'): Book {
  return {
    created_at: 1,
    created_by: 'admin',
    created_date: '2026-01-01',
    display_name: 'Lore',
    home: 'user',
    id,
    name: 'lore',
    revision,
    tags: [],
    note: '',
    updated_at: 1,
    version: '1.0',
  };
}

function promptbook(revision = 1, id = 'pb1'): PromptbookEntry {
  return {
    created_at: 1,
    created_by: 'admin',
    display_name: 'Director',
    fingerprint: 'fp-pb1',
    id,
    name: 'director',
    placement: 'instruction',
    revision,
    scope: [],
    tags: [],
    note: '',
    text: 'text',
    updated_at: 1,
    version: '1.0',
  };
}

function quickReply(id = 'q1', position = 0, revision = 1): QuickReply {
  return {
    category: 'actions',
    scope: [],
    created_at: 1,
    created_by: 'admin',
    display_name: `Quick ${id}`,
    id,
    name: id,
    position,
    revision,
    shortcut: `/${id}`,
    tags: [],
    text: 'text',
    updated_at: 1,
    version: '1.0',
  };
}

function entry(
  id: string,
  bookId: string,
  position: number,
  key: string,
  revision = 1,
): EntryRecord {
  return {
    book_id: bookId,
    created_at: 1,
    id,
    key,
    position,
    revision,
    spec: {},
    updated_at: 1,
  };
}

function record(data: EntryRecord) {
  return { kind: 'lorebook_entry', id: data.id, data, updatedAt: 1 };
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.resetAllMocks();
  mocks.entries$ = new BehaviorSubject<unknown[]>([]);
  mocks.jobs$ = new BehaviorSubject<unknown[]>([]);
  mocks.uiState$ = new BehaviorSubject<unknown[]>([]);
  mocks.media.assetBytesUrl.mockImplementation(
    (kind: 'characters' | 'universes', id: string, assetId: string) =>
      `/${kind}/${encodeURIComponent(id)}/media/${encodeURIComponent(assetId)}/bytes`,
  );
});

describe('library store mutations and CAS conflicts', () => {
  it('creates, updates, and deletes universes/characters/promptbook/quick replies through the facade', async () => {
    const store = useLibraryStore();

    const universe = card();
    mocks.library.universes.create.mockResolvedValueOnce(universe);
    await expect(store.createUniverse({ name: 'u', data: {} })).resolves.toEqual(universe);
    expect(mocks.library.universes.create).toHaveBeenCalledWith({ name: 'u', data: {} });

    const universeUpdate = {
      expected_revision: 2,
      name: 'u',
      data: {},
    };
    mocks.library.universes.update.mockResolvedValueOnce(card(3));
    await expect(store.updateUniverse('u1', universeUpdate)).resolves.toEqual(card(3));
    expect(mocks.library.universes.update).toHaveBeenCalledWith('u1', universeUpdate);

    mocks.library.universes.delete.mockResolvedValueOnce({});
    await expect(store.deleteUniverse('u1', 3)).resolves.toBe(true);
    expect(mocks.library.universes.delete).toHaveBeenCalledWith('u1', { expected_revision: 3 });

    const character = sheet();
    mocks.library.characters.create.mockResolvedValueOnce(character);
    await expect(
      store.createCharacter({
        name: 'ch',
        data: {
          description: { description: 'desc' },
        },
      }),
    ).resolves.toEqual(character);

    const characterUpdate = {
      expected_revision: 4,
      name: 'ch',
      data: {
        description: { description: 'desc' },
      },
    };
    mocks.library.characters.update.mockResolvedValueOnce(sheet(5));
    await expect(store.updateCharacter('ch1', characterUpdate)).resolves.toEqual(sheet(5));
    expect(mocks.library.characters.update).toHaveBeenCalledWith('ch1', characterUpdate);

    mocks.library.characters.delete.mockResolvedValueOnce({});
    await expect(store.deleteCharacter('ch1', 5)).resolves.toBe(true);
    expect(mocks.library.characters.delete).toHaveBeenCalledWith('ch1', { expected_revision: 5 });

    const promptbookEntry = promptbook();
    mocks.library.promptbook.create.mockResolvedValueOnce(promptbookEntry);
    const promptbookInput = { name: 'entry', placement: 'instruction', text: 'hi' };
    await expect(store.createPromptbookEntry(promptbookInput)).resolves.toEqual(promptbookEntry);
    expect(mocks.library.promptbook.create).toHaveBeenCalledWith(promptbookInput);

    const promptbookUpdate = {
      expected_revision: 2,
      name: 'entry',
      placement: 'post',
      text: 'bye',
    };
    mocks.library.promptbook.update.mockResolvedValueOnce(promptbook(3));
    await expect(store.updatePromptbookEntry('pb1', promptbookUpdate)).resolves.toEqual(
      promptbook(3),
    );
    expect(mocks.library.promptbook.update).toHaveBeenCalledWith('pb1', promptbookUpdate);

    mocks.library.promptbook.delete.mockResolvedValueOnce({});
    await expect(store.deletePromptbookEntry('pb1', 3)).resolves.toBe(true);
    expect(mocks.library.promptbook.delete).toHaveBeenCalledWith('pb1', { expected_revision: 3 });

    const reply = quickReply();
    const replyInput = { name: 'q1', text: 'hello' };
    mocks.library.quickReplies.create.mockResolvedValueOnce(reply);
    await expect(store.createQuickReply(replyInput)).resolves.toEqual(reply);
    expect(mocks.library.quickReplies.create).toHaveBeenCalledWith(replyInput);

    const replyUpdate = {
      expected_revision: 2,
      name: 'q1',
      text: 'hello again',
    };
    mocks.library.quickReplies.update.mockResolvedValueOnce(quickReply('q1', 0, 3));
    await expect(store.updateQuickReply('q1', replyUpdate)).resolves.toEqual(quickReply('q1', 0, 3));
    expect(mocks.library.quickReplies.update).toHaveBeenCalledWith('q1', replyUpdate);

    mocks.library.quickReplies.delete.mockResolvedValueOnce({});
    await expect(store.deleteQuickReply('q1', 3)).resolves.toBe(true);
    expect(mocks.library.quickReplies.delete).toHaveBeenCalledWith('q1', { expected_revision: 3 });

    expect(store.error).toBeNull();
    expect(store.conflict).toBeNull();
  });

  it('captures 409 conflict with current inline and clears on the next success', async () => {
    const store = useLibraryStore();
    const current = card(4, 'Server copy');
    mocks.library.universes.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'revision mismatch',
      current,
    });
    const update = { expected_revision: 1, name: 'u', data: {} };
    await expect(store.updateUniverse('u1', update)).resolves.toBeNull();
    expect(store.error).toMatchObject({
      status: 409,
      code: 'conflict',
      message: 'revision mismatch',
    });
    expect(store.conflict).toEqual({
      kind: 'universe',
      action: 'update',
      id: 'u1',
      message: 'revision mismatch',
      code: 'conflict',
      current,
    });

    mocks.library.universes.delete.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'referenced',
      current: { references: ['chat:1'] },
    });
    await expect(store.deleteUniverse('u1', 4)).resolves.toBe(false);
    expect(store.conflict).toMatchObject({
      kind: 'universe',
      action: 'delete',
      id: 'u1',
      current: { references: ['chat:1'] },
    });

    store.clearError();
    expect(store.error).toBeNull();
    expect(store.conflict).toBeNull();

    mocks.library.universes.update.mockResolvedValueOnce(card(2));
    await expect(store.updateUniverse('u1', update)).resolves.toEqual(card(2));
    expect(store.error).toBeNull();
    expect(store.conflict).toBeNull();
  });

  it('captures non-conflict errors inline without setting conflict', async () => {
    const store = useLibraryStore();
    mocks.library.characters.update.mockRejectedValueOnce({
      status: 422,
      code: 'validation',
      message: 'name is required',
    });
    await expect(
      store.updateCharacter('ch1', {
        expected_revision: 1,
        name: '',
        data: {
          description: { description: '' },
        },
      }),
    ).resolves.toBeNull();
    expect(store.error).toMatchObject({ status: 422, code: 'validation', message: 'name is required' });
    expect(store.conflict).toBeNull();
  });

  it('reorders lorebook entries and quick replies through the facade', async () => {
    const store = useLibraryStore();
    const reordered = [entry('e2', 'b1', 0, 'b'), entry('e1', 'b1', 1, 'a')];
    mocks.library.lorebooks.entries.reorder.mockResolvedValueOnce([...reordered].reverse());
    const reorderBody = { entry_ids: ['e2', 'e1'], expected_revision: 3 };
    await expect(store.reorderLorebookEntries('b1', reorderBody)).resolves.toEqual(reordered);
    expect(mocks.library.lorebooks.entries.reorder).toHaveBeenCalledWith('b1', reorderBody);

    mocks.library.lorebooks.entries.reorder.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'book changed',
      current: book(4),
    });
    await expect(store.reorderLorebookEntries('b1', reorderBody)).resolves.toBeNull();
    expect(store.conflict).toMatchObject({
      kind: 'lorebook_entry',
      action: 'reorder',
      bookId: 'b1',
      current: book(4),
    });

    const replies = [quickReply('q2', 0), quickReply('q1', 1)];
    mocks.library.quickReplies.reorder.mockResolvedValueOnce(replies);
    await expect(store.reorderQuickReplies({ ids: ['q2', 'q1'] })).resolves.toEqual(replies);
    expect(mocks.library.quickReplies.reorder).toHaveBeenCalledWith({ ids: ['q2', 'q1'] });
    expect(store.error).toBeNull();
  });

  it('loads lorebook books/entries and creates/updates/deletes entries with CAS pass-through', async () => {
    const store = useLibraryStore();
    const detail = { lorebook: book(2), entries: [entry('e1', 'b1', 0, 'key', 2)] };
    mocks.library.lorebooks.get.mockResolvedValueOnce(detail);
    await expect(store.loadLorebook('b1')).resolves.toEqual(detail);
    expect(mocks.library.lorebooks.get).toHaveBeenCalledWith('b1');

    mocks.library.lorebooks.entries.list.mockResolvedValueOnce([
      entry('e2', 'b1', 1, 'b'),
      entry('e1', 'b1', 0, 'a'),
    ]);
    await expect(store.loadLorebookEntries('b1')).resolves.toEqual([
      entry('e1', 'b1', 0, 'a'),
      entry('e2', 'b1', 1, 'b'),
    ]);
    expect(mocks.library.lorebooks.entries.list).toHaveBeenCalledWith('b1');

    const bookInput = { name: 'lore' };
    mocks.library.lorebooks.create.mockResolvedValueOnce(book());
    await expect(store.createLorebook(bookInput)).resolves.toEqual(book());
    expect(mocks.library.lorebooks.create).toHaveBeenCalledWith(bookInput);

    const bookUpdate = { expected_revision: 2, name: 'lore-2' };
    mocks.library.lorebooks.update.mockResolvedValueOnce(book(3));
    await expect(store.updateLorebook('b1', bookUpdate)).resolves.toEqual(book(3));
    expect(mocks.library.lorebooks.update).toHaveBeenCalledWith('b1', bookUpdate);

    mocks.library.lorebooks.delete.mockResolvedValueOnce({});
    await expect(store.deleteLorebook('b1', 3)).resolves.toBe(true);
    expect(mocks.library.lorebooks.delete).toHaveBeenCalledWith('b1', { expected_revision: 3 });

    const entryInput = { key: 'key', spec: { enabled: true } };
    mocks.library.lorebooks.entries.create.mockResolvedValueOnce(entry('e1', 'b1', 0, 'key'));
    await expect(store.createLorebookEntry('b1', entryInput)).resolves.toEqual(
      entry('e1', 'b1', 0, 'key'),
    );
    expect(mocks.library.lorebooks.entries.create).toHaveBeenCalledWith('b1', entryInput);

    const entryUpdate = { expected_revision: 2, key: 'key2', spec: { enabled: false } };
    mocks.library.lorebooks.entries.update.mockResolvedValueOnce(entry('e1', 'b1', 0, 'key2', 3));
    await expect(store.updateLorebookEntry('b1', 'e1', entryUpdate)).resolves.toEqual(
      entry('e1', 'b1', 0, 'key2', 3),
    );
    expect(mocks.library.lorebooks.entries.update).toHaveBeenCalledWith('b1', 'e1', entryUpdate);

    mocks.library.lorebooks.entries.delete.mockResolvedValueOnce({});
    await expect(store.deleteLorebookEntry('b1', 'e1', 3)).resolves.toBe(true);
    expect(mocks.library.lorebooks.entries.delete).toHaveBeenCalledWith('b1', 'e1', {
      expected_revision: 3,
    });
  });
});

describe('library store lorebook entry mirror and view state', () => {
  it('derives entries from the lorebook_entry mirror grouped per book sorted by position/key/id', async () => {
    const store = useLibraryStore();
    mocks.entries$!.next([
      record(entry('e3', 'b1', 2, 'a')),
      record(entry('e1', 'b1', 1, 'zeta')),
      record(entry('e2', 'b1', 1, 'alpha')),
      record(entry('e0', 'b1', 1, 'alpha')),
      record(entry('e4', 'b2', 0, 'other')),
    ]);
    await nextTick();

    expect(store.lorebookEntries.map((item) => item.id)).toEqual(['e4', 'e0', 'e2', 'e1', 'e3']);
    expect(store.entriesForBook('b1').map((item) => item.id)).toEqual(['e0', 'e2', 'e1', 'e3']);
    expect(store.entriesForBook('b2').map((item) => item.id)).toEqual(['e4']);
    expect(store.entriesForBook('missing')).toEqual([]);
    expect(store.entriesByBook.b1?.map((item) => item.id)).toEqual(['e0', 'e2', 'e1', 'e3']);

    expect(
      sortEntryRecords([
        entry('z', 'b1', 1, 'a'),
        entry('a', 'b1', 1, 'a'),
        entry('m', 'b1', 0, 'z'),
      ]).map((item) => item.id),
    ).toEqual(['m', 'a', 'z']);
  });

  it('keeps per-kind search/filter/sort/selection state across kinds', () => {
    const store = useLibraryStore();
    expect(store.viewFor('universes')).toEqual({
      search: '',
      filter: '',
      tags: [],
      favoritesOnly: false,
      sort: 'name',
      selectedId: null,
      selectedEntryId: null,
    });
    store.setSearch('universes', 'ember');
    store.setFilter('universes', 'x:y');
    store.setTags('universes', ['tavern']);
    store.setFavoritesOnly('universes', true);
    store.setSort('universes', 'updated');
    store.selectRecord('universes', 'u1');
    store.selectEntry('lorebooks', 'e1');
    store.selectRecord('lorebooks', 'b1');

    expect(store.viewFor('universes')).toEqual({
      search: 'ember',
      filter: 'x:y',
      tags: ['tavern'],
      favoritesOnly: true,
      sort: 'updated',
      selectedId: 'u1',
      selectedEntryId: null,
    });
    expect(store.viewFor('lorebooks')).toMatchObject({
      selectedId: 'b1',
      selectedEntryId: null,
    });

    // Selecting the same record preserves the entry selection; another record clears it.
    store.selectEntry('lorebooks', 'e2');
    store.selectRecord('lorebooks', 'b1');
    expect(store.viewFor('lorebooks').selectedEntryId).toBe('e2');
    store.selectRecord('lorebooks', 'b2');
    expect(store.viewFor('lorebooks')).toMatchObject({
      selectedId: 'b2',
      selectedEntryId: null,
    });
    expect(store.viewFor('characters').search).toBe('');

    store.resetView('universes');
    expect(store.viewFor('universes')).toEqual({
      search: '',
      filter: '',
      tags: [],
      favoritesOnly: false,
      sort: 'name',
      selectedId: null,
      selectedEntryId: null,
    });
    expect(store.viewFor('lorebooks').selectedId).toBe('b2');
  });

  describe('names of tag groups picked as a filter', () => {
    /** The preference as this or another window saved it. */
    const groupsAre = async (...names: string[]) => {
      const value = { groups: names.map((name) => ({ name, tags: ['pine'] })) };
      mocks.uiState$!.next([{ ui: 'nuxtui', namespace: 'ui.prefs', key: 'tagMenu', scope: 'ui', value }]);
      await nextTick();
    };
    const load = async (kind: 'universes' | 'characters', tags: string[]) => {
      const row = kind === 'universes' ? { ...card(), tags } : { ...sheet(), tags };
      mocks.library[kind].list.mockResolvedValue([row]);
      await useCollectionsStore().ensureLoaded(kind);
      await nextTick();
    };

    it('leaves every kind when its group is undone or renamed', async () => {
      const store = useLibraryStore();
      await load('universes', ['pine']);
      await load('characters', ['pine']);
      await groupsAre('Forest', 'Sea');
      store.setTags('universes', ['Forest', 'Sea', 'other']);
      store.setTags('characters', ['Forest']);
      await groupsAre('Woods', 'Sea');
      expect(store.viewFor('universes').tags).toEqual(['Sea', 'other']);
      expect(store.viewFor('characters').tags).toEqual([]);
    });

    it('stays where records carry it as a tag', async () => {
      const store = useLibraryStore();
      await load('universes', ['forest']);
      await load('characters', ['pine']);
      await groupsAre('Forest');
      store.setTags('universes', ['Forest']);
      store.setTags('characters', ['Forest']);
      await groupsAre();
      expect(store.viewFor('universes').tags).toEqual(['Forest']);
      expect(store.viewFor('characters').tags).toEqual([]);
    });

    it('waits for preferences and records that are not loaded', async () => {
      const store = useLibraryStore();
      await groupsAre('Forest');
      store.setTags('universes', ['Forest']);
      mocks.uiState$!.next([]);
      await load('universes', ['pine']);
      expect(store.viewFor('universes').tags).toEqual(['Forest']);

      store.setTags('characters', ['Forest']);
      await groupsAre();
      expect(store.viewFor('universes').tags).toEqual([]);
      expect(store.viewFor('characters').tags).toEqual(['Forest']);
      await load('characters', ['pine']);
      expect(store.viewFor('characters').tags).toEqual([]);
    });
  });

  it('surfaces lorebook_entry mirror errors inline', async () => {
    const store = useLibraryStore();
    mocks.entries$!.error(new Error('mirror broken'));
    await nextTick();
    expect(store.error?.message).toBe('mirror broken');
  });
});

function galleryAsset(
  id: string,
  revision = 1,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    mime: 'image/png',
    size_bytes: 1024,
    tags: [],
    note: '',
    revision,
    created_at: 1,
    updated_at: 1,
    ...overrides,
  };
}

describe('library store entity galleries, image jobs, and exports', () => {
  it('loads/uploads/updates/deletes entity media with per-entity state and conflict CAS', async () => {
    const store = useLibraryStore();
    const a1 = galleryAsset('a1', 1, { tags: ['old'], note: 'first' });
    mocks.media.list.mockResolvedValueOnce([a1, galleryAsset('a2', 1, { created_at: 2 })]);

    await expect(store.loadEntityMedia('characters', 'ch1')).resolves.toEqual([
      expect.objectContaining({ id: 'a1' }),
      expect.objectContaining({ id: 'a2' }),
    ]);
    expect(mocks.media.list).toHaveBeenCalledWith('characters', 'ch1');
    expect(store.galleryFor('characters', 'ch1')).toMatchObject({
      loaded: true,
      loading: false,
      error: null,
      conflict: null,
    });

    const uploadFile = new Blob(['png'], { type: 'image/png' });
    mocks.media.upload.mockResolvedValueOnce(galleryAsset('a3', 1, { created_at: 3 }));
    const uploaded = await store.uploadEntityMedia('characters', 'ch1', {
      file: uploadFile,
      filename: 'new.png',
      mime: 'image/png',
      tags: ['tag'],
      note: 'note',
    });
    expect(uploaded).toMatchObject({ id: 'a3' });
    expect(mocks.media.upload).toHaveBeenCalledWith('characters', 'ch1', {
      file: uploadFile,
      filename: 'new.png',
      mime: 'image/png',
      tags: ['tag'],
      note: 'note',
      field: 'file',
    });
    expect(store.galleryFor('characters', 'ch1').assets.map((asset) => asset.id)).toEqual([
      'a1',
      'a2',
      'a3',
    ]);

    mocks.media.update.mockResolvedValueOnce(galleryAsset('a1', 2, { tags: ['new'], note: 'updated' }));
    const updated = await store.updateEntityMedia('characters', 'ch1', 'a1', {
      expected_revision: 1,
      tags: ['new'],
      note: 'updated',
    });
    expect(updated).toMatchObject({ id: 'a1', revision: 2, tags: ['new'], note: 'updated' });
    expect(mocks.media.update).toHaveBeenCalledWith('characters', 'ch1', 'a1', {
      expected_revision: 1,
      tags: ['new'],
      note: 'updated',
    });
    expect(store.galleryFor('characters', 'ch1').assets[0]).toMatchObject({
      id: 'a1',
      revision: 2,
      tags: ['new'],
    });

    mocks.media.delete.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'media asset revision conflict',
      current: galleryAsset('a2', 5),
    });
    await expect(store.deleteEntityMedia('characters', 'ch1', 'a2', 1)).resolves.toBe(false);
    expect(store.galleryFor('characters', 'ch1').conflict).toMatchObject({
      action: 'delete',
      assetId: 'a2',
      message: 'media asset revision conflict',
      current: expect.objectContaining({ id: 'a2', revision: 5 }),
    });
    expect(store.galleryFor('characters', 'ch1').error).toBeNull();

    mocks.media.delete.mockResolvedValueOnce({});
    await expect(store.deleteEntityMedia('characters', 'ch1', 'a2', 5)).resolves.toBe(true);
    expect(store.galleryFor('characters', 'ch1').assets.map((asset) => asset.id)).toEqual([
      'a1',
      'a3',
    ]);
    expect(store.galleryFor('characters', 'ch1').conflict).toBeNull();

    mocks.media.uploadRaw.mockResolvedValueOnce(galleryAsset('a4', 1, { created_at: 4 }));
    const rawData = new Uint8Array([1, 2, 3]);
    await expect(
      store.uploadEntityMediaRaw('universes', 'u1', {
        data: rawData,
        contentType: 'image/png',
        tags: ['raw'],
        note: 'raw note',
      }),
    ).resolves.toMatchObject({ id: 'a4' });
    expect(mocks.media.uploadRaw).toHaveBeenCalledWith('universes', 'u1', {
      data: rawData,
      contentType: 'image/png',
      tags: ['raw'],
      note: 'raw note',
    });

    expect(store.entityMediaBytesUrl('characters', 'ch1', 'a1')).toBe(
      '/characters/ch1/media/a1/bytes',
    );
    expect(store.entityMediaBytesUrl('universes', 'u1', 'a4')).toBe(
      '/universes/u1/media/a4/bytes',
    );
    expect(store.entityMediaBytesUrl('characters', '', 'a1')).toBe('');
    expect(mocks.media.assetBytesUrl).toHaveBeenCalledWith('universes', 'u1', 'a4');

    store.clearEntityMediaError('characters', 'ch1');
    expect(store.galleryFor('characters', 'ch1').conflict).toBeNull();
    expect(store.galleryFor('characters', 'ch1').error).toBeNull();
  });

  it('submits entity image actions with only valid payload keys and captures submit errors', async () => {
    const store = useLibraryStore();
    const result = { messageKey: 'mk', group: 'g', idempotencyKey: 'ik' };
    mocks.characterImage.mockResolvedValueOnce(result);
    await expect(
      store.submitEntityImage('character', 'ch1', {
        prompt: 'hero portrait',
        mode: 'raw',
        unknownKey: 'drop',
      } as never),
    ).resolves.toEqual(result);
    expect(mocks.characterImage).toHaveBeenCalledWith('ch1', {
      prompt: 'hero portrait',
      mode: 'raw',
    });
    expect(mocks.universeImage).not.toHaveBeenCalled();
    expect(store.galleryFor('characters', 'ch1')).toMatchObject({
      submittingImage: false,
      imageError: null,
    });

    mocks.universeImage.mockRejectedValueOnce({
      status: 400,
      code: 'not_configured',
      message: 'image connection is not configured',
    });
    await expect(store.submitEntityImage('universe', 'u1', {})).resolves.toBeNull();
    expect(mocks.universeImage).toHaveBeenCalledWith('u1', {});
    expect(store.galleryFor('universes', 'u1').imageError).toMatchObject({
      code: 'not_configured',
      message: 'image connection is not configured',
    });
    expect(store.galleryFor('universes', 'u1').submittingImage).toBe(false);
  });

  it('selects entity_image jobs from the shared jobs mirror and exports bundles/archives', async () => {
    const store = useLibraryStore();
    mocks.jobs$!.next([
      {
        id: 'j1',
        kind: 'entity_image',
        owner: { kind: 'character', id: 'ch1' },
        state: 'running',
        localUpdatedAt: 10,
        created_at: 1,
        updated_at: 1,
      },
      {
        id: 'j2',
        kind: 'entity_image',
        owner: { kind: 'universe', id: 'u1' },
        state: 'done',
        localUpdatedAt: 20,
        created_at: 1,
        updated_at: 1,
      },
      {
        id: 'j3',
        kind: 'image',
        owner: { kind: 'chat', id: 'c1' },
        state: 'running',
        localUpdatedAt: 30,
        created_at: 1,
        updated_at: 1,
      },
    ]);
    await nextTick();
    expect(store.entityImageJobDocs.map((job) => job.id)).toEqual(['j1', 'j2']);
    expect(store.entityImageJobsFor('character', 'ch1').map((job) => job.id)).toEqual(['j1']);
    expect(store.entityImageJobsFor('universe', 'u1').map((job) => job.id)).toEqual(['j2']);
    expect(store.entityImageJobsFor('universe', 'missing')).toEqual([]);

    const bundle = {
      format: 'chronicles-decree',
      version: 1,
      kind: 'universe',
      items: [{ id: 'u1' }],
    };
    mocks.library.bundles.exportBundle.mockResolvedValueOnce(bundle);
    await expect(store.exportBundle('universe', 'u1')).resolves.toEqual(bundle);
    expect(mocks.library.bundles.exportBundle).toHaveBeenCalledWith('universe', 'u1');

    const blob = new Blob(['archive'], { type: 'application/zip' });
    mocks.library.bundles.exportArchive.mockResolvedValueOnce(blob);
    await expect(store.exportArchive('character', 'ch1')).resolves.toBe(blob);
    expect(mocks.library.bundles.exportArchive).toHaveBeenCalledWith('character', 'ch1', false);

    mocks.library.bundles.exportBundle.mockRejectedValueOnce({
      status: 404,
      code: 'not_found',
      message: 'universe not found',
    });
    await expect(store.exportBundle('universe', 'missing')).resolves.toBeNull();
    expect(store.error).toMatchObject({ code: 'not_found', message: 'universe not found' });
  });
});

function setupImportCollections(): void {
  mocks.library.universes.list.mockResolvedValue([card()]);
  mocks.library.characters.list.mockResolvedValue([sheet()]);
  mocks.library.promptbook.list.mockResolvedValue([promptbook()]);
  mocks.library.lorebooks.list.mockResolvedValue([book()]);
  mocks.library.quickReplies.list.mockResolvedValue([quickReply()]);
}

function tallyFixture(overrides: Partial<Record<string, number>> = {}) {
  return {
    added: 0,
    updated: 0,
    overwritten: 0,
    renamed: 0,
    skipped: 0,
    duplicate: 0,
    ...overrides,
  };
}

describe('library store import, templates, and SillyTavern flows', () => {
  it('imports JSON bundles and archives with mode, per-flow state, and collection refresh', async () => {
    const store = useLibraryStore();
    const collections = useCollectionsStore();
    setupImportCollections();

    const bundle = {
      format: 'chronicles-decree',
      version: 1,
      kind: 'universe',
      items: [{ name: 'New World' }],
    };
    const response = {
      tally: tallyFixture({ added: 1 }),
      results: [{ index: 0, action: 'added', name: '20260101_New World', id: 'u9' }],
      unresolved: ['future extension block'],
    };
    mocks.library.bundles.importBundle.mockResolvedValueOnce(response);
    await expect(store.importBundle(bundle, 'copy', 'world.json')).resolves.toEqual(response);
    expect(mocks.library.bundles.importBundle).toHaveBeenCalledWith({
      bundle: { format: 'chronicles-decree', version: 1, kind: 'universe', items: [{ name: 'New World' }] },
      mode: 'copy',
      file: 'world.json',
    });
    expect(store.bundleImport).toEqual({ loading: false, error: null, result: response });
    expect(mocks.library.universes.list).toHaveBeenCalledTimes(1);
    expect(mocks.library.characters.list).toHaveBeenCalledTimes(1);
    expect(mocks.library.promptbook.list).toHaveBeenCalledTimes(1);
    expect(mocks.library.lorebooks.list).toHaveBeenCalledTimes(1);
    expect(mocks.library.quickReplies.list).toHaveBeenCalledTimes(1);
    expect(collections.universes.map((item) => item.id)).toEqual(['u1']);
    expect(collections.characters.map((item) => item.id)).toEqual(['ch1']);
    expect(collections.promptbookEntries.map((item) => item.id)).toEqual(['pb1']);
    expect(collections.lorebooks.map((item) => item.id)).toEqual(['b1']);
    expect(collections.quickReplies.map((item) => item.id)).toEqual(['q1']);

    const bytes = new Uint8Array([1, 2, 3]);
    mocks.library.bundles.importArchive.mockResolvedValueOnce(response);
    await expect(store.importArchive(bytes, 'overwrite', 'world.zip')).resolves.toEqual(response);
    expect(mocks.library.bundles.importArchive).toHaveBeenCalledWith(bytes, 'overwrite', 'application/zip', 'world.zip');
    expect(store.bundleImport.result).toEqual(response);

    // Loading state while the RPC is in flight.
    let resolvePending!: (value: unknown) => void;
    const pendingResponse = { ...response, unresolved: [] };
    mocks.library.bundles.importBundle.mockImplementationOnce(
      () => new Promise((resolve) => { resolvePending = resolve; }),
    );
    const pending = store.importBundle(bundle, 'skip');
    expect(store.bundleImport).toEqual({ loading: true, error: null, result: null });
    resolvePending(pendingResponse);
    await expect(pending).resolves.toEqual(pendingResponse);
    expect(store.bundleImport).toEqual({ loading: false, error: null, result: pendingResponse });

    // Error path keeps the server message inline and never refreshes collections.
    mocks.library.universes.list.mockClear();
    mocks.library.bundles.importBundle.mockRejectedValueOnce({
      status: 422,
      code: 'validation',
      message: 'items[0]: invalid universe',
    });
    await expect(store.importBundle(bundle, 'skip')).resolves.toBeNull();
    expect(store.bundleImport).toMatchObject({
      loading: false,
      result: null,
      error: expect.objectContaining({ status: 422, code: 'validation', message: 'items[0]: invalid universe' }),
    });
    expect(mocks.library.universes.list).not.toHaveBeenCalled();

    store.clearBundleImportError();
    expect(store.bundleImport.error).toBeNull();
    expect(store.bundleImport.result).toBeNull();
    store.resetBundleImport();
    expect(store.bundleImport).toEqual({ loading: false, error: null, result: null });
  });

  it('loads the templates catalog and imports selected templates with mode, catalog reload, and collection refresh', async () => {
    const store = useLibraryStore();
    const collections = useCollectionsStore();
    setupImportCollections();

    const catalog = {
      universes: [
        { name: 'alpha', display_name: 'Alpha', imported: false },
        { name: 'beta', display_name: 'Beta', imported: true },
      ],
      characters: [{ name: 'mara', display_name: 'Mara', imported: false }],
      lorebooks: [],
      warnings: ['catalog warning'],
    };
    mocks.library.templates.list.mockResolvedValueOnce(catalog);
    await expect(store.loadTemplates()).resolves.toEqual(catalog);
    expect(mocks.library.templates.list).toHaveBeenCalledWith();
    expect(store.templatesCatalog).toEqual({ loading: false, loaded: true, error: null, catalog });

    mocks.library.templates.list.mockRejectedValueOnce({
      status: 500,
      code: 'internal',
      message: 'catalog unavailable',
    });
    await expect(store.loadTemplates()).resolves.toBeNull();
    expect(store.templatesCatalog).toMatchObject({
      loading: false,
      loaded: true,
      catalog,
      error: expect.objectContaining({ message: 'catalog unavailable' }),
    });
    store.clearTemplatesCatalogError();
    expect(store.templatesCatalog.error).toBeNull();
    expect(store.templatesCatalog.catalog).toEqual(catalog);

    const body = { universes: ['alpha', 'beta'], characters: ['mara'], lorebooks: [], mode: 'overwrite' };
    const response = {
      tally: tallyFixture({ added: 1, updated: 1, overwritten: 1 }),
      unresolved: ['missing-template'],
      warnings: ['partial mapping'],
    };
    const afterCatalog = {
      universes: [{ name: 'alpha', display_name: 'Alpha', imported: true }],
      characters: [],
      lorebooks: [],
      warnings: [],
    };
    mocks.library.templates.import.mockResolvedValueOnce(response);
    mocks.library.templates.list.mockResolvedValueOnce(afterCatalog);
    await expect(store.importTemplates(body)).resolves.toEqual(response);
    expect(mocks.library.templates.import).toHaveBeenCalledWith(body);
    expect(store.templatesImport).toEqual({ loading: false, error: null, result: response });
    expect(mocks.library.universes.list).toHaveBeenCalledTimes(1);
    expect(collections.universes.map((item) => item.id)).toEqual(['u1']);
    expect(store.templatesCatalog.catalog).toEqual(afterCatalog);

    mocks.library.templates.import.mockRejectedValueOnce({
      status: 400,
      code: 'validation',
      message: 'unknown universe template',
    });
    await expect(store.importTemplates(body)).resolves.toBeNull();
    expect(store.templatesImport).toMatchObject({
      loading: false,
      result: null,
      error: expect.objectContaining({ code: 'validation', message: 'unknown universe template' }),
    });
    store.clearTemplatesImportError();
    expect(store.templatesImport.error).toBeNull();
    store.resetTemplatesImport();
    expect(store.templatesImport).toEqual({ loading: false, error: null, result: null });
  });

  it('previews and imports SillyTavern uploads with options, flow state, and refresh', async () => {
    const store = useLibraryStore();
    const collections = useCollectionsStore();
    setupImportCollections();

    const preview = {
      source: { format: 'png', spec: 'v2', kind: 'character_card' },
      display_name: 'Mara',
      canonical_name: '20260101_Mara',
      universe: { name: '20260101_Mara', data: {} },
      lorebook: null,
      existing: [{ action: 'skipped', id: 'u1', kind: 'universe', name: 'Mara', revision: 2 }],
      warnings: ['unsupported field'],
      unresolved: ['extension block'],
    };
    const bytes = new Uint8Array([9, 8, 7]);
    mocks.library.sillyTavern.preview.mockResolvedValueOnce(preview);
    await expect(
      store.previewSillyTavern(bytes, 'image/png', { mode: 'copy', lorebook: 'user', name: 'Hint' }),
    ).resolves.toEqual(preview);
    expect(mocks.library.sillyTavern.preview).toHaveBeenCalledWith(bytes, 'image/png', {
      mode: 'copy',
      lorebook: 'user',
      name: 'Hint',
    });
    expect(store.sillyTavernPreview).toEqual({ loading: false, error: null, result: preview });

    let resolvePreview!: (value: unknown) => void;
    mocks.library.sillyTavern.preview.mockImplementationOnce(
      () => new Promise((resolve) => { resolvePreview = resolve; }),
    );
    const pending = store.previewSillyTavern(bytes, 'application/json', {});
    expect(store.sillyTavernPreview).toEqual({ loading: true, error: null, result: null });
    resolvePreview(preview);
    await expect(pending).resolves.toEqual(preview);

    mocks.library.sillyTavern.preview.mockRejectedValueOnce({
      status: 415,
      code: 'validation',
      message: 'unsupported content type',
    });
    await expect(store.previewSillyTavern(bytes, 'image/png', {})).resolves.toBeNull();
    expect(store.sillyTavernPreview).toMatchObject({
      loading: false,
      result: null,
      error: expect.objectContaining({ status: 415, message: 'unsupported content type' }),
    });
    store.clearSillyTavernPreviewError();
    expect(store.sillyTavernPreview.error).toBeNull();
    store.resetSillyTavernPreview();
    expect(store.sillyTavernPreview).toEqual({ loading: false, error: null, result: null });

    const response = {
      tally: tallyFixture({ added: 1 }),
      results: [{ index: 0, action: 'added', name: '20260101_Mara', id: 'u2' }],
      warnings: ['mapping warning'],
      unresolved: ['unknown block'],
    };
    const afterCatalog = { universes: [], characters: [], lorebooks: [], warnings: [] };
    mocks.library.sillyTavern.import.mockResolvedValueOnce(response);
    mocks.library.templates.list.mockResolvedValueOnce(afterCatalog);
    await expect(
      store.importSillyTavern(bytes, 'application/json', { mode: 'overwrite', lorebook: 'none' }),
    ).resolves.toEqual(response);
    expect(mocks.library.sillyTavern.import).toHaveBeenCalledWith(bytes, 'application/json', {
      mode: 'overwrite',
      lorebook: 'none',
    });
    expect(store.sillyTavernImport).toEqual({ loading: false, error: null, result: response });
    expect(mocks.library.universes.list).toHaveBeenCalledTimes(1);
    expect(collections.universes.map((item) => item.id)).toEqual(['u1']);
    expect(mocks.library.templates.list).toHaveBeenCalledWith();
    expect(store.templatesCatalog.catalog).toEqual(afterCatalog);

    mocks.library.sillyTavern.import.mockRejectedValueOnce({
      status: 500,
      code: 'internal',
      message: 'import failed',
    });
    await expect(store.importSillyTavern(bytes, 'application/json', {})).resolves.toBeNull();
    expect(store.sillyTavernImport).toMatchObject({
      loading: false,
      result: null,
      error: expect.objectContaining({ message: 'import failed' }),
    });
    store.clearSillyTavernImportError();
    expect(store.sillyTavernImport.error).toBeNull();
    store.resetSillyTavernImport();
    expect(store.sillyTavernImport).toEqual({ loading: false, error: null, result: null });
  });

  it('resets every import flow state with resetImportFlows while keeping the templates catalog', () => {
    const store = useLibraryStore();
    store.bundleImport = { loading: false, error: { message: 'a', code: 'x' }, result: null };
    store.templatesImport = { loading: false, error: { message: 'b', code: 'y' }, result: null };
    store.sillyTavernPreview = { loading: false, error: { message: 'c', code: 'z' }, result: null };
    store.sillyTavernImport = { loading: false, error: { message: 'd', code: 'w' }, result: null };
    const catalog = { universes: [], characters: [], lorebooks: [], warnings: ['keep'], choice_pending: false };
    store.templatesCatalog = { loading: false, loaded: true, error: null, catalog };
    store.resetImportFlows();
    expect(store.bundleImport).toEqual({ loading: false, error: null, result: null });
    expect(store.templatesImport).toEqual({ loading: false, error: null, result: null });
    expect(store.sillyTavernPreview).toEqual({ loading: false, error: null, result: null });
    expect(store.sillyTavernImport).toEqual({ loading: false, error: null, result: null });
    expect(store.templatesCatalog.catalog).toEqual(catalog);
  });
});
