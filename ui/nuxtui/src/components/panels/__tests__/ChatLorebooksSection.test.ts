// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import UApp from '@nuxt/ui/components/App.vue';
import type { ChatLorebook, ChatLorebookEntry } from '@/contracts/wire.generated';
import { normalizeLoreSpec, variantDefaults } from '@/composables/entry-form';

const mocks = vi.hoisted(() => ({ lore: null as any }));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  mocks.lore = reactive({
    books: [] as ChatLorebook[],
    entries: [] as ChatLorebookEntry[],
    loading: false,
    error: null as any,
    load: vi.fn(),
    createBook: vi.fn(),
    deleteBook: vi.fn(),
    createEntry: vi.fn(),
    updateEntry: vi.fn(),
    deleteEntry: vi.fn(),
    clearError: vi.fn(),
  });
  return {
    useManualCompression: () => ({ method: 'preview', hint: '' }),  useChatLoreStore: () => mocks.lore };
});

import ChatLorebooksSection from '../ChatLorebooksSection.vue';

enableAutoUnmount(afterEach);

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
    key: 'Entry',
    position: 0,
    revision: 1,
    spec: { ...variantDefaults('lorebook'), description: 'Entry description' },
    created_at: 1,
    updated_at: 2,
    ...overrides,
  };
}

function resetLore(
  options: {
    books?: ChatLorebook[];
    entries?: ChatLorebookEntry[];
    loading?: boolean;
    error?: any;
  } = {},
) {
  const lore = mocks.lore;
  lore.books = options.books ?? [];
  lore.entries = options.entries ?? [];
  lore.loading = options.loading ?? false;
  lore.error = options.error ?? null;
  lore.load.mockReset().mockResolvedValue(null);
  lore.createBook.mockReset().mockResolvedValue(null);
  lore.deleteBook.mockReset().mockResolvedValue(false);
  lore.createEntry.mockReset().mockResolvedValue(null);
  lore.updateEntry.mockReset().mockResolvedValue(null);
  lore.deleteEntry.mockReset().mockResolvedValue(false);
  lore.clearError.mockReset().mockImplementation(() => {
    lore.error = null;
  });
}

function mountSection(props: { chatId?: string; showError?: boolean; locked?: boolean } = {}) {
  return mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () => h(ChatLorebooksSection, { chatId: 'c1', ...props }),
    },
    attachTo: document.body,
  });
}

async function flush(): Promise<void> {
  await nextTick();
  await flushPromises();
}

function bodyButton(selector: string): HTMLButtonElement | null {
  return document.body.querySelector<HTMLButtonElement>(selector);
}

function dialogText(): string {
  return document.body.querySelector('[role="dialog"]')?.textContent ?? '';
}

beforeEach(() => {
  setActivePinia(createPinia());
  resetLore();
});

describe('ChatLorebooksSection', () => {
  it('renders books in store order, selects the first by default, filters/sorts entries per book, and keeps selection across refreshes', async () => {
    resetLore({
      books: [
        makeBook({ id: 'b1', name: 'Notes' }),
        makeBook({ id: 'b2', name: 'World' }),
      ],
      entries: [
        makeEntry({ id: 'e3', book_id: 'b1', position: 2, key: 'Third' }),
        makeEntry({ id: 'e2', book_id: 'b1', position: 0, key: 'Second' }),
        makeEntry({ id: 'e1', book_id: 'b1', position: 0, key: 'First' }),
        makeEntry({ id: 'e4', book_id: 'b2', position: 0, key: 'World entry' }),
      ],
    });
    const wrapper = mountSection();
    await flush();

    expect(wrapper.findAll('[data-lorebook-book]').map((row) => row.attributes('data-lorebook-book'))).toEqual([
      'b1',
      'b2',
    ]);
    expect(wrapper.find('[data-lorebook-book="b1"]').attributes('data-book-selected')).toBe('true');
    expect(wrapper.find('[data-lorebooks-selected="b1"]').exists()).toBe(true);
    expect(
      wrapper.findAll('[data-lorebook-entry]').map((row) => row.attributes('data-lorebook-entry')),
    ).toEqual(['e1', 'e2', 'e3']);
    expect(wrapper.find('[data-lorebook-entry="e1"] [data-slot="root"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('First');
    expect(wrapper.text()).not.toContain('World entry');

    await wrapper.find('[data-lorebooks-select="b2"]').trigger('click');
    await flush();
    expect(wrapper.find('[data-lorebook-book="b2"]').attributes('data-book-selected')).toBe('true');
    expect(
      wrapper.findAll('[data-lorebook-entry]').map((row) => row.attributes('data-lorebook-entry')),
    ).toEqual(['e4']);

    // A refresh/reorder of the books list keeps the selected book when it still exists.
    mocks.lore.books = [
      makeBook({ id: 'b1', name: 'Notes' }),
      makeBook({ id: 'b3', name: 'Other' }),
      makeBook({ id: 'b2', name: 'World' }),
    ];
    await flush();
    expect(wrapper.find('[data-lorebook-book="b2"]').attributes('data-book-selected')).toBe('true');
    expect(wrapper.find('[data-lorebooks-selected="b2"]').exists()).toBe(true);
  });

  it('validates and creates a lorebook and selects the created book', async () => {
    resetLore({ books: [makeBook({ id: 'b1', name: 'Notes' })] });
    mocks.lore.createBook.mockImplementation(async (name: string) => {
      const created = makeBook({ id: 'b3', name, revision: 1 });
      mocks.lore.books = [...mocks.lore.books, created];
      return created;
    });
    const wrapper = mountSection();
    await flush();

    await wrapper.find('[data-lorebooks-create]').trigger('click');
    await flush();
    expect(wrapper.find('[data-lorebooks-create-error]').text()).toContain('Book name is required');
    expect(mocks.lore.createBook).not.toHaveBeenCalled();

    await wrapper.find('[data-lorebooks-new-name]').setValue('   ');
    await wrapper.find('[data-lorebooks-create]').trigger('click');
    await flush();
    expect(mocks.lore.createBook).not.toHaveBeenCalled();

    await wrapper.find('[data-lorebooks-new-name]').setValue('  Lore  ');
    await wrapper.find('[data-lorebooks-create]').trigger('click');
    await flush();
    expect(mocks.lore.createBook).toHaveBeenCalledWith('Lore');
    expect((wrapper.find('[data-lorebooks-new-name]').element as HTMLInputElement).value).toBe('');
    expect(wrapper.find('[data-lorebook-book="b3"]').attributes('data-book-selected')).toBe('true');
    expect(wrapper.find('[data-lorebooks-selected="b3"]').exists()).toBe(true);
  });

  it('deletes a book after confirm, cascades selection to the next book, and honors cancel', async () => {
    resetLore({
      books: [
        makeBook({ id: 'b1', name: 'Notes', revision: 2 }),
        makeBook({ id: 'b2', name: 'World', revision: 1 }),
        makeBook({ id: 'b3', name: 'Other', revision: 1 }),
      ],
      entries: [makeEntry({ id: 'e1', book_id: 'b1' })],
    });
    mocks.lore.deleteBook.mockImplementation(async (bookId: string) => {
      mocks.lore.books = mocks.lore.books.filter((book: ChatLorebook) => book.id !== bookId);
      return true;
    });
    const wrapper = mountSection();
    await flush();

    await wrapper.find('[data-lorebooks-book-delete="b1"]').trigger('click');
    await flush();
    expect(dialogText()).toContain('Delete lorebook "Notes" and its 1 entry');
    expect(dialogText()).toContain('starred pins over them resolve missing');
    bodyButton('[data-confirm-dialog-confirm]')!.click();
    await flush();

    expect(mocks.lore.deleteBook).toHaveBeenCalledWith('b1', 2);
    expect(wrapper.find('[data-lorebook-book="b1"]').exists()).toBe(false);
    expect(wrapper.find('[data-lorebook-book="b2"]').attributes('data-book-selected')).toBe('true');
    expect(wrapper.find('[data-lorebooks-selected="b2"]').exists()).toBe(true);

    await wrapper.find('[data-lorebooks-book-delete="b2"]').trigger('click');
    await flush();
    bodyButton('[data-confirm-dialog-cancel]')!.click();
    await flush();
    expect(mocks.lore.deleteBook).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(wrapper.find('[data-lorebook-book="b2"]').exists()).toBe(true);
  });

  it('toggles entry enabled with the full PUT body (revision, key, position, normalized spec preserving unknown keys) and locks controls while saving', async () => {
    const spec = {
      ...variantDefaults('lorebook'),
      description: 'Entry description',
      enabled: true,
      transient: true,
      ignore_budget: true,
      custom_flag: 'keep',
      nested: { alpha: 1, beta: 'x' },
    };
    const entry = makeEntry({
      id: 'e1',
      book_id: 'b1',
      key: 'Entry',
      position: 1,
      revision: 4,
      spec,
    });
    resetLore({ books: [makeBook({ id: 'b1' })], entries: [entry] });
    let resolveUpdate!: (value: any) => void;
    mocks.lore.updateEntry.mockReturnValue(
      new Promise((resolve) => {
        resolveUpdate = resolve;
      }),
    );
    const wrapper = mountSection();
    await flush();

    const row = wrapper.find('[data-lorebook-entry="e1"]');
    expect(row.find('[data-entry-badge-transient]').text()).toContain('Transient');
    expect(row.find('[data-entry-badge-ignore-budget]').text()).toContain('Ignore budget');
    expect(row.find('[data-entry-description]').text()).toContain('Entry description');

    await row.find('[data-entry-toggle="e1"]').trigger('click');
    await nextTick();

    const body = {
      expected_revision: 4,
      key: 'Entry',
      position: 1,
      spec: normalizeLoreSpec({ ...spec, enabled: false }, 'lorebook', 'Entry'),
    };
    expect(mocks.lore.updateEntry).toHaveBeenCalledTimes(1);
    expect(mocks.lore.updateEntry).toHaveBeenCalledWith('b1', 'e1', body);
    const sent = mocks.lore.updateEntry.mock.calls[0][2];
    expect(sent.spec.enabled).toBe(false);
    expect(sent.spec.custom_flag).toBe('keep');
    expect(sent.spec.nested).toEqual({ alpha: 1, beta: 'x' });
    expect((entry.spec as Record<string, unknown>).enabled).toBe(true);

    expect(wrapper.find('[data-lorebooks-add-entry]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-entry-edit="e1"]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-entry-delete="e1"]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-lorebooks-select="b1"]').attributes('disabled')).toBeDefined();

    resolveUpdate(makeEntry({ id: 'e1', book_id: 'b1', spec: { ...spec, enabled: false } }));
    await flush();
    expect(wrapper.find('[data-lorebooks-add-entry]').attributes('disabled')).toBeUndefined();
  });

  it('deletes an entry after confirm and honors cancel', async () => {
    resetLore({
      books: [makeBook({ id: 'b1', name: 'Notes' })],
      entries: [
        makeEntry({ id: 'e1', book_id: 'b1', key: 'First entry', revision: 3 }),
        makeEntry({ id: 'e2', book_id: 'b1', key: 'Second entry', revision: 4 }),
      ],
    });
    mocks.lore.deleteEntry.mockResolvedValue(true);
    const wrapper = mountSection();
    await flush();

    await wrapper.find('[data-entry-delete="e1"]').trigger('click');
    await flush();
    expect(dialogText()).toContain('Delete entry "First entry" from "Notes"');
    bodyButton('[data-confirm-dialog-confirm]')!.click();
    await flush();
    expect(mocks.lore.deleteEntry).toHaveBeenCalledWith('b1', 'e1', 3);

    await wrapper.find('[data-entry-delete="e2"]').trigger('click');
    await flush();
    bodyButton('[data-confirm-dialog-cancel]')!.click();
    await flush();
    expect(mocks.lore.deleteEntry).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  it('adds an entry through EntryEditor with the next position and closes on success', async () => {
    resetLore({
      books: [makeBook({ id: 'b1', name: 'Notes' })],
      entries: [
        makeEntry({ id: 'e1', book_id: 'b1', position: 0 }),
        makeEntry({ id: 'e2', book_id: 'b1', position: 2 }),
      ],
    });
    mocks.lore.createEntry.mockResolvedValue(
      makeEntry({ id: 'e3', book_id: 'b1', position: 3, key: 'New Entry' }),
    );
    const wrapper = mountSection();
    await flush();

    await wrapper.find('[data-lorebooks-add-entry]').trigger('click');
    await flush();
    expect(wrapper.find('[data-lorebooks-editor] [data-entry-editor]').exists()).toBe(true);
    expect((wrapper.find('[data-entry-key]').element as HTMLInputElement).value).toBe('');

    await wrapper.find('[data-entry-key]').setValue('New Entry');
    await wrapper.find('[data-entry-description]').setValue('Fresh lore');
    await flush();
    await wrapper.find('[data-footer-save]').trigger('click');
    await flush();

    expect(mocks.lore.createEntry).toHaveBeenCalledTimes(1);
    expect(mocks.lore.createEntry).toHaveBeenCalledWith('b1', {
      key: 'New Entry',
      position: 3,
      spec: normalizeLoreSpec(
        { ...variantDefaults('lorebook'), description: 'Fresh lore' },
        'lorebook',
        'New Entry',
      ),
    });
    expect(wrapper.find('[data-lorebooks-editor]').exists()).toBe(false);
  });

  it('edits an entry through EntryEditor with the full update body and closes on Cancel', async () => {
    const entry = makeEntry({
      id: 'e1',
      book_id: 'b1',
      key: 'Entry A',
      position: 1,
      revision: 5,
      spec: {
        ...variantDefaults('lorebook'),
        description: 'Old description',
        custom_flag: 'keep',
      },
    });
    resetLore({ books: [makeBook({ id: 'b1' })], entries: [entry] });
    mocks.lore.updateEntry.mockResolvedValue(entry);
    const wrapper = mountSection();
    await flush();

    await wrapper.find('[data-entry-edit="e1"]').trigger('click');
    await flush();
    expect((wrapper.find('[data-entry-key]').element as HTMLInputElement).value).toBe('Entry A');
    await wrapper.find('[data-entry-description]').setValue('New description');
    await flush();
    await wrapper.find('[data-footer-save]').trigger('click');
    await flush();

    expect(mocks.lore.updateEntry).toHaveBeenCalledTimes(1);
    expect(mocks.lore.updateEntry).toHaveBeenCalledWith('b1', 'e1', {
      expected_revision: 5,
      key: 'Entry A',
      position: 1,
      spec: normalizeLoreSpec(
        { ...(entry.spec as Record<string, unknown>), description: 'New description' },
        'lorebook',
        'Entry A',
      ),
    });
    expect(wrapper.find('[data-lorebooks-editor]').exists()).toBe(false);

    await wrapper.find('[data-entry-edit="e1"]').trigger('click');
    await flush();
    expect(wrapper.find('[data-lorebooks-editor]').exists()).toBe(true);
    await wrapper.find('[data-footer-cancel]').trigger('click');
    await flush();
    expect(wrapper.find('[data-lorebooks-editor]').exists()).toBe(false);
    expect(mocks.lore.updateEntry).toHaveBeenCalledTimes(1);
  });

  it('does not replace a change from another window unless saved again', async () => {
    const entry = makeEntry({ id: 'e1', book_id: 'b1', key: 'Entry A', revision: 5 });
    resetLore({ books: [makeBook({ id: 'b1' })], entries: [entry] });
    mocks.lore.updateEntry.mockImplementationOnce(async () => {
      mocks.lore.error = { message: 'revision conflict', code: 'conflict', status: 409 };
      return null;
    });
    const wrapper = mountSection();
    await flush();
    await wrapper.find('[data-entry-edit="e1"]').trigger('click');
    await flush();
    await wrapper.find('[data-entry-description]').setValue('Mine');
    mocks.lore.entries = [{ ...entry, revision: 6 }];
    await flush();

    await wrapper.find('[data-footer-save]').trigger('click');
    await flush();
    expect(mocks.lore.updateEntry.mock.calls[0]?.[2]).toMatchObject({ expected_revision: 5 });
    expect(wrapper.find('[data-lorebooks-editor]').text()).toContain('changed somewhere else');

    mocks.lore.updateEntry.mockResolvedValue(entry);
    await wrapper.find('[data-footer-save]').trigger('click');
    await flush();
    expect(mocks.lore.updateEntry.mock.calls[1]?.[2]).toMatchObject({ expected_revision: 6 });
    expect(wrapper.find('[data-lorebooks-editor]').exists()).toBe(false);
  });

  it('shows loading, empty-book, and empty-entry states and never renders reorder UI', async () => {
    resetLore({ books: [], loading: true });
    let wrapper = mountSection();
    await flush();
    expect(wrapper.find('[data-lorebooks-loading]').exists()).toBe(true);
    expect(wrapper.find('[data-lorebooks-empty]').exists()).toBe(false);
    wrapper.unmount();

    resetLore({ books: [], loading: false });
    wrapper = mountSection();
    await flush();
    expect(wrapper.find('[data-lorebooks-empty]').exists()).toBe(true);
    expect(wrapper.find('[data-lorebooks-entries]').exists()).toBe(false);
    wrapper.unmount();

    resetLore({
      books: [makeBook({ id: 'b1' })],
      entries: [],
      loading: true,
    });
    wrapper = mountSection();
    await flush();
    expect(wrapper.find('[data-lorebooks-entries-loading]').exists()).toBe(true);
    wrapper.unmount();

    resetLore({ books: [makeBook({ id: 'b1' })], entries: [] });
    wrapper = mountSection();
    await flush();
    expect(wrapper.find('[data-lorebooks-entries-empty]').exists()).toBe(true);
    expect(wrapper.find('[data-lorebooks-entries]').exists()).toBe(false);
    const labels = wrapper.findAll('button').map((button) => button.text().trim().toLowerCase());
    expect(labels.some((label) => label.includes('move up') || label.includes('move down') || label.includes('reorder'))).toBe(false);
    expect(wrapper.find('[data-entry-move-up]').exists()).toBe(false);
    expect(wrapper.find('[data-entry-move-down]').exists()).toBe(false);
  });

  it('shows store errors inline with Retry reloading entries (or books) and Dismiss', async () => {
    const book = makeBook({ id: 'b1', name: 'Notes' });
    const entry = makeEntry({ id: 'e1', book_id: 'b1' });
    resetLore({
      books: [book],
      entries: [entry],
      error: { message: 'Lorebook conflict', code: 'conflict', status: 409, requestId: 'req-409' },
    });
    mocks.lore.load.mockResolvedValue({ starred: [], books: [{ book, entries: [entry] }] });
    const wrapper = mountSection();
    await flush();

    const alert = wrapper.find('[data-lorebooks-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('Lorebook conflict');
    expect(alert.text()).toContain('Request ID: req-409');

    await wrapper.find('[data-lorebooks-error-retry]').trigger('click');
    await flush();
    expect(mocks.lore.clearError).toHaveBeenCalledTimes(1);
    expect(mocks.lore.load).toHaveBeenCalledWith('c1');
    expect(wrapper.find('[data-lorebooks-error]').exists()).toBe(false);

    mocks.lore.error = { message: 'Another failure', code: 'internal' };
    await flush();
    expect(wrapper.find('[data-lorebooks-error]').text()).toContain('Another failure');
    await wrapper.find('[data-lorebooks-error-dismiss]').trigger('click');
    await flush();
    expect(mocks.lore.clearError).toHaveBeenCalledTimes(2);
    expect(wrapper.find('[data-lorebooks-error]').exists()).toBe(false);
    wrapper.unmount();

    resetLore({
      books: [],
      entries: [],
      error: { message: 'Books load failed', code: 'internal' },
    });
    const emptyWrapper = mountSection();
    await flush();
    await emptyWrapper.find('[data-lorebooks-error-retry]').trigger('click');
    await flush();
    expect(mocks.lore.load).toHaveBeenCalledWith('c1');
  });

  it('reloads the selected book entries with the Refresh control', async () => {
    const book = makeBook({ id: 'b1' });
    const entry = makeEntry({ id: 'e1', book_id: 'b1' });
    resetLore({ books: [book], entries: [entry] });
    mocks.lore.load.mockResolvedValue({ starred: [], books: [{ book, entries: [entry] }] });
    const wrapper = mountSection();
    await flush();

    await wrapper.find('[data-lorebooks-refresh]').trigger('click');
    await flush();
    expect(mocks.lore.load).toHaveBeenCalledWith('c1');
  });

  it('emits update:editing when its EntryEditor opens and closes for edit and add', async () => {
    resetLore({
      books: [makeBook({ id: 'b1' })],
      entries: [makeEntry({ id: 'e1', book_id: 'b1' })],
    });
    const wrapper = mountSection();
    await flush();
    const section = wrapper.findComponent(ChatLorebooksSection);

    await wrapper.find('[data-entry-edit="e1"]').trigger('click');
    await flush();
    expect(wrapper.find('[data-lorebooks-editor] [data-entry-editor]').exists()).toBe(true);
    expect(section.emitted('update:editing')).toEqual([[true]]);

    await wrapper.find('[data-lorebooks-editor] [data-footer-cancel]').trigger('click');
    await flush();
    expect(wrapper.find('[data-lorebooks-editor]').exists()).toBe(false);
    expect(section.emitted('update:editing')).toEqual([[true], [false]]);

    await wrapper.find('[data-lorebooks-add-entry]').trigger('click');
    await flush();
    expect(wrapper.find('[data-lorebooks-editor] [data-entry-editor]').exists()).toBe(true);
    expect(section.emitted('update:editing')).toEqual([[true], [false], [true]]);

    await wrapper.find('[data-lorebooks-editor] [data-footer-cancel]').trigger('click');
    await flush();
    expect(section.emitted('update:editing')).toEqual([[true], [false], [true], [false]]);
  });

  it('disables book/entry mutations while locked but keeps viewing controls usable', async () => {
    const lockedState = reactive({ locked: true });
    resetLore({
      books: [makeBook({ id: 'b1' }), makeBook({ id: 'b2', name: 'World' })],
      entries: [makeEntry({ id: 'e1', book_id: 'b1' })],
    });
    const wrapper = mount(UApp, {
      props: { toaster: null },
      slots: {
        default: () =>
          h(ChatLorebooksSection, { chatId: 'c1', locked: lockedState.locked }),
      },
      attachTo: document.body,
    });
    await flush();

    expect(wrapper.find('[data-lorebooks-new-name]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-lorebooks-create]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-lorebooks-book-delete="b1"]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-lorebooks-add-entry]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-entry-toggle="e1"]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-entry-edit="e1"]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-entry-delete="e1"]').attributes('disabled')).toBeDefined();
    // Viewing stays available: book selection and refresh are not locked.
    expect(wrapper.find('[data-lorebooks-select="b2"]').attributes('disabled')).toBeUndefined();
    expect(wrapper.find('[data-lorebooks-refresh]').attributes('disabled')).toBeUndefined();

    await wrapper.find('[data-entry-edit="e1"]').trigger('click');
    await flush();
    expect(wrapper.find('[data-lorebooks-editor]').exists()).toBe(false);
    expect(wrapper.findComponent(ChatLorebooksSection).emitted('update:editing')).toBeUndefined();

    lockedState.locked = false;
    await flush();
    expect(wrapper.find('[data-lorebooks-new-name]').attributes('disabled')).toBeUndefined();
    expect(wrapper.find('[data-lorebooks-create]').attributes('disabled')).toBeUndefined();
    expect(wrapper.find('[data-entry-edit="e1"]').attributes('disabled')).toBeUndefined();

    await wrapper.find('[data-entry-edit="e1"]').trigger('click');
    await flush();
    expect(wrapper.find('[data-lorebooks-editor] [data-entry-editor]').exists()).toBe(true);
    expect(wrapper.findComponent(ChatLorebooksSection).emitted('update:editing')).toEqual([
      [true],
    ]);
  });
});
