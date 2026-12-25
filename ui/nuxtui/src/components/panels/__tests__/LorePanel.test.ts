// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import UApp from '@nuxt/ui/components/App.vue';
import type { SurfaceContext } from '@/surfaces/types';
import type {
  ChatLorebook,
  ChatLorebookEntry,
  StarredNote,
} from '@/contracts/wire.generated';
import { variantDefaults } from '@/composables/entry-form';

const mocks = vi.hoisted(() => ({
  lore: null as any,
  chat: null as any,
}));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  mocks.chat = reactive({
    activeChatId: null as string | null,
  });
  mocks.lore = reactive({
    starred: [] as StarredNote[],
    entries: [] as ChatLorebookEntry[],
    books: [] as ChatLorebook[],
    loading: false,
    error: null as any,
    entriesLoading: {} as Record<string, boolean>,
    refreshAll: vi.fn(),
    loadStarred: vi.fn(),
    loadBooks: vi.fn(),
    loadBook: vi.fn(),
    createStarred: vi.fn(),
    updateStarred: vi.fn(),
    deleteStarred: vi.fn(),
    reorderStarred: vi.fn(),
    createBook: vi.fn(),
    deleteBook: vi.fn(),
    createEntry: vi.fn(),
    updateEntry: vi.fn(),
    deleteEntry: vi.fn(),
    clearError: vi.fn(),
  });
  return {
    useManualCompression: () => ({ method: 'preview', hint: '' }),
    useChatLoreStore: () => mocks.lore,
    useChatStore: () => mocks.chat,
  };
});

import LorePanel from '../LorePanel.vue';

enableAutoUnmount(afterEach);

function makeNote(overrides: Partial<StarredNote> = {}): StarredNote {
  return {
    id: 'n1',
    entry_id: 'e1',
    lorebook_id: 'b1',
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

function makeBook(overrides: Partial<ChatLorebook> = {}): ChatLorebook {
  return {
    id: 'b1',
    name: 'Notes',
    revision: 1,
    created_at: 1,
    updated_at: 2,
    ...overrides,
  };
}

function makeEntry(overrides: Partial<ChatLorebookEntry> = {}): ChatLorebookEntry {
  return {
    id: 'e1',
    book_id: 'b1',
    key: 'Note 1',
    position: 0,
    revision: 1,
    spec: { ...variantDefaults('lorebook'), description: 'Entry description' },
    created_at: 1,
    updated_at: 2,
    ...overrides,
  };
}

function resetMocks(
  options: {
    activeChatId?: string | null;
    starred?: StarredNote[];
    entries?: ChatLorebookEntry[];
    books?: ChatLorebook[];
    loading?: boolean;
    error?: any;
  } = {},
) {
  const lore = mocks.lore;
  mocks.chat.activeChatId = options.activeChatId ?? null;
  lore.starred = options.starred ?? [];
  lore.entries = options.entries ?? [];
  lore.books = options.books ?? [];
  lore.loading = options.loading ?? false;
  lore.error = options.error ?? null;
  lore.entriesLoading = {};
  lore.refreshAll.mockReset().mockResolvedValue(undefined);
  lore.loadStarred.mockReset().mockResolvedValue([]);
  lore.loadBooks.mockReset().mockResolvedValue([]);
  lore.loadBook.mockReset().mockResolvedValue(null);
  lore.createStarred.mockReset().mockResolvedValue(null);
  lore.updateStarred.mockReset().mockResolvedValue(null);
  lore.deleteStarred.mockReset().mockResolvedValue(false);
  lore.reorderStarred.mockReset().mockResolvedValue([]);
  lore.createBook.mockReset().mockResolvedValue(null);
  lore.deleteBook.mockReset().mockResolvedValue(false);
  lore.createEntry.mockReset().mockResolvedValue(null);
  lore.updateEntry.mockReset().mockResolvedValue(null);
  lore.deleteEntry.mockReset().mockResolvedValue(false);
  lore.clearError.mockReset().mockImplementation(() => {
    lore.error = null;
  });
}

function mountPanel(context?: SurfaceContext) {
  return mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () => h(LorePanel, context ? { context } : {}),
    },
    attachTo: document.body,
  });
}

async function flush(): Promise<void> {
  await nextTick();
  await flushPromises();
}

beforeEach(() => {
  setActivePinia(createPinia());
  resetMocks();
});

describe('LorePanel', () => {
  it('calls refreshAll on mount, on chat switch, and when a pinned context chat is provided', async () => {
    resetMocks({ activeChatId: 'c1' });
    const wrapper = mountPanel();
    await flush();
    expect(mocks.lore.refreshAll).toHaveBeenCalledTimes(1);
    expect(mocks.lore.refreshAll).toHaveBeenCalledWith('c1');

    mocks.chat.activeChatId = 'c2';
    await flush();
    expect(mocks.lore.refreshAll).toHaveBeenCalledTimes(2);
    expect(mocks.lore.refreshAll).toHaveBeenLastCalledWith('c2');
    wrapper.unmount();

    resetMocks({ activeChatId: 'c1' });
    const pinned = mountPanel({ surfaceId: 'chat.lore', chatId: 'ctx-chat' });
    await flush();
    expect(mocks.lore.refreshAll).toHaveBeenCalledTimes(1);
    expect(mocks.lore.refreshAll).toHaveBeenCalledWith('ctx-chat');
    expect(pinned.find('[data-lore-unavailable]').exists()).toBe(false);
  });

  it('composes Starred then Chat lorebooks sections with one Starred owner and no page chrome', async () => {
    resetMocks({
      activeChatId: 'c1',
      starred: [makeNote()],
      books: [makeBook()],
      entries: [makeEntry()],
    });
    const wrapper = mountPanel();
    await flush();

    expect(wrapper.find('[data-lore-panel]').exists()).toBe(true);
    expect(wrapper.findAll('[data-starred-section]')).toHaveLength(1);
    expect(wrapper.findAll('[data-lorebooks-section]')).toHaveLength(1);
    const html = wrapper.html();
    expect(html.indexOf('data-starred-section')).toBeLessThan(html.indexOf('data-lorebooks-section'));
    expect(wrapper.findAll('h2').map((heading) => heading.text().trim())).toEqual([
      'Starred notes',
      'Chat lorebooks',
    ]);

    // Single Starred owner: one quick-create form, no composer/global duplicates.
    expect(wrapper.find('[data-starred-create-form]').exists()).toBe(false);
    await wrapper.find('[data-starred-create-open]').trigger('click');
    await flush();
    expect(wrapper.findAll('[data-starred-create]')).toHaveLength(1);
    expect(wrapper.find('[data-starred-create-form]').exists()).toBe(true);
    expect(wrapper.find('[data-composer]').exists()).toBe(false);
    expect(wrapper.find('[data-container-header]').exists()).toBe(false);
    expect(wrapper.find('[data-container-footer]').exists()).toBe(false);
    expect(wrapper.find('[data-lore-unavailable]').exists()).toBe(false);
    expect(wrapper.find('[data-lore-error]').exists()).toBe(false);
  });

  it('locks the other section while one EntryEditor is open', async () => {
    resetMocks({
      activeChatId: 'c1',
      starred: [makeNote()],
      books: [makeBook()],
      entries: [makeEntry()],
    });
    const wrapper = mountPanel();
    await flush();

    await wrapper.find('[data-starred-create-open]').trigger('click');
    await flush();
    expect(wrapper.find('[data-entry-edit="e1"]').attributes('disabled')).toBeUndefined();
    await wrapper.find('[data-starred-note="n1"] [data-starred-edit]').trigger('click');
    await flush();
    expect(wrapper.find('[data-starred-editor] [data-entry-editor]').exists()).toBe(true);
    // Starred editor open -> chat lorebooks mutations locked.
    expect(wrapper.find('[data-lorebooks-new-name]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-lorebooks-create]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-lorebooks-book-delete="b1"]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-lorebooks-add-entry]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-entry-toggle="e1"]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-entry-edit="e1"]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-entry-delete="e1"]').attributes('disabled')).toBeDefined();

    await wrapper.find('[data-starred-editor] [data-footer-cancel]').trigger('click');
    await flush();
    expect(wrapper.find('[data-starred-editor]').exists()).toBe(false);
    expect(wrapper.find('[data-entry-edit="e1"]').attributes('disabled')).toBeUndefined();

    await wrapper.find('[data-entry-edit="e1"]').trigger('click');
    await flush();
    expect(wrapper.find('[data-lorebooks-editor] [data-entry-editor]').exists()).toBe(true);
    // Lorebook editor open -> starred mutations locked.
    expect(wrapper.find('[data-starred-toggle]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-starred-edit]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-starred-comment-edit]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-starred-remove]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-starred-new-title]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-starred-new-text]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-starred-new-comment]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-starred-create]').attributes('disabled')).toBeDefined();

    await wrapper.find('[data-lorebooks-editor] [data-footer-cancel]').trigger('click');
    await flush();
    expect(wrapper.find('[data-lorebooks-editor]').exists()).toBe(false);
    expect(wrapper.find('[data-starred-toggle]').attributes('disabled')).toBeUndefined();
    expect(wrapper.find('[data-starred-edit]').attributes('disabled')).toBeUndefined();
    expect(wrapper.find('[data-starred-create]').attributes('disabled')).toBeUndefined();
  });

  it('shows the loading skeleton with no data and a busy strip when refreshing existing data', async () => {
    resetMocks({ activeChatId: 'c1', loading: true });
    const wrapper = mountPanel();
    await flush();
    expect(wrapper.find('[data-lore-loading]').exists()).toBe(true);
    expect(wrapper.find('[data-lore-loading]').attributes('aria-busy')).toBe('true');
    expect(wrapper.find('[data-starred-section]').exists()).toBe(false);
    expect(wrapper.find('[data-lorebooks-section]').exists()).toBe(false);

    mocks.lore.loading = false;
    mocks.lore.starred = [makeNote()];
    mocks.lore.books = [makeBook()];
    mocks.lore.entries = [makeEntry()];
    await flush();
    expect(wrapper.find('[data-starred-section]').exists()).toBe(true);
    expect(wrapper.find('[data-lorebooks-section]').exists()).toBe(true);
    expect(wrapper.find('[data-lore-loading]').exists()).toBe(false);

    mocks.lore.loading = true;
    await flush();
    expect(wrapper.find('[data-lore-loading]').exists()).toBe(true);
    expect(wrapper.find('[data-starred-section]').exists()).toBe(true);
    expect(wrapper.find('[data-lorebooks-section]').exists()).toBe(true);
  });

  it('shows an error alert with Retry calling refreshAll + clearError and Dismiss', async () => {
    resetMocks({
      activeChatId: 'c1',
      error: { message: 'Lore load failed', code: 'internal', requestId: 'req-500' },
    });
    const wrapper = mountPanel();
    await flush();

    const alert = wrapper.find('[data-lore-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('Lore load failed');
    expect(alert.text()).toContain('Request ID: req-500');

    await wrapper.find('[data-lore-error-retry]').trigger('click');
    await flush();
    expect(mocks.lore.clearError).toHaveBeenCalledTimes(1);
    expect(mocks.lore.refreshAll).toHaveBeenCalledTimes(2);
    expect(mocks.lore.refreshAll).toHaveBeenLastCalledWith('c1');
    expect(wrapper.find('[data-lore-error]').exists()).toBe(false);

    mocks.lore.error = { message: 'Second failure', code: 'internal' };
    await flush();
    expect(wrapper.find('[data-lore-error]').text()).toContain('Second failure');
    await wrapper.find('[data-lore-error-dismiss]').trigger('click');
    await flush();
    expect(mocks.lore.clearError).toHaveBeenCalledTimes(2);
    expect(wrapper.find('[data-lore-error]').exists()).toBe(false);
  });

  it('shows the unavailable state with no chat selected and refreshes once a chat appears', async () => {
    resetMocks({ activeChatId: null });
    const wrapper = mountPanel();
    await flush();

    const alert = wrapper.find('[data-lore-unavailable]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('No chat selected');
    expect(mocks.lore.refreshAll).not.toHaveBeenCalled();
    expect(wrapper.find('[data-starred-section]').exists()).toBe(false);
    expect(wrapper.find('[data-lorebooks-section]').exists()).toBe(false);

    mocks.chat.activeChatId = 'c9';
    await flush();
    expect(mocks.lore.refreshAll).toHaveBeenCalledTimes(1);
    expect(mocks.lore.refreshAll).toHaveBeenCalledWith('c9');
    expect(wrapper.find('[data-lore-unavailable]').exists()).toBe(false);
    expect(wrapper.find('[data-starred-section]').exists()).toBe(true);
    expect(wrapper.find('[data-lorebooks-section]').exists()).toBe(true);
  });
});
