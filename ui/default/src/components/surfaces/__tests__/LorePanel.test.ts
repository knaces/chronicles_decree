// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import type { EntryRecord, StarredNote } from '@/contracts/wire.generated';
import LorePanel from '../LorePanel.vue';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const h = vi.hoisted(() => ({
  chat: null as any,
  collections: null as any,
  lorebook: null as any,
  chatLorebooks: null as any,
  settings: null as any,
  state: null as any,
}));

function bookKey(chatId: string, bookId: string): string {
  return `${encodeURIComponent(chatId)}:${encodeURIComponent(bookId)}`;
}

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn(async () => undefined) }),
}));

vi.mock('@/surfaces', () => ({
  openOverlay: vi.fn(),
  openSurfaceWindow: vi.fn(),
}));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const chatEntry: EntryRecord = {
    id: 'ce1',
    book_id: 'cb1',
    key: 'Chat Entry',
    position: 0,
    revision: 3,
    spec: {
      description: 'Chat lore text',
      enabled: true,
      transient: true,
      ignore_budget: true,
      priority: 7,
      match: { keyword: { list: ['lantern'] } },
    },
    created_at: 1,
    updated_at: 2,
  };
  const state = reactive({
    chatBooks: [
      { id: 'cb1', name: 'Chat Book', revision: 3, created_at: 1, updated_at: 20 },
    ] as Array<{ id: string; name: string; revision: number; created_at: number; updated_at: number }>,
    chatEntries: [chatEntry] as EntryRecord[],
    initialChatEntries: [chatEntry] as EntryRecord[],
    profileBooks: [
      { id: 'pb1', name: 'Profile Book', home: 'user', revision: 2, updated_at: 10 },
    ] as Array<Record<string, unknown>>,
    profileEntries: [] as EntryRecord[],
  });

  const chat = reactive({
    activeChatId: 'c1' as string | null,
    starred: [] as StarredNote[],
    starredLoading: false,
    starredError: null as { message: string } | null,
    openChat: vi.fn(async () => null),
    loadStarred: vi.fn(async () => chat.starred),
  });

  const collections = reactive({
    listFor: vi.fn((kind: string) => (kind === 'lorebooks' ? state.profileBooks : [])),
    ensureLoaded: vi.fn(async () => true),
    refresh: vi.fn(async () => true),
    workspaces: { lorebooks: { loaded: true, loading: false, error: null } },
  });

  const lorebook = reactive({
    loading: {} as Record<string, boolean>,
    errors: {} as Record<string, { message: string } | null>,
    getEntries: vi.fn((bookId: string) => (bookId === 'pb1' ? state.profileEntries : [])),
    entryById: vi.fn((bookId: string, entryId: string) =>
      bookId === 'pb1' ? state.profileEntries.find((entry) => entry.id === entryId) : undefined,
    ),
    loadEntries: vi.fn(async () => []),
  });

  const chatLorebooks = reactive({
    bookLoading: {} as Record<string, boolean>,
    listLoading: {} as Record<string, boolean>,
    booksFor: vi.fn((chatId: string) => (chatId === 'c1' ? state.chatBooks : [])),
    bookById: vi.fn((chatId: string, bookId: string) =>
      chatId === 'c1' ? state.chatBooks.find((book) => book.id === bookId) : undefined,
    ),
    entriesFor: vi.fn((chatId: string, bookId: string) =>
      chatId === 'c1' && bookId === 'cb1' ? state.chatEntries : [],
    ),
    entryById: vi.fn((chatId: string, bookId: string, entryId: string) =>
      chatId === 'c1' && bookId === 'cb1'
        ? state.chatEntries.find((entry) => entry.id === entryId)
        : undefined,
    ),
    ensureBooks: vi.fn(async (chatId: string) => (chatId === 'c1' ? state.chatBooks : [])),
    loadBook: vi.fn(async () => null),
    bookError: vi.fn((chatId: string, bookId: string) =>
      chatLorebooks.bookLoading[bookKey(chatId, bookId)] ? { message: 'book error' } : null,
    ),
  });

  const settings = reactive({
    previewContext: vi.fn(async () => ({
      lore_activation: {
        used: 12,
        budget: 100,
        baked: [],
        transient: ['ce1'],
        appends: [],
        deferred: [],
        dropped: [],
        warnings: [],
      },
    })),
    errorFor: vi.fn(() => null),
  });

  h.chat = chat;
  h.collections = collections;
  h.lorebook = lorebook;
  h.chatLorebooks = chatLorebooks;
  h.settings = settings;
  h.state = state;
  return {
    chatBookKey: bookKey,
    useChatStore: () => chat,
    useCollectionsStore: () => collections,
    useLorebookStore: () => lorebook,
    useChatLorebooksStore: () => chatLorebooks,
    useSettingsStore: () => settings,
  };
});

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
  return mount(LorePanel, {
    props: { context: { surfaceId: 'lore', chatId: 'c1' } },
    global: { plugins: [openVueTestPlugin] },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.chat.activeChatId = 'c1';
  h.chat.starred = [makeNote()];
  h.state.chatEntries = [...h.state.initialChatEntries];
  h.state.profileEntries = [];
});

describe('LorePanel chat-scoped lorebook references', () => {
  it('resolves referenced chat books and entries instead of treating them as unresolved', async () => {
    const wrapper = mountPanel();
    await flushPromises();
    await flushPromises();
    await flushPromises();

    expect(h.chatLorebooks.ensureBooks).toHaveBeenCalledWith('c1');
    expect(h.chatLorebooks.loadBook).toHaveBeenCalledWith('c1', 'cb1', true);
    expect(h.chatLorebooks.entryById).toHaveBeenCalledWith('c1', 'cb1', 'ce1');

    const text = wrapper.text();
    expect(text).toContain('Referenced lorebooks (1)');
    expect(text).toContain('Chat Book');
    expect(text).toContain('Chat lorebook');
    expect(text).toContain('Chat Entry');
    expect(text).toContain('Chat lore text');
    expect(text).toContain('Keywords: lantern');
    expect(text).toContain('Transient');
    expect(text).toContain('Ignore budget');
  });

  it('still loads referenced profile lorebooks alongside chat books', async () => {
    h.chat.starred = [
      makeNote(),
      makeNote({
        id: 'n2',
        book_scope: 'profile',
        lorebook_id: 'pb1',
        entry_id: 'pe1',
        title: 'Profile Note',
        position: 1,
      }),
    ];
    h.state.profileEntries = [
      {
        id: 'pe1',
        book_id: 'pb1',
        key: 'Profile Entry',
        position: 0,
        revision: 1,
        spec: { description: 'Profile lore text', enabled: true },
        created_at: 1,
        updated_at: 2,
      },
    ];
    const wrapper = mountPanel();
    await flushPromises();
    await flushPromises();
    await flushPromises();

    expect(h.lorebook.loadEntries).toHaveBeenCalledWith('pb1', true);
    expect(h.chatLorebooks.loadBook).toHaveBeenCalledWith('c1', 'cb1', true);
    const text = wrapper.text();
    expect(text).toContain('Referenced lorebooks (2)');
    expect(text).toContain('Profile Book');
    expect(text).toContain('Profile Entry');
    expect(text).toContain('Profile lore text');
    expect(text).toContain('Chat Book');
  });
});
