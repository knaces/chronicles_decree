// Chat lore store double and records shared by the tests of the lore panel.
import { reactive } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { vi } from 'vitest';
import type { BookSize, ChatLorebookEntry, StarredEntry } from '@/contracts/wire.generated';
import { variantDefaults } from '@/composables/entry-form';

type StoredNote = StarredEntry & { edit?: Record<string, unknown> };

export const chat = reactive({
  activeChatId: 'c1' as string | null,
  contextPreview: null as { budget?: { mcw: number; lore_ceiling?: number }; lore_activation?: { dropped?: string[] } } | null,
  party: null as { members: { character_id: string; name: string }[]; user: { character_id: string } } | null,
  chat: { name: 'Night train' },
  error: null as { message: string } | null,
  settings: null as { values: Record<string, unknown> } | null,
  updateSettings: vi.fn(),
});
export const collections = reactive({
  universes: [] as unknown[],
  lorebooks: [] as unknown[],
  characters: [] as unknown[],
  promptbookEntries: [] as unknown[],
  loaded: { promptbook: true },
  loading: { universes: false, lorebooks: false, characters: false },
  ensureLoaded: vi.fn(async () => {}),
});
/** Entries of library lorebooks, by book. */
export const libraryEntries = reactive<Record<string, unknown[]>>({});
export const lore = reactive({
  activeChatId: 'c1' as string | null,
  starred: [] as StarredEntry[],
  notes: [] as StoredNote[],
  entries: [] as ChatLorebookEntry[],
  size: undefined as BookSize | undefined,
  loading: false,
  error: null as { message: string; code?: string; requestId?: string; current?: unknown } | null,
  load: vi.fn(),
  createStarred: vi.fn(),
  updateStarred: vi.fn(),
  writeNote: vi.fn(),
  deleteNote: vi.fn(),
  reorderStarred: vi.fn(),
  exportLorebook: vi.fn(),
  copyToLibrary: vi.fn(),
  createEntry: vi.fn(),
  updateEntry: vi.fn(),
  patchEntry: vi.fn(),
  deleteEntry: vi.fn(),
  clearError: vi.fn(),
});

/** Values of the UI state, by key; what a profile has seen. */
export const uiValues = reactive<Record<string, unknown>>({});
const uiState = {
  hydrated: true,
  getValue: (_namespace: string, key: string) => uiValues[key],
  setValue: async (_namespace: string, key: string, _scope: string, value: unknown) => {
    uiValues[key] = value;
    return true;
  },
};

/** The shipped lorebooks, and what importing them adds to the library. */
export const templates = reactive({
  catalog: null as { lorebooks: unknown[] } | null,
  import: vi.fn(async (_body: unknown): Promise<unknown> => null),
});
export const profile = reactive({
  regex: null as { rules: { request: unknown[]; response: unknown[]; display: unknown[] } } | null,
  values: {} as Record<string, unknown>,
});

export const guided = reactive({ openGuidedLoreEntry: vi.fn(), landed: null as unknown });

/** Where `useOpenInApp` was asked to go. */
export const openInApp = vi.fn(async (_to: unknown) => {});

/** What `vi.mock('@/stores')` returns in these tests. */
export async function storesMock(): Promise<Record<string, unknown>> {
  const { newNote } = await vi.importActual<typeof import('@/stores/chatLore')>('@/stores/chatLore');
  const { draftKey, useDraftsStore } = await vi.importActual<typeof import('@/stores/drafts')>('@/stores/drafts');
  return {
    newNote,
    draftKey,
    useManualCompression: () => ({ method: 'preview', hint: '' }),
    useChatLoreStore: () => lore,
    useUiStateStore: () => uiState,
    useChatStore: () => chat,
    useChatsStore: () => ({ get: () => undefined }),
    useLibraryStore: () => ({
      loadLorebookEntries: async () => {},
      entriesForBook: (id: string) => libraryEntries[id] ?? [],
      loadSource: async () => null,
      get templatesCatalog() {
        return { catalog: templates.catalog, loaded: templates.catalog !== null, loading: false, error: null };
      },
      templatesImport: { error: null },
      loadTemplates: async () => null,
      importTemplates: templates.import,
    }),
    CHAT_CONNECTION_ROLE: 'chat',
    ...(await vi.importActual<object>('@/stores/profile-config-core')),
    ...(await vi.importActual<object>('@/stores/settings-core')),
    scenarioLabel: (name: string) => name,
    useSettingsStore: () => ({
      ensureLoaded: async () => {},
      ensureRegexLoaded: async () => {},
      loaded: true,
      get effectiveValues() {
        return profile.values;
      },
      get profileRegex() {
        return profile.regex;
      },
      connectionById: () => undefined, chatConnectionFor: () => '' }),
    useTokenCountsStore: () => ({ count: async (text: string) => ({ count: text.length }) }),
    useCollectionsStore: () => collections,
    useGuidedStore: () => guided,
    useDraftsStore,
  };
}

/** Empty the store, then put `data` in; `notes` follows `starred` unless given. */
export function resetLore(
  data: Partial<Pick<typeof lore, 'starred' | 'notes' | 'entries' | 'size' | 'loading' | 'error'>> = {},
): void {
  setActivePinia(createPinia());
  chat.activeChatId = 'c1';
  chat.contextPreview = null;
  chat.settings = null;
  chat.party = null;
  openInApp.mockClear();
  localStorage.clear();
  // As the store does: what is given is kept, `clear` takes keys out.
  chat.updateSettings.mockReset().mockImplementation(async (patch: Record<string, unknown>, options?: { clear?: string[] }) => {
    const values: Record<string, unknown> = { ...chat.settings?.values, ...patch };
    for (const key of options?.clear ?? []) delete values[key];
    return (chat.settings = { values });
  });
  collections.universes = [];
  collections.lorebooks = [];
  collections.characters = [];
  collections.promptbookEntries = [];
  templates.catalog = null;
  templates.import.mockReset().mockResolvedValue(null);
  profile.regex = null;
  profile.values = {};
  for (const key of Object.keys(uiValues)) delete uiValues[key];
  for (const id of Object.keys(libraryEntries)) delete libraryEntries[id];
  for (const value of Object.values(lore)) if (vi.isMockFunction(value)) value.mockReset().mockResolvedValue(null);
  lore.writeNote.mockResolvedValue(true);
  lore.deleteNote.mockResolvedValue(true);
  lore.deleteEntry.mockResolvedValue(true);
  lore.clearError.mockImplementation(() => {
    lore.error = null;
  });
  Object.assign(lore, {
    starred: [],
    notes: data.starred ?? [],
    entries: [],
    size: undefined,
    loading: false,
    error: null,
    ...data,
  });
}

export function makeNote(overrides: Partial<StoredNote> = {}): StoredNote {
  return {
    id: 'n1',
    entry_id: 'e1',
    lorebook_id: '',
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

/** A chat with a universe of these entries, and what the chat says about them. */
export function useUniverse(entries: Record<string, Record<string, unknown>>, values: Record<string, unknown> = {}): void {
  const lorebook = Object.entries(entries).map(([key, spec], position) => ({ key, position, spec: { description: `About ${key}`, ...spec } }));
  collections.universes = [{ id: 'u1', name: 'Tidelands', data: { lorebook } }];
  chat.settings = { values: { universe_id: 'u1', ...values } };
}

/** Characters in the party, each with these entries. */
export function useParty(characters: Record<string, string[]>): void {
  collections.characters = Object.entries(characters).map(([id, keys]) => ({
    id,
    name: id[0]!.toUpperCase() + id.slice(1),
    data: { entries: keys.map((key, position) => ({ key, position, spec: { description: `About ${key}` } })) },
  }));
  chat.party = {
    members: Object.keys(characters).map((id) => ({ character_id: id, name: id })),
    user: { character_id: '' },
  };
}

/** A library lorebook attached to the chat. */
export function attachBook(id: string, name: string, keys: string[]): void {
  collections.lorebooks = [...collections.lorebooks, { id, name, size: makeSize({ entries: keys.length }) }];
  libraryEntries[id] = keys.map((key, position) => ({ id: `${id}-${key}`, key, position, spec: { description: `About ${key}` } }));
  const values = chat.settings?.values ?? {};
  chat.settings = { values: { ...values, 'lorebook.refs': [...((values['lorebook.refs'] as string[]) ?? []), id] } };
}

export function makeEntry(
  overrides: Partial<ChatLorebookEntry> = {},
  spec: Record<string, unknown> = {},
): ChatLorebookEntry {
  return {
    id: 'e1',
    key: 'Harbor',
    position: 0,
    character_id: '',
    revision: 3,
    spec: { ...variantDefaults('lorebook'), description: 'A cold port', ...spec },
    created_at: 1,
    updated_at: 2,
    ...overrides,
  };
}

/** Entry of a quick note, as "Add note" creates it. */
export function quickEntry(overrides: Partial<ChatLorebookEntry> = {}): ChatLorebookEntry {
  return makeEntry({ key: 'Note 1', ...overrides }, { transient: true, ignore_budget: true });
}
