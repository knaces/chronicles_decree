import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick, reactive } from 'vue';
import { BehaviorSubject } from 'rxjs';
import type {
  ChatLorebookEntry,
  ChatLorebookResponse,
  StarredListResponse,
  StarredEntry,
} from '@/contracts/wire.generated';
import type { RecordDoc } from '@/sync';

const mocks = vi.hoisted(() => ({
  chat: null as null | { activeChatId: string | null },
  /** Records by `<kind> <chat>`. */
  records: new Map<string, BehaviorSubject<RecordDoc | undefined>>(),
  starredList: vi.fn(),
  lorebookGet: vi.fn(),
  entryCreate: vi.fn(),
  entryUpdate: vi.fn(),
  entryDelete: vi.fn(),
  starredCreate: vi.fn(),
  starredUpdate: vi.fn(),
  starredDelete: vi.fn(),
  starredReorder: vi.fn(),
  stepUp: vi.fn(),
}));

vi.mock('../chat', () => ({
  useChatStore: () => mocks.chat,
}));

vi.mock('@/sync', async () => {
  const { BOOTING_SYNC_STATUS } = await import('@/sync/worker-rpc');
  const { BehaviorSubject: Subject, of } = await import('rxjs');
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
    auth: { stepUp: mocks.stepUp },
    observeRecord: (kind: string, id: string) => {
      const key = `${kind} ${id}`;
      if (!mocks.records.has(key)) mocks.records.set(key, new Subject<RecordDoc | undefined>(undefined));
      return mocks.records.get(key)!.asObservable();
    },
    observeNoteEdits: () => of([]),
    chats: {
      starredList: mocks.starredList,
      starredForget: async () => undefined,
      starredCreate: mocks.starredCreate,
      starredUpdate: mocks.starredUpdate,
      starredDelete: mocks.starredDelete,
      starredReorder: mocks.starredReorder,
      lorebook: {
        get: mocks.lorebookGet,
        entries: {
          create: mocks.entryCreate,
          update: mocks.entryUpdate,
          delete: mocks.entryDelete,
        },
      },
    },
  };
  return { BOOTING_SYNC_STATUS, sync };
});

import { useChatLoreStore } from '../chatLore';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function lorebook(...entries: ChatLorebookEntry[]): ChatLorebookResponse {
  return {
    entries,
    size: { entries: entries.length, tokens: 7, always_entries: 0, always_tokens: 0, ignore_budget_entries: 0, ignore_budget_tokens: 0 },
  };
}

function entry(overrides: Partial<ChatLorebookEntry> = {}): ChatLorebookEntry {
  return {
    id: 'e1',
    key: 'key',
    position: 0,
    character_id: '',
    revision: 1,
    spec: {},
    created_at: 1,
    updated_at: 1,
    ...overrides,
  };
}

function note(overrides: Partial<StarredEntry> = {}): StarredEntry {
  return {
    id: 's1',
    entry_id: 'e1',
    lorebook_id: 'b1',
    book_scope: 'chat',
    position: 0,
    enabled: true,
    comment: '',
    title: 'Title',
    text: 'Text',
    missing: false,
    revision: 1,
    created_at: 1,
    updated_at: 1,
    ...overrides,
  };
}

function store(kind: 'starred' | 'chat_lorebook', chatId: string, data: StarredListResponse | ChatLorebookResponse): void {
  const doc = { kind, id: chatId, updatedAt: 1, data } as RecordDoc;
  const key = `${kind} ${chatId}`;
  const subject = mocks.records.get(key);
  if (subject) subject.next(doc);
  else mocks.records.set(key, new BehaviorSubject<RecordDoc | undefined>(doc));
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  for (const fn of Object.values(mocks)) {
    if (typeof fn === 'function') fn.mockReset();
  }
  mocks.records.clear();
  mocks.chat = reactive({ activeChatId: 'c1' });
  mocks.stepUp.mockResolvedValue({ step_up: true });
});

describe('chat lore observables', () => {
  it('sorts the entries of the open chat and follows a switch', async () => {
    const lore = useChatLoreStore();
    store('chat_lorebook', 'c1', lorebook(entry({ id: 'e2', position: 5 }), entry({ id: 'e3', position: 1 }), entry({ position: 1 })));
    store('chat_lorebook', 'c2', lorebook(entry({ id: 'other' })));
    await nextTick();
    expect(lore.entries.map(({ id }) => id)).toEqual(['e1', 'e3', 'e2']);
    expect(lore.size?.entries).toBe(3);
    mocks.chat!.activeChatId = 'c2';
    await nextTick();
    expect(lore.entries.map(({ id }) => id)).toEqual(['other']);
    mocks.chat!.activeChatId = null;
    await nextTick();
    expect([lore.entries, lore.size, lore.starred]).toEqual([[], undefined, []]);
  });

  it('exposes starred entries in cached server order and shows them when cached data arrives', async () => {
    const lore = useChatLoreStore();
    const first = note({ id: 's2', position: 1 });
    const second = note({ id: 's1', position: 0 });
    store('starred', 'c1', { notes: [first, second] });
    await nextTick();
    expect(lore.starred.map((item) => item.id)).toEqual(['s2', 's1']);

    // Chat switch resets loaded and error; cached record for new chat shows its own notes.
    lore.error = { message: 'old error', code: 'error' };
    store('starred', 'c2', { notes: [note({ id: 's9' })] });
    mocks.chat!.activeChatId = 'c2';
    await nextTick();
    expect(lore.error).toBeNull();
    expect(lore.starred.map((item) => item.id)).toEqual(['s9']);
  });
});

describe('chat lore loads', () => {
  it('reads the notes and the lorebook as one unit', async () => {
    const lore = useChatLoreStore();
    const pending = deferred<ChatLorebookResponse>();
    mocks.starredList.mockResolvedValueOnce({ notes: [note()] });
    mocks.lorebookGet.mockReturnValueOnce(pending.promise);
    const run = lore.load();
    expect(lore.loading).toBe(true);
    pending.resolve(lorebook(entry()));
    await expect(run).resolves.toEqual({ starred: [note()], lorebook: lorebook(entry()) });
    expect(mocks.starredList).toHaveBeenCalledWith('c1');
    expect(mocks.lorebookGet).toHaveBeenCalledWith('c1');
    expect([lore.loading, lore.error]).toEqual([false, null]);
  });

  it('reports a failure of either part', async () => {
    const lore = useChatLoreStore();
    mocks.starredList.mockResolvedValueOnce({ notes: [] });
    mocks.lorebookGet.mockRejectedValueOnce({ status: 404, code: 'not_found', message: 'chat gone' });
    await expect(lore.load()).resolves.toBeNull();
    expect(lore.error?.code).toBe('not_found');
    expect(lore.loading).toBe(false);
  });

  it('ignores stale responses after the active chat changes', async () => {
    const lore = useChatLoreStore();
    const pendingStarred = deferred<{ notes: StarredEntry[] }>();
    const pendingBooks = deferred<ChatLorebookResponse>();
    mocks.starredList.mockReturnValueOnce(pendingStarred.promise);
    mocks.lorebookGet.mockReturnValueOnce(pendingBooks.promise);

    const run = lore.load();
    expect(lore.loading).toBe(true);
    mocks.chat!.activeChatId = 'c2';
    await nextTick();
    expect(lore.loading).toBe(false);

    pendingStarred.resolve({ notes: [note()] });
    pendingBooks.resolve(lorebook());
    await expect(run).resolves.toBeNull();

    expect(lore.error).toBeNull();
  });
});

describe('chat lore mutations', () => {
  it('passes starred mutations through the facade and clears error on success', async () => {
    const lore = useChatLoreStore();
    lore.error = { message: 'stale', code: 'error' };

    const created = note({ id: 'sn-new' });
    mocks.starredCreate.mockResolvedValueOnce(created);
    const input = {
      entry_id: '',
      lorebook_id: '',
      book_scope: '',
      title: 'Quick',
      text: 'Note text',
      comment: 'c',
      enabled: true,
    };
    await expect(lore.createStarred(input)).resolves.toEqual(created);
    expect(mocks.starredCreate).toHaveBeenCalledWith('c1', input);
    expect(lore.error).toBeNull();

    const updated = note({ id: 'sn-new', revision: 2 });
    const patch = { expected_revision: 1, comment: 'edited' };
    mocks.starredUpdate.mockResolvedValueOnce(updated);
    await expect(lore.updateStarred('sn-new', patch)).resolves.toEqual(updated);
    expect(mocks.starredUpdate).toHaveBeenCalledWith('c1', 'sn-new', patch);

    // The star alone, or the entry of the chat with it.
    store('starred', 'c1', { notes: [updated] });
    await nextTick();
    mocks.starredDelete.mockResolvedValue({});
    await expect(lore.deleteNote(updated)).resolves.toBe(true);
    expect(mocks.starredDelete).toHaveBeenLastCalledWith('c1', 'sn-new', { expected_revision: 2 });
    await expect(lore.deleteNote(updated, true)).resolves.toBe(true);
    expect(mocks.starredDelete).toHaveBeenLastCalledWith('c1', 'sn-new', { expected_revision: 2, with_entry: true });

    const reordered = [note({ id: 'sn2' }), note({ id: 'sn1' })];
    mocks.starredReorder.mockResolvedValueOnce({ notes: reordered });
    await expect(lore.reorderStarred(['sn2', 'sn1'])).resolves.toEqual(reordered);
    expect(mocks.starredReorder).toHaveBeenCalledWith('c1', { ids: ['sn2', 'sn1'] });

    mocks.starredDelete.mockRejectedValueOnce({ status: 500, code: 'internal', message: 'boom' });
    await expect(lore.deleteNote(updated)).resolves.toBe(false);
    expect(lore.error).toEqual({ status: 500, code: 'internal', message: 'boom' });
    lore.clearError();
    expect(lore.error).toBeNull();
  });

  it('deletes the star of the chat it was asked for, though another opened meanwhile', async () => {
    const lore = useChatLoreStore();
    mocks.records.get('starred c1')!.next({ data: { notes: [note({ id: 'sn1' })] } } as RecordDoc);
    await nextTick();
    mocks.starredDelete.mockResolvedValue({});
    const deleted = lore.deleteNote(note({ id: 'sn1' }));
    mocks.chat!.activeChatId = 'c2';
    await expect(deleted).resolves.toBe(true);
    expect(mocks.starredDelete).toHaveBeenLastCalledWith('c1', 'sn1', expect.anything());
  });

  it('passes entry mutations with the revision they were made on', async () => {
    const lore = useChatLoreStore();
    const createBody = { key: 'k1', position: 0, spec: { enabled: true, description: 'd' } };
    mocks.entryCreate.mockResolvedValueOnce(entry());
    await expect(lore.createEntry(createBody)).resolves.toEqual(entry());
    expect(mocks.entryCreate).toHaveBeenCalledWith('c1', createBody);

    const updateBody = { expected_revision: 1, key: 'k2', position: 3, spec: { enabled: false } };
    mocks.entryUpdate.mockResolvedValueOnce(entry({ revision: 2 }));
    await expect(lore.updateEntry('e1', updateBody)).resolves.toEqual(entry({ revision: 2 }));
    expect(mocks.entryUpdate).toHaveBeenCalledWith('c1', 'e1', updateBody);

    mocks.entryDelete.mockResolvedValueOnce({});
    await expect(lore.deleteEntry('e1', 2)).resolves.toBe(true);
    expect(mocks.entryDelete).toHaveBeenCalledWith('c1', 'e1', { expected_revision: 2 });
  });

  it('reads everything again after a conflict and keeps saying what went wrong', async () => {
    const lore = useChatLoreStore();
    const conflict = { status: 409, code: 'conflict', message: 'entry conflict' };
    const body = { expected_revision: 1, key: 'k', position: 0, spec: {} };
    mocks.starredList.mockResolvedValue({ notes: [] });
    mocks.lorebookGet.mockResolvedValueOnce(lorebook(entry())).mockRejectedValue({ status: 500, code: 'internal', message: 'boom' });
    for (const reads of [1, 2]) {
      mocks.entryUpdate.mockRejectedValueOnce(conflict);
      await expect(lore.updateEntry('e1', body)).resolves.toBeNull();
      await vi.waitFor(() => expect(mocks.lorebookGet).toHaveBeenCalledTimes(reads));
      await vi.waitFor(() => expect(lore.loading).toBe(false));
      expect(lore.error).toEqual(conflict);
    }
  });

  it('changes the settings of an entry over text that was saved meanwhile', async () => {
    const lore = useChatLoreStore();
    mocks.starredList.mockResolvedValue({ notes: [] });
    const before = entry({ spec: { description: 'Old' } });
    const after = entry({ revision: 5, key: 'renamed', spec: { description: 'New' } });
    mocks.lorebookGet.mockResolvedValue(lorebook(after));
    store('chat_lorebook', 'c1', lorebook(before));
    await nextTick();
    mocks.entryUpdate.mockRejectedValueOnce({ status: 409, code: 'conflict', message: 'entry conflict' }).mockResolvedValueOnce(after);
    await expect(lore.patchEntry('e1', (spec) => ({ ...(spec as object), probability: 30 }))).resolves.toEqual(after);
    expect(mocks.entryUpdate).toHaveBeenLastCalledWith('c1', 'e1', {
      expected_revision: 5, key: 'renamed', position: after.position, character_id: '', spec: { description: 'New', probability: 30 },
    });
    expect(lore.error).toBeNull();
  });

  it('returns null/false without calls when no active chat or on non-conflict errors', async () => {
    const lore = useChatLoreStore();
    mocks.entryCreate.mockRejectedValueOnce({ status: 400, code: 'validation', message: 'bad key' });
    await expect(
      lore.createEntry({ key: '', position: 0, spec: {} }),
    ).resolves.toBeNull();
    expect(lore.error).toEqual({ status: 400, code: 'validation', message: 'bad key' });
    expect(mocks.starredList).not.toHaveBeenCalled();

    mocks.chat!.activeChatId = null;
    await nextTick();
    mocks.entryCreate.mockClear();
    await expect(lore.createEntry({ key: 'X', position: 0, spec: {} })).resolves.toBeNull();
    await expect(lore.deleteEntry('e1', 1)).resolves.toBe(false);
    expect(mocks.entryCreate).not.toHaveBeenCalled();
    expect(mocks.entryDelete).not.toHaveBeenCalled();
  });
});
