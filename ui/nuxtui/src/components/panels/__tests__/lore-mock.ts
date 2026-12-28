// Chat lore store double and records shared by the tests of the lore panel.
import { reactive } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { vi } from 'vitest';
import type { BookSize, ChatLorebook, ChatLorebookEntry, StarredNote } from '@/contracts/wire.generated';
import { variantDefaults } from '@/composables/entry-form';

type StoredNote = StarredNote & { edit?: Record<string, unknown> };

export const chat = reactive({
  activeChatId: 'c1' as string | null,
  contextPreview: null as { budget: { mcw: number; lore_ceiling?: number } } | null,
  settings: null as { values: Record<string, unknown> } | null,
  updateSettings: vi.fn(async (_values: Record<string, unknown>) => null),
});
export const collections = reactive({ universes: [] as unknown[], lorebooks: [] as unknown[], ensureLoaded: vi.fn(async () => {}) });
export const lore = reactive({
  activeChatId: 'c1' as string | null,
  starred: [] as StarredNote[],
  notes: [] as StoredNote[],
  entries: [] as ChatLorebookEntry[],
  books: [] as ChatLorebook[],
  loading: false,
  error: null as { message: string; code?: string; requestId?: string } | null,
  load: vi.fn(),
  createStarred: vi.fn(),
  updateStarred: vi.fn(),
  writeNote: vi.fn(),
  deleteNote: vi.fn(),
  reorderStarred: vi.fn(),
  createBook: vi.fn(),
  deleteBook: vi.fn(),
  exportBook: vi.fn(),
  createEntry: vi.fn(),
  updateEntry: vi.fn(),
  deleteEntry: vi.fn(),
  clearError: vi.fn(),
});

export const guided = { openGuidedLoreEntry: vi.fn() };

/** What `vi.mock('@/stores')` returns in these tests. */
export async function storesMock(): Promise<Record<string, unknown>> {
  const { newNote } = await vi.importActual<typeof import('@/stores/chatLore')>('@/stores/chatLore');
  return {
    newNote,
    useManualCompression: () => ({ method: 'preview', hint: '' }),
    useChatLoreStore: () => lore,
    useChatStore: () => chat,
    useCollectionsStore: () => collections,
    useGuidedStore: () => guided,
  };
}

/** Empty the store, then put `data` in; `notes` follows `starred` unless given. */
export function resetLore(
  data: Partial<Pick<typeof lore, 'starred' | 'notes' | 'entries' | 'books' | 'loading' | 'error'>> = {},
): void {
  setActivePinia(createPinia());
  chat.activeChatId = 'c1';
  chat.contextPreview = null;
  chat.settings = null;
  chat.updateSettings.mockClear();
  collections.universes = [];
  for (const value of Object.values(lore)) if (vi.isMockFunction(value)) value.mockReset().mockResolvedValue(null);
  lore.writeNote.mockResolvedValue(true);
  lore.deleteNote.mockResolvedValue(true);
  lore.deleteBook.mockResolvedValue(true);
  lore.deleteEntry.mockResolvedValue(true);
  lore.clearError.mockImplementation(() => {
    lore.error = null;
  });
  Object.assign(lore, {
    starred: [],
    notes: data.starred ?? [],
    entries: [],
    books: [],
    loading: false,
    error: null,
    ...data,
  });
}

export function makeNote(overrides: Partial<StoredNote> = {}): StoredNote {
  return {
    id: 'n1',
    entry_id: 'e1',
    lorebook_id: 'quick',
    book_scope: 'chat',
    title: 'Note 1',
    text: 'Note body',
    comment: '',
    enabled: true,
    missing: false,
    position: 0,
    revision: 1,
    created_at: 1,
    updated_at: 2,
    ...overrides,
  };
}

export function makeBook(overrides: Partial<ChatLorebook> = {}): ChatLorebook {
  return { id: 'b1', name: 'World', revision: 1, created_at: 1, updated_at: 2, ...overrides };
}

export function makeSize(overrides: Partial<BookSize> = {}): BookSize {
  return {
    entries: 0,
    tokens: 0,
    always_entries: 0,
    always_tokens: 0,
    ignore_budget_entries: 0,
    ignore_budget_tokens: 0,
    ...overrides,
  };
}

/** The book the server keeps quick notes in. */
export const QUICK_BOOK = makeBook({ id: 'quick', name: 'Notes' });

export function makeEntry(
  overrides: Partial<ChatLorebookEntry> = {},
  spec: Record<string, unknown> = {},
): ChatLorebookEntry {
  return {
    id: 'e1',
    book_id: 'b1',
    key: 'Harbor',
    position: 0,
    revision: 3,
    spec: { ...variantDefaults('lorebook'), description: 'A cold port', ...spec },
    created_at: 1,
    updated_at: 2,
    ...overrides,
  };
}

/** Entry of a quick note, as "Add note" creates it. */
export function quickEntry(overrides: Partial<ChatLorebookEntry> = {}): ChatLorebookEntry {
  return makeEntry({ book_id: 'quick', key: 'Note 1', ...overrides }, { transient: true, ignore_budget: true });
}
