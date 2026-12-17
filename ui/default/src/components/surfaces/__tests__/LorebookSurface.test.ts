// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import type { EntryRecord } from '@/contracts/wire.generated';
import LorebookSurface from '../LorebookSurface.vue';
import LoreEntrySpecEditor from '@/components/lorebook/LoreEntrySpecEditor.vue';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const h = vi.hoisted(() => ({
  chat: null as any,
  store: null as any,
  state: null as any,
}));

function bookKey(chatId: string, bookId: string): string {
  return `${encodeURIComponent(chatId)}:${encodeURIComponent(bookId)}`;
}

function initialEntries(): EntryRecord[] {
  return [
    {
      id: 'e1',
      book_id: 'b1',
      key: 'Entry One',
      position: 0,
      revision: 3,
      spec: {
        description: 'Existing body',
        enabled: true,
        priority: 5,
        match: { keyword: { list: ['kw'] } },
        scope: { recursion_max: 1, recursion_only: 0 },
      },
      created_at: 1,
      updated_at: 2,
    },
  ];
}

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn(async () => undefined) }),
}));

vi.mock('../LorePanel.vue', () => ({
  default: {
    name: 'LorePanel',
    props: ['context', 'hideSurfaceLinks'],
    template: '<div data-testid="lore-panel-stub" />',
  },
}));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const state = reactive({
    books: [
      { id: 'b1', name: 'Notes', revision: 2, created_at: 1, updated_at: 1 },
    ] as Array<{ id: string; name: string; revision: number; created_at: number; updated_at: number }>,
    entries: { 'c1:b1': initialEntries() } as Record<string, EntryRecord[]>,
    listLoading: {} as Record<string, boolean>,
    listErrors: {} as Record<string, { message: string; code?: string; status?: number } | null>,
    bookLoading: {} as Record<string, boolean>,
    bookErrors: {} as Record<
      string,
      { message: string; code?: string; status?: number; current?: unknown } | null
    >,
  });

  const chat = reactive({
    activeChatId: 'c1' as string | null,
    openChat: vi.fn(async () => null),
  });

  const store = reactive({
    listLoading: state.listLoading,
    listErrors: state.listErrors,
    bookLoading: state.bookLoading,
    bookErrors: state.bookErrors,
    booksFor: vi.fn((chatId: string) => (chatId === 'c1' ? state.books : [])),
    bookById: vi.fn((chatId: string, bookId: string) =>
      chatId === 'c1' ? state.books.find((book) => book.id === bookId) : undefined,
    ),
    entriesFor: vi.fn((chatId: string, bookId: string) => state.entries[bookKey(chatId, bookId)] ?? []),
    entryById: vi.fn((chatId: string, bookId: string, entryId: string) =>
      (state.entries[bookKey(chatId, bookId)] ?? []).find((entry) => entry.id === entryId),
    ),
    ensureBooks: vi.fn(async (chatId: string) => (chatId === 'c1' ? state.books : [])),
    loadBooks: vi.fn(async (chatId: string) => (chatId === 'c1' ? state.books : [])),
    ensureBook: vi.fn(async () => null),
    loadBook: vi.fn(async () => null),
    createBook: vi.fn(async (chatId: string, name: string) => {
      const book = { id: 'b-new', name, revision: 1, created_at: 1, updated_at: 1 };
      if (chatId === 'c1') state.books = [...state.books, book];
      return book;
    }),
    updateBook: vi.fn(async (_chatId: string, bookId: string, input: { name: string }) => {
      const book = state.books.find((candidate) => candidate.id === bookId);
      if (!book) return null;
      const updated = { ...book, name: input.name, revision: book.revision + 1 };
      state.books = state.books.map((candidate) => (candidate.id === bookId ? updated : candidate));
      return updated;
    }),
    deleteBook: vi.fn(async (_chatId: string, bookId: string) => {
      state.books = state.books.filter((book) => book.id !== bookId);
      return true;
    }),
    createEntry: vi.fn(
      async (chatId: string, bookId: string, input: { key: string; position?: number; spec: unknown }) => {
        const key = bookKey(chatId, bookId);
        const entry: EntryRecord = {
          id: 'e-new',
          book_id: bookId,
          key: input.key,
          position: input.position ?? 0,
          revision: 1,
          spec: input.spec,
          created_at: 1,
          updated_at: 1,
        };
        state.entries[key] = [...(state.entries[key] ?? []), entry];
        return entry;
      },
    ),
    updateEntry: vi.fn(
      async (
        chatId: string,
        bookId: string,
        entryId: string,
        input: { expected_revision?: number; key: string; position: number; spec: unknown },
      ) => {
        const key = bookKey(chatId, bookId);
        const existing = (state.entries[key] ?? []).find((entry) => entry.id === entryId);
        if (!existing) return null;
        const updated: EntryRecord = {
          ...existing,
          key: input.key,
          position: input.position,
          spec: input.spec,
          revision: existing.revision + 1,
        };
        state.entries[key] = (state.entries[key] ?? []).map((entry) =>
          entry.id === entryId ? updated : entry,
        );
        return updated;
      },
    ),
    deleteEntry: vi.fn(async (chatId: string, bookId: string, entryId: string) => {
      const key = bookKey(chatId, bookId);
      state.entries[key] = (state.entries[key] ?? []).filter((entry) => entry.id !== entryId);
      return true;
    }),
    listError: vi.fn((chatId: string) => state.listErrors[chatId] ?? null),
    bookError: vi.fn((chatId: string, bookId: string) => state.bookErrors[bookKey(chatId, bookId)] ?? null),
    clearError: vi.fn((chatId: string, bookId?: string) => {
      if (bookId !== undefined) state.bookErrors[bookKey(chatId, bookId)] = null;
      else state.listErrors[chatId] = null;
    }),
  });

  const lorebook = reactive({
    loading: {} as Record<string, boolean>,
    errors: {} as Record<string, unknown>,
    entryById: vi.fn(),
    loadEntries: vi.fn(async () => []),
    createEntry: vi.fn(async () => null),
    updateEntry: vi.fn(async () => null),
  });
  const collections = reactive({
    listFor: vi.fn(() => []),
    ensureLoaded: vi.fn(async () => true),
    refresh: vi.fn(async () => true),
    workspaces: { lorebooks: { loaded: true, loading: false, error: null } },
  });
  const settings = reactive({
    previewContext: vi.fn(async () => ({ lore_activation: null })),
    errorFor: vi.fn(() => null),
  });

  h.chat = chat;
  h.store = store;
  h.state = state;
  return {
    chatBookKey: bookKey,
    useChatLorebooksStore: () => store,
    useChatStore: () => chat,
    useLorebookStore: () => lorebook,
    useCollectionsStore: () => collections,
    useSettingsStore: () => settings,
  };
});

enableAutoUnmount(afterEach);

function mountSurface() {
  return mount(LorebookSurface, {
    props: { context: { surfaceId: 'lorebook', chatId: 'c1' } },
    global: { plugins: [openVueTestPlugin] },
  });
}

function button(wrapper: ReturnType<typeof mount>, label: string) {
  const found = wrapper.findAll('button').find((candidate) => candidate.text().trim() === label);
  if (!found) {
    throw new Error(
      `button not found: ${label}; buttons: ${wrapper
        .findAll('button')
        .map((candidate) => candidate.text().trim())
        .join(' | ')}`,
    );
  }
  return found;
}

async function selectNotesBook(wrapper: ReturnType<typeof mount>): Promise<void> {
  await button(wrapper, 'Notes').trigger('click');
  await flushPromises();
}

beforeEach(() => {
  vi.clearAllMocks();
  h.chat.activeChatId = 'c1';
  h.state.books = [{ id: 'b1', name: 'Notes', revision: 2, created_at: 1, updated_at: 1 }];
  h.state.entries = { 'c1:b1': initialEntries() };
  for (const key of Object.keys(h.state.listErrors)) delete h.state.listErrors[key];
  for (const key of Object.keys(h.state.bookErrors)) delete h.state.bookErrors[key];
  for (const key of Object.keys(h.state.listLoading)) delete h.state.listLoading[key];
  for (const key of Object.keys(h.state.bookLoading)) delete h.state.bookLoading[key];
});

describe('LorebookSurface chat lorebook manager', () => {
  it('lists chat books and entries, ensuring selected books load', async () => {
    const wrapper = mountSurface();
    await flushPromises();

    expect(h.store.ensureBooks).toHaveBeenCalledWith('c1');
    expect(wrapper.text()).toContain('Chat lorebooks');
    expect(wrapper.text()).toContain('Notes');

    await selectNotesBook(wrapper);
    expect(h.store.ensureBook).toHaveBeenCalledWith('c1', 'b1');
    const text = wrapper.text();
    expect(text).toContain('Entry One');
    expect(text).toContain('pos 0');
    expect(text).toContain('kw');
  });

  it('creates, renames, and deletes chat books through the store', async () => {
    const wrapper = mountSurface();
    await flushPromises();

    const newNameInput = wrapper.find('#surface-chat-lorebook-new-name');
    await newNameInput.setValue('  Side Book  ');
    await button(wrapper, 'Create book').trigger('click');
    await flushPromises();
    expect(h.store.createBook).toHaveBeenCalledWith('c1', 'Side Book');
    expect(h.store.ensureBook).toHaveBeenCalledWith('c1', 'b-new');

    await button(wrapper, 'Notes').trigger('click');
    await flushPromises();
    const renameInput = wrapper.find('#surface-chat-lorebook-rename');
    await renameInput.setValue('Renamed Notes');
    await button(wrapper, 'Save name').trigger('click');
    await flushPromises();
    expect(h.store.updateBook).toHaveBeenCalledWith('c1', 'b1', {
      name: 'Renamed Notes',
      expected_revision: 2,
    });

    await button(wrapper, 'Delete book').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('Delete "Renamed Notes" and all of its entries?');
    await button(wrapper, 'Confirm delete book').trigger('click');
    await flushPromises();
    expect(h.store.deleteBook).toHaveBeenCalledWith('c1', 'b1', 3);
  });

  it('saves updated entries with the full strict chat body', async () => {
    const wrapper = mountSurface();
    await flushPromises();
    await selectNotesBook(wrapper);

    await wrapper.find('button[aria-label="Edit Entry One"]').trigger('click');
    await flushPromises();
    const keyInput = wrapper.find('#surface-chat-entry-key');
    await keyInput.setValue('Entry One Updated');
    await flushPromises();

    await button(wrapper, 'Save entry').trigger('click');
    await flushPromises();

    const original = initialEntries()[0]!;
    expect(h.store.updateEntry).toHaveBeenCalledWith('c1', 'b1', 'e1', {
      expected_revision: 3,
      key: 'Entry One Updated',
      position: 0,
      spec: original.spec,
    });
  });

  it('creates entries with a required position derived from cached entries', async () => {
    const wrapper = mountSurface();
    await flushPromises();
    await selectNotesBook(wrapper);

    await button(wrapper, 'New entry').trigger('click');
    await flushPromises();
    await wrapper.find('#surface-chat-entry-key').setValue('Fresh Entry');
    const nextSpec = {
      description: 'Fresh body',
      enabled: true,
      priority: 1000,
      match: { keyword: { list: [] } },
      scope: { recursion_max: 1, recursion_only: 0 },
    };
    wrapper.findComponent(LoreEntrySpecEditor).vm.$emit('update:modelValue', nextSpec);
    await flushPromises();

    await button(wrapper, 'Save entry').trigger('click');
    await flushPromises();

    expect(h.store.createEntry).toHaveBeenCalledWith('c1', 'b1', {
      key: 'Fresh Entry',
      position: 1,
      spec: nextSpec,
    });
  });

  it('surfaces store book errors with retry and dismiss controls', async () => {
    h.state.bookErrors['c1:b1'] = {
      message: 'entry changed elsewhere',
      code: 'conflict',
      status: 409,
      current: { id: 'e1', revision: 9 },
    };
    const wrapper = mountSurface();
    await flushPromises();
    await selectNotesBook(wrapper);

    expect(wrapper.text()).toContain('entry changed elsewhere');
    await button(wrapper, 'Reload').trigger('click');
    await flushPromises();
    expect(h.store.clearError).toHaveBeenCalledWith('c1', 'b1');
    expect(h.store.loadBook).toHaveBeenCalledWith('c1', 'b1', true);

    h.state.bookErrors['c1:b1'] = { message: 'stale entry error', code: 'error' };
    await flushPromises();
    await button(wrapper, 'Dismiss').trigger('click');
    await flushPromises();
    expect(h.store.clearError).toHaveBeenCalledWith('c1', 'b1');
  });

  it('stays read-only for an inactive pinned chat while showing loaded entries', async () => {
    h.chat.activeChatId = 'c2';
    const wrapper = mountSurface();
    await flushPromises();
    await selectNotesBook(wrapper);

    expect(wrapper.text()).toContain('Chat lorebooks are read-only here');
    expect(wrapper.text()).toContain('Entry One');
    expect(button(wrapper, 'Create book').attributes('disabled')).toBeDefined();
    expect(button(wrapper, 'New entry').attributes('disabled')).toBeDefined();
    expect(button(wrapper, 'Delete book').attributes('disabled')).toBeDefined();

    await wrapper.find('button[aria-label="Edit Entry One"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('#surface-chat-entry-key').attributes('disabled')).toBeDefined();
    expect(button(wrapper, 'Save entry').attributes('disabled')).toBeDefined();
    expect(button(wrapper, 'Delete entry').attributes('disabled')).toBeDefined();
  });
});
