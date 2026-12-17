// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { Select, ToggleSwitch } from 'openvue';
import type { EntryRecord, StarredNote } from '@/contracts/wire.generated';
import StarredNotesPanel from '../StarredNotesPanel.vue';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const h = vi.hoisted(() => ({
  chat: null as any,
  collections: null as any,
  lorebook: null as any,
  chatLorebooks: null as any,
  state: null as any,
}));

function bookKey(chatId: string, bookId: string): string {
  return `${encodeURIComponent(chatId)}:${encodeURIComponent(bookId)}`;
}

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const state = reactive({
    chatBooks: [
      { id: 'cb1', name: 'Chat Notes', revision: 2, created_at: 1, updated_at: 2 },
    ] as Array<{ id: string; name: string; revision: number; created_at: number; updated_at: number }>,
    profileBooks: [
      { id: 'pb1', name: 'Profile Lore', home: 'user', revision: 4, updated_at: 5 },
    ] as Array<Record<string, unknown>>,
    chatEntries: [
      {
        id: 'ce1',
        book_id: 'cb1',
        key: 'Chat Entry',
        position: 0,
        revision: 3,
        spec: {
          description: 'Chat entry body',
          enabled: true,
          transient: true,
          ignore_budget: true,
          priority: 42,
          match: { keyword: { list: ['tavern', 'ale'] } },
        },
        created_at: 1,
        updated_at: 2,
      },
    ] as EntryRecord[],
    profileEntries: [
      {
        id: 'pe1',
        book_id: 'pb1',
        key: 'Profile Entry',
        position: 0,
        revision: 1,
        spec: { description: 'Profile body', enabled: true },
        created_at: 1,
        updated_at: 2,
      },
    ] as EntryRecord[],
  });

  const chat = reactive({
    activeChatId: 'c1' as string | null,
    starred: [] as StarredNote[],
    starredLoading: false,
    starredError: null as { message: string } | null,
    openChat: vi.fn(async () => null),
    loadStarred: vi.fn(async () => chat.starred),
    createStarred: vi.fn(async (payload: Record<string, unknown>) => {
      const note = {
        id: 'n-created',
        book_scope: String(payload.book_scope ?? 'profile'),
        comment: String(payload.comment ?? ''),
        created_at: 1,
        enabled: true,
        entry_id: String(payload.entry_id ?? ''),
        lorebook_id: String(payload.lorebook_id ?? ''),
        position: chat.starred.length,
        revision: 1,
        text: String(payload.text ?? ''),
        title: String(payload.title ?? ''),
        updated_at: 1,
      } as StarredNote;
      chat.starred = [...chat.starred, note];
      return note;
    }),
    updateStarred: vi.fn(async (id: string, patch: Record<string, unknown>) => {
      const existing = chat.starred.find((note) => note.id === id);
      if (!existing) return null;
      const updated = { ...existing, ...patch, revision: existing.revision + 1 } as StarredNote;
      chat.starred = chat.starred.map((note) => (note.id === id ? updated : note));
      return updated;
    }),
    deleteStarred: vi.fn(async (id: string) => {
      chat.starred = chat.starred.filter((note) => note.id !== id);
      return true;
    }),
    reorderStarred: vi.fn(async (ids: string[]) => {
      chat.starred = [...chat.starred].sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
      return chat.starred;
    }),
  });

  const collections = reactive({
    listFor: vi.fn((kind: string) => (kind === 'lorebooks' ? state.profileBooks : [])),
    ensureLoaded: vi.fn(async () => true),
  });

  const lorebook = reactive({
    loading: {} as Record<string, boolean>,
    errors: {} as Record<string, { message: string } | null>,
    getEntries: vi.fn((bookId: string) =>
      bookId === 'pb1' ? state.profileEntries : [],
    ),
    entryById: vi.fn((bookId: string, entryId: string) =>
      bookId === 'pb1' ? state.profileEntries.find((entry) => entry.id === entryId) : undefined,
    ),
    loadEntries: vi.fn(async () => []),
  });

  const chatLorebooks = reactive({
    bookLoading: {} as Record<string, boolean>,
    listLoading: {} as Record<string, boolean>,
    listErrors: {} as Record<string, { message: string } | null>,
    bookErrors: {} as Record<string, { message: string } | null>,
    booksFor: vi.fn((chatId: string) => (chatId === 'c1' ? state.chatBooks : [])),
    entriesFor: vi.fn((chatId: string, bookId: string) =>
      chatId === 'c1' && bookId === 'cb1' ? state.chatEntries : [],
    ),
    entryById: vi.fn((chatId: string, bookId: string, entryId: string) =>
      chatId === 'c1' && bookId === 'cb1'
        ? state.chatEntries.find((entry) => entry.id === entryId)
        : undefined,
    ),
    ensureBooks: vi.fn(async (chatId: string) => (chatId === 'c1' ? state.chatBooks : [])),
    loadBooks: vi.fn(async (chatId: string) => (chatId === 'c1' ? state.chatBooks : [])),
    ensureBook: vi.fn(async () => null),
    loadBook: vi.fn(async () => null),
    bookError: vi.fn((chatId: string, bookId: string) => chatLorebooks.bookErrors[bookKey(chatId, bookId)] ?? null),
  });

  h.chat = chat;
  h.collections = collections;
  h.lorebook = lorebook;
  h.chatLorebooks = chatLorebooks;
  h.state = state;
  return {
    chatBookKey: bookKey,
    useChatStore: () => chat,
    useCollectionsStore: () => collections,
    useLorebookStore: () => lorebook,
    useChatLorebooksStore: () => chatLorebooks,
  };
});

vi.mock('@/surfaces', () => ({
  openOverlay: vi.fn(),
  openSurfaceWindow: vi.fn(),
}));

enableAutoUnmount(afterEach);

function makeNote(overrides: Partial<StarredNote> = {}): StarredNote {
  return {
    id: 'n1',
    book_scope: 'chat',
    comment: '',
    created_at: 1,
    enabled: true,
    entry_id: 'ce1',
    lorebook_id: 'cb1',
    position: 0,
    revision: 1,
    text: '',
    title: 'Chat Note',
    missing: false,
    updated_at: 2,
    ...overrides,
  };
}

function mountPanel() {
  return mount(StarredNotesPanel, {
    props: { context: { surfaceId: 'starred', chatId: 'c1' } },
    global: { plugins: [openVueTestPlugin] },
  });
}

function button(wrapper: ReturnType<typeof mount>, label: string) {
  const found = wrapper.findAll('button').find((candidate) => candidate.text().trim() === label);
  if (!found) throw new Error(`button not found: ${label}`);
  return found;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.chat.activeChatId = 'c1';
  h.chat.starred = [];
  h.chat.starredError = null;
  h.state.chatBooks = [
    { id: 'cb1', name: 'Chat Notes', revision: 2, created_at: 1, updated_at: 2 },
  ];
  h.state.profileBooks = [
    { id: 'pb1', name: 'Profile Lore', home: 'user', revision: 4, updated_at: 5 },
  ];
  h.state.chatEntries = [
    {
      id: 'ce1',
      book_id: 'cb1',
      key: 'Chat Entry',
      position: 0,
      revision: 3,
      spec: {
        description: 'Chat entry body',
        enabled: true,
        transient: true,
        ignore_budget: true,
        priority: 42,
        match: { keyword: { list: ['tavern', 'ale'] } },
      },
      created_at: 1,
      updated_at: 2,
    },
  ];
  h.state.profileEntries = [
    {
      id: 'pe1',
      book_id: 'pb1',
      key: 'Profile Entry',
      position: 0,
      revision: 1,
      spec: { description: 'Profile body', enabled: true },
      created_at: 1,
      updated_at: 2,
    },
  ];
});

describe('StarredNotesPanel chat lorebook scope', () => {
  it('lists chat and profile books in the attach picker and loads chat entries', async () => {
    const wrapper = mountPanel();
    await flushPromises();
    await flushPromises();

    expect(h.chatLorebooks.ensureBooks).toHaveBeenCalledWith('c1');
    const selects = wrapper.findAllComponents(Select);
    expect(selects.length).toBeGreaterThanOrEqual(2);
    const bookOptions = selects[0]!.props('options') as Array<{ value: string; label: string }>;
    expect(bookOptions.map((option) => option.label)).toEqual([
      'Chat Notes (chat)',
      'Profile Lore [user] (profile)',
    ]);
    expect(bookOptions.map((option) => option.value)).toEqual([
      'chat:cb1',
      'profile:pb1',
    ]);

    selects[0]!.vm.$emit('update:modelValue', 'chat:cb1');
    await flushPromises();
    expect(h.chatLorebooks.ensureBook).toHaveBeenCalledWith('c1', 'cb1');
    expect(h.lorebook.loadEntries).not.toHaveBeenCalled();
    const entryOptions = selects[1]!.props('options') as Array<{ value: string; label: string }>;
    expect(entryOptions).toEqual([{ value: 'ce1', label: 'Chat Entry (ce1)' }]);
  });

  it('attaches a chat entry with chat scope and refreshes chat lorebooks', async () => {
    const wrapper = mountPanel();
    await flushPromises();
    const selects = wrapper.findAllComponents(Select);
    selects[0]!.vm.$emit('update:modelValue', 'chat:cb1');
    await flushPromises();
    selects[1]!.vm.$emit('update:modelValue', 'ce1');
    await flushPromises();

    await button(wrapper, 'Attach entry').trigger('click');
    await flushPromises();
    await flushPromises();

    expect(h.chat.createStarred).toHaveBeenCalledWith({
      entry_id: 'ce1',
      lorebook_id: 'cb1',
      book_scope: 'chat',
      title: 'Chat Entry',
      text: '',
      comment: '',
      enabled: true,
    });
    expect(h.chatLorebooks.loadBooks).toHaveBeenCalledWith('c1', true);
    expect(h.chatLorebooks.loadBook).toHaveBeenCalledWith('c1', 'cb1', true);
  });

  it('resolves chat-scope starred notes through the chat lorebooks store', async () => {
    h.chat.starred = [makeNote({ title: 'Chat Note', text: '' })];
    const wrapper = mountPanel();
    await flushPromises();
    await flushPromises();

    expect(h.chatLorebooks.entryById).toHaveBeenCalledWith('c1', 'cb1', 'ce1');
    const text = wrapper.text();
    expect(text).toContain('Chat Note');
    expect(text).toContain('transient - ignores budget - enabled - priority 42 - keywords: tavern, ale');
    expect(text).toContain('Chat entry body');
    expect(text).toContain('Transient');
    expect(text).toContain('Ignore budget');
  });

  it('loads referenced chat books for unresolved chat notes', async () => {
    h.state.chatEntries = [];
    h.chat.starred = [makeNote({ title: 'Unresolved Chat Note' })];
    mountPanel();
    await flushPromises();
    await flushPromises();

    expect(h.chatLorebooks.ensureBook).toHaveBeenCalledWith('c1', 'cb1');
  });

  it('refreshes chat lorebooks after toggling a starred note', async () => {
    h.chat.starred = [makeNote({ enabled: true })];
    const wrapper = mountPanel();
    await flushPromises();
    await flushPromises();
    h.chatLorebooks.loadBooks.mockClear();
    h.chatLorebooks.loadBook.mockClear();

    const toggle = wrapper.findComponent(ToggleSwitch);
    toggle.vm.$emit('update:modelValue', false);
    await flushPromises();
    await flushPromises();

    expect(h.chat.updateStarred).toHaveBeenCalledWith('n1', {
      enabled: false,
      expected_revision: 1,
    });
    expect(h.chatLorebooks.loadBooks).toHaveBeenCalledWith('c1', true);
    expect(h.chatLorebooks.loadBook).toHaveBeenCalledWith('c1', 'cb1', true);
  });

  it('marks dangling pins missing and keeps them remove-only', async () => {
    h.chat.starred = [makeNote({ id: 'n-missing', missing: true, title: '', text: '' })];
    const wrapper = mountPanel();
    await flushPromises();
    await flushPromises();
    const text = wrapper.text();
    expect(text).toContain('Missing');
    expect(text).toContain('missing lorebook entry');
    expect(text).toContain('remove-only');
    const remove = button(wrapper, 'Remove');
    expect(remove.attributes('disabled')).toBeUndefined();
    const edit = button(wrapper, 'Edit');
    expect(edit.attributes('disabled')).toBeDefined();
    const toggle = wrapper.findComponent(ToggleSwitch);
    expect(toggle.props('disabled')).toBe(true);
  });

  it('promotes a transient ignore-budget quick note to normal lore', async () => {
    h.chat.starred = [makeNote({ id: 'n1', entry_id: 'ce1', book_scope: 'chat' })];
    const wrapper = mountPanel();
    await flushPromises();
    await flushPromises();
    await button(wrapper, 'Promote to lore').trigger('click');
    await flushPromises();
    expect(h.chat.updateStarred).toHaveBeenCalledWith('n1', {
      promote: true,
      expected_revision: 1,
    });
  });
});
