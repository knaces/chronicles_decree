// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import UApp from '@nuxt/ui/components/App.vue';
import type { ChatLorebookEntry, StarredNote } from '@/contracts/wire.generated';
import { normalizeLoreSpec, variantDefaults } from '@/composables/entry-form';

const mocks = vi.hoisted(() => ({ lore: null as any }));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  mocks.lore = reactive({
    starred: [] as StarredNote[],
    entries: [] as ChatLorebookEntry[],
    loading: false,
    error: null as any,
    entriesLoading: {} as Record<string, boolean>,
    loadStarred: vi.fn(),
    loadBook: vi.fn(),
    createStarred: vi.fn(),
    updateStarred: vi.fn(),
    deleteStarred: vi.fn(),
    reorderStarred: vi.fn(),
    updateEntry: vi.fn(),
    clearError: vi.fn(),
  });
  return {
    useManualCompression: () => ({ method: 'preview', hint: '' }),
    useChatLoreStore: () => mocks.lore,
  };
});

import StarredSection from '../StarredSection.vue';

enableAutoUnmount(afterEach);

function makeNote(overrides: Partial<StarredNote> = {}): StarredNote {
  return {
    id: 'n1',
    entry_id: 'e1',
    lorebook_id: 'b1',
    book_scope: 'chat',
    title: 'Note 1',
    text: 'Note body',
    comment: 'A comment',
    enabled: true,
    missing: false,
    position: 0,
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
    spec: { ...variantDefaults('starred'), description: 'Note body' },
    created_at: 1,
    updated_at: 2,
    ...overrides,
  };
}

function resetLore(
  options: {
    starred?: StarredNote[];
    entries?: ChatLorebookEntry[];
    loading?: boolean;
    error?: any;
  } = {},
) {
  const lore = mocks.lore;
  lore.starred = options.starred ?? [];
  lore.entries = options.entries ?? [];
  lore.loading = options.loading ?? false;
  lore.error = options.error ?? null;
  lore.entriesLoading = {};
  lore.loadStarred.mockReset().mockResolvedValue([]);
  lore.loadBook.mockReset().mockResolvedValue(null);
  lore.createStarred.mockReset().mockResolvedValue(null);
  lore.updateStarred.mockReset().mockResolvedValue(null);
  lore.deleteStarred.mockReset().mockResolvedValue(false);
  lore.reorderStarred.mockReset().mockResolvedValue([]);
  lore.updateEntry.mockReset().mockResolvedValue(null);
  lore.clearError.mockReset().mockImplementation(() => {
    lore.error = null;
  });
}

function mountSection(props: { chatId?: string; showError?: boolean; locked?: boolean } = {}) {
  return mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () => h(StarredSection, { chatId: 'c1', ...props }),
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

beforeEach(() => {
  setActivePinia(createPinia());
  resetLore();
});

describe('StarredSection', () => {
  it('lists notes in (position, id) order with status, scope, missing, and spec badges', async () => {
    resetLore({
      starred: [
        makeNote({ id: 'n3', position: 0, missing: true, title: 'Missing note' }),
        makeNote({ id: 'n2', position: 1, enabled: false, book_scope: 'profile', title: 'Profile note' }),
        makeNote({ id: 'n1', position: 0, title: 'Chat note' }),
      ],
      entries: [
        makeEntry({
          id: 'e1',
          spec: {
            ...variantDefaults('lorebook'),
            description: 'Chat note body',
            transient: true,
            ignore_budget: true,
          },
        }),
      ],
    });
    const wrapper = mountSection();
    await flush();

    const rows = wrapper.findAll('[data-starred-note]');
    expect(rows.map((row) => row.attributes('data-starred-note'))).toEqual(['n1', 'n3', 'n2']);

    const chatRow = wrapper.find('[data-starred-note="n1"]');
    expect(chatRow.find('[data-slot="root"]').exists()).toBe(true);
    expect(chatRow.attributes('data-starred-missing')).toBe('false');
    expect(chatRow.find('[data-starred-badge-missing]').exists()).toBe(false);
    expect(chatRow.find('[data-starred-badge-enabled]').text()).toContain('Enabled');
    expect(chatRow.find('[data-starred-badge-scope-chat]').text()).toContain('Chat');
    expect(chatRow.find('[data-starred-badge-transient]').text()).toContain('Transient');
    expect(chatRow.find('[data-starred-badge-ignore-budget]').text()).toContain('Ignore budget');

    const missingRow = wrapper.find('[data-starred-note="n3"]');
    expect(missingRow.attributes('data-starred-missing')).toBe('true');
    expect(missingRow.find('[data-starred-badge-missing]').text()).toContain('Missing');
    expect(missingRow.find('[data-starred-toggle]').exists()).toBe(false);
    expect(missingRow.find('[data-starred-edit]').exists()).toBe(false);
    expect(missingRow.find('[data-starred-promote]').exists()).toBe(false);
    expect(missingRow.find('[data-starred-comment-edit]').exists()).toBe(false);
    expect(missingRow.find('[data-starred-move-up]').exists()).toBe(false);
    expect(missingRow.find('[data-starred-move-down]').exists()).toBe(false);
    expect(missingRow.find('[data-starred-remove]').exists()).toBe(true);
    expect(missingRow.find('[data-starred-missing-text]').exists()).toBe(true);

    const profileRow = wrapper.find('[data-starred-note="n2"]');
    expect(profileRow.find('[data-starred-badge-disabled]').text()).toContain('Disabled');
    expect(profileRow.find('[data-starred-badge-scope-profile]').text()).toContain('Profile');
    expect(profileRow.find('[data-starred-toggle]').exists()).toBe(true);
    expect(profileRow.find('[data-starred-comment-edit]').exists()).toBe(true);
    expect(profileRow.find('[data-starred-edit]').exists()).toBe(false);
    expect(profileRow.find('[data-starred-promote]').exists()).toBe(false);
  });

  it('validates quick-create title/text and posts the trimmed create payload', async () => {
    resetLore();
    mocks.lore.createStarred.mockResolvedValue(makeNote({ id: 'new' }));
    const wrapper = mountSection();
    await flush();

    await wrapper.find('[data-starred-create-open]').trigger('click');
    await flush();
    await wrapper.find('[data-starred-create]').trigger('click');
    await flush();
    expect(wrapper.find('[data-starred-create-error]').text()).toContain('Title is required');
    expect(mocks.lore.createStarred).not.toHaveBeenCalled();

    await wrapper.find('[data-starred-new-title]').setValue('  Quick note  ');
    await wrapper.find('[data-starred-create]').trigger('click');
    await flush();
    expect(wrapper.find('[data-starred-create-error]').text()).toContain('Text is required');
    expect(mocks.lore.createStarred).not.toHaveBeenCalled();

    await wrapper.find('[data-starred-new-title]').setValue('  Quick note  ');
    await wrapper.find('[data-starred-new-text]').setValue('  Note text  ');
    await wrapper.find('[data-starred-new-comment]').setValue('  Comment  ');
    await wrapper.find('[data-starred-create]').trigger('click');
    await flush();

    expect(mocks.lore.createStarred).toHaveBeenCalledTimes(1);
    expect(mocks.lore.createStarred).toHaveBeenCalledWith({
      entry_id: '',
      lorebook_id: '',
      book_scope: '',
      title: 'Quick note',
      text: 'Note text',
      comment: 'Comment',
      enabled: true,
    });
    expect(wrapper.find('[data-starred-create-error]').exists()).toBe(false);
    // Success closes the form; reopening starts blank.
    expect(wrapper.find('[data-starred-create-form]').exists()).toBe(false);
    await wrapper.find('[data-starred-create-open]').trigger('click');
    await flush();
    expect((wrapper.find('[data-starred-new-title]').element as HTMLInputElement).value).toBe('');
    expect((wrapper.find('[data-starred-new-text]').element as HTMLTextAreaElement).value).toBe('');
  });

  it('toggles enabled with the note revision CAS and disables row actions while saving', async () => {
    const note = makeNote({ id: 'n1', enabled: true, revision: 5 });
    resetLore({ starred: [note] });
    let resolveUpdate!: (value: any) => void;
    mocks.lore.updateStarred.mockReturnValue(
      new Promise((resolve) => {
        resolveUpdate = resolve;
      }),
    );
    const wrapper = mountSection();
    await flush();

    const row = wrapper.find('[data-starred-note="n1"]');
    await row.find('[data-starred-toggle]').trigger('click');
    await nextTick();

    expect(mocks.lore.updateStarred).toHaveBeenCalledWith('n1', {
      expected_revision: 5,
      enabled: false,
    });
    expect(row.find('[data-starred-remove]').attributes('disabled')).toBeDefined();
    expect(row.find('[data-starred-edit]').attributes('disabled')).toBeDefined();
    expect(row.find('[data-starred-toggle]').attributes('disabled')).toBeDefined();

    resolveUpdate(makeNote({ id: 'n1', enabled: false, revision: 6 }));
    await flush();
    expect(row.find('[data-starred-remove]').attributes('disabled')).toBeUndefined();
  });

  it('reorders notes by sending the full swapped id list and disables the ends', async () => {
    resetLore({
      starred: [
        makeNote({ id: 'n1', position: 0 }),
        makeNote({ id: 'n2', position: 1 }),
        makeNote({ id: 'n3', position: 2 }),
      ],
    });
    mocks.lore.reorderStarred.mockResolvedValue([]);
    const wrapper = mountSection();
    await flush();

    const first = wrapper.find('[data-starred-note="n1"]');
    const last = wrapper.find('[data-starred-note="n3"]');
    expect(first.find('[data-starred-move-up]').attributes('disabled')).toBeDefined();
    expect(last.find('[data-starred-move-down]').attributes('disabled')).toBeDefined();

    await first.find('[data-starred-move-down]').trigger('click');
    await flush();
    expect(mocks.lore.reorderStarred).toHaveBeenCalledWith(['n2', 'n1', 'n3']);

    await last.find('[data-starred-move-up]').trigger('click');
    await flush();
    expect(mocks.lore.reorderStarred).toHaveBeenLastCalledWith(['n1', 'n3', 'n2']);
  });

  it('shows Promote only for chat-scope notes whose entry is transient or ignores budget', async () => {
    resetLore({
      starred: [
        makeNote({ id: 'n1', entry_id: 'e1', lorebook_id: 'b1', book_scope: 'chat' }),
        makeNote({ id: 'n2', entry_id: 'e2', lorebook_id: 'b1', book_scope: 'chat' }),
        makeNote({ id: 'n3', entry_id: 'e3', lorebook_id: 'b1', book_scope: 'chat' }),
        makeNote({
          id: 'n4',
          entry_id: 'e1',
          lorebook_id: 'b1',
          book_scope: 'profile',
          title: 'Profile pin',
        }),
      ],
      entries: [
        makeEntry({
          id: 'e1',
          book_id: 'b1',
          spec: { ...variantDefaults('lorebook'), transient: true },
        }),
        makeEntry({
          id: 'e2',
          book_id: 'b1',
          spec: { ...variantDefaults('lorebook') },
        }),
        makeEntry({
          id: 'e3',
          book_id: 'b1',
          spec: { ...variantDefaults('lorebook'), ignore_budget: true },
        }),
      ],
    });
    mocks.lore.updateStarred.mockResolvedValue(makeNote({ id: 'n1' }));
    const wrapper = mountSection();
    await flush();

    const row1 = wrapper.find('[data-starred-note="n1"]');
    expect(row1.find('[data-starred-promote]').exists()).toBe(true);
    await row1.find('[data-starred-promote]').trigger('click');
    await flush();
    expect(mocks.lore.updateStarred).toHaveBeenCalledWith('n1', {
      expected_revision: 1,
      promote: true,
    });

    expect(wrapper.find('[data-starred-note="n2"] [data-starred-promote]').exists()).toBe(false);
    expect(wrapper.find('[data-starred-note="n3"] [data-starred-promote]').exists()).toBe(true);

    const profileRow = wrapper.find('[data-starred-note="n4"]');
    expect(profileRow.find('[data-starred-promote]').exists()).toBe(false);
    expect(profileRow.find('[data-starred-edit]').exists()).toBe(false);
    expect(profileRow.find('[data-starred-toggle]').exists()).toBe(true);
    expect(profileRow.find('[data-starred-comment-edit]').exists()).toBe(true);
    expect(profileRow.find('[data-starred-remove]').exists()).toBe(true);
  });

  it('confirms removal with underlying-entry copy and removes missing pins remove-only', async () => {
    resetLore({
      starred: [
        makeNote({ id: 'n1', title: 'Normal pin', revision: 3 }),
        makeNote({ id: 'n2', title: 'Dangling pin', missing: true, revision: 4 }),
      ],
    });
    mocks.lore.deleteStarred.mockResolvedValue(true);
    const wrapper = mountSection();
    await flush();

    await wrapper.find('[data-starred-note="n1"] [data-starred-remove]').trigger('click');
    await flush();
    const dialogText = () =>
      document.body.querySelector('[role="dialog"]')?.textContent ?? '';
    expect(dialogText()).toContain('The underlying lorebook entry stays in its lorebook');
    bodyButton('[data-confirm-dialog-confirm]')!.click();
    await flush();
    expect(mocks.lore.deleteStarred).toHaveBeenCalledWith('n1', 3);

    await wrapper.find('[data-starred-note="n2"] [data-starred-remove]').trigger('click');
    await flush();
    expect(dialogText()).toContain('missing starred note');
    expect(dialogText()).toContain('only removes the pin');
    bodyButton('[data-confirm-dialog-confirm]')!.click();
    await flush();
    expect(mocks.lore.deleteStarred).toHaveBeenLastCalledWith('n2', 4);
  });

  it('edits a chat-scope note by loading its book on demand, opening EntryEditor, and saving the full entry body', async () => {
    const entry = makeEntry({
      id: 'e1',
      book_id: 'b1',
      key: 'Note 1',
      position: 2,
      revision: 7,
      spec: { ...variantDefaults('starred'), description: 'Original note' },
    });
    const note = makeNote({
      id: 'n1',
      entry_id: 'e1',
      lorebook_id: 'b1',
      book_scope: 'chat',
      revision: 4,
    });
    resetLore({ starred: [note], entries: [] });
    mocks.lore.loadBook.mockImplementation(async (bookId: string) => {
      if (bookId !== 'b1') return null;
      mocks.lore.entries = [entry];
      return { book: { id: 'b1', name: 'Notes' }, entries: [entry] };
    });
    mocks.lore.updateEntry.mockResolvedValue(entry);
    const wrapper = mountSection();
    await flush();

    await wrapper.find('[data-starred-note="n1"] [data-starred-edit]').trigger('click');
    await flush();
    expect(mocks.lore.loadBook).toHaveBeenCalledWith('b1');
    expect(wrapper.find('[data-starred-editor] [data-entry-editor]').exists()).toBe(true);
    expect((wrapper.find('[data-entry-key]').element as HTMLInputElement).value).toBe('Note 1');
    expect((wrapper.find('[data-entry-description]').element as HTMLTextAreaElement).value).toBe(
      'Original note',
    );

    await wrapper.find('[data-entry-description]').setValue('Updated note');
    await flush();
    await wrapper.find('[data-footer-save]').trigger('click');
    await flush();

    expect(mocks.lore.updateEntry).toHaveBeenCalledTimes(1);
    expect(mocks.lore.updateEntry).toHaveBeenCalledWith('b1', 'e1', {
      expected_revision: 7,
      key: 'Note 1',
      position: 2,
      spec: normalizeLoreSpec(
        { ...(entry.spec as Record<string, unknown>), description: 'Updated note' },
        'starred',
        'Note 1',
      ),
    });
    expect(wrapper.find('[data-starred-editor]').exists()).toBe(false);
  });

  it('opens the editor directly when the entry is already mirrored and closes on Cancel without saving', async () => {
    const entry = makeEntry({
      id: 'e1',
      book_id: 'b1',
      key: 'Note 1',
      revision: 2,
      spec: { ...variantDefaults('starred'), description: 'Body' },
    });
    resetLore({ starred: [makeNote({ id: 'n1', entry_id: 'e1', lorebook_id: 'b1' })], entries: [entry] });
    const wrapper = mountSection();
    await flush();

    await wrapper.find('[data-starred-note="n1"] [data-starred-edit]').trigger('click');
    await flush();
    expect(mocks.lore.loadBook).not.toHaveBeenCalled();
    expect(wrapper.find('[data-starred-editor] [data-entry-editor]').exists()).toBe(true);

    await wrapper.find('[data-footer-cancel]').trigger('click');
    await flush();
    expect(wrapper.find('[data-starred-editor]').exists()).toBe(false);
    expect(mocks.lore.updateEntry).not.toHaveBeenCalled();
  });

  it('shows an inline editor error when the underlying chat entry cannot be loaded', async () => {
    resetLore({
      starred: [makeNote({ id: 'n1', entry_id: 'e1', lorebook_id: 'b1', book_scope: 'chat' })],
      entries: [],
    });
    mocks.lore.loadBook.mockResolvedValue(null);
    const wrapper = mountSection();
    await flush();

    await wrapper.find('[data-starred-note="n1"] [data-starred-edit]').trigger('click');
    await flush();
    expect(mocks.lore.loadBook).toHaveBeenCalledWith('b1');
    const alert = wrapper.find('[data-starred-editor-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('Underlying chat lorebook entry is unavailable');
    expect(wrapper.find('[data-entry-editor]').exists()).toBe(false);
    await wrapper.find('[data-starred-editor-close]').trigger('click');
    await flush();
    expect(wrapper.find('[data-starred-editor]').exists()).toBe(false);
  });

  it('edits profile-scope note comments with a revision CAS patch', async () => {
    resetLore({
      starred: [
        makeNote({
          id: 'n1',
          book_scope: 'profile',
          comment: 'Old comment',
          revision: 6,
          title: 'Profile pin',
        }),
      ],
    });
    mocks.lore.updateStarred.mockResolvedValue(
      makeNote({ id: 'n1', book_scope: 'profile', comment: 'New comment', revision: 7 }),
    );
    const wrapper = mountSection();
    await flush();

    await wrapper.find('[data-starred-note="n1"] [data-starred-comment-edit]').trigger('click');
    await flush();
    await wrapper.find('[data-starred-comment-input]').setValue('  New comment  ');
    await wrapper.find('[data-starred-comment-save]').trigger('click');
    await flush();

    expect(mocks.lore.updateStarred).toHaveBeenCalledWith('n1', {
      expected_revision: 6,
      comment: 'New comment',
    });
    expect(wrapper.find('[data-starred-comment-form]').exists()).toBe(false);
  });

  it('shows store errors inline with Retry (reloading starred and needed books) and Dismiss', async () => {
    const note = makeNote({ id: 'n1', book_scope: 'chat', lorebook_id: 'b1', entry_id: 'e1' });
    resetLore({
      starred: [note],
      entries: [makeEntry()],
      error: { message: 'Starred load failed', code: 'internal', requestId: 'req-1' },
    });
    mocks.lore.loadStarred.mockResolvedValue([note]);
    const wrapper = mountSection();
    await flush();

    const alert = wrapper.find('[data-starred-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('Starred load failed');
    expect(alert.text()).toContain('Request ID: req-1');

    await wrapper.find('[data-starred-error-retry]').trigger('click');
    await flush();
    expect(mocks.lore.clearError).toHaveBeenCalledTimes(1);
    expect(mocks.lore.loadStarred).toHaveBeenCalledWith('c1');
    expect(mocks.lore.loadBook).toHaveBeenCalledWith('b1');

    mocks.lore.error = { message: 'Another failure', code: 'internal' };
    await flush();
    expect(wrapper.find('[data-starred-error]').text()).toContain('Another failure');
    await wrapper.find('[data-starred-error-dismiss]').trigger('click');
    await flush();
    expect(mocks.lore.clearError).toHaveBeenCalledTimes(2);
    expect(wrapper.find('[data-starred-error]').exists()).toBe(false);
  });

  it('emits update:editing when its EntryEditor opens and closes', async () => {
    resetLore({
      starred: [makeNote({ id: 'n1', entry_id: 'e1', lorebook_id: 'b1' })],
      entries: [makeEntry({ id: 'e1', book_id: 'b1' })],
    });
    const wrapper = mountSection();
    await flush();
    const section = wrapper.findComponent(StarredSection);

    await wrapper.find('[data-starred-note="n1"] [data-starred-edit]').trigger('click');
    await flush();
    expect(wrapper.find('[data-starred-editor] [data-entry-editor]').exists()).toBe(true);
    expect(section.emitted('update:editing')).toEqual([[true]]);

    await wrapper.find('[data-footer-cancel]').trigger('click');
    await flush();
    expect(wrapper.find('[data-starred-editor]').exists()).toBe(false);
    expect(section.emitted('update:editing')).toEqual([[true], [false]]);
  });

  it('closes the inline comment editor and locks own mutations while its EntryEditor is open', async () => {
    const entry1 = makeEntry({
      id: 'e1',
      book_id: 'b1',
      spec: { ...variantDefaults('lorebook'), transient: true },
    });
    const entry2 = makeEntry({ id: 'e2', book_id: 'b1', key: 'Note 2' });
    resetLore({
      starred: [
        makeNote({ id: 'n1', entry_id: 'e1', lorebook_id: 'b1', position: 0 }),
        makeNote({ id: 'n2', entry_id: 'e2', lorebook_id: 'b1', title: 'Note 2', position: 1 }),
      ],
      entries: [entry1, entry2],
    });
    const wrapper = mountSection();
    await flush();

    await wrapper.find('[data-starred-note="n1"] [data-starred-comment-edit]').trigger('click');
    await flush();
    expect(wrapper.find('[data-starred-comment-form]').exists()).toBe(true);

    await wrapper.find('[data-starred-note="n1"] [data-starred-edit]').trigger('click');
    await flush();
    expect(wrapper.find('[data-starred-editor] [data-entry-editor]').exists()).toBe(true);
    expect(wrapper.find('[data-starred-comment-form]').exists()).toBe(false);

    const row = wrapper.find('[data-starred-note="n1"]');
    expect(row.find('[data-starred-toggle]').attributes('disabled')).toBeDefined();
    expect(row.find('[data-starred-promote]').attributes('disabled')).toBeDefined();
    expect(row.find('[data-starred-comment-edit]').attributes('disabled')).toBeDefined();
    expect(row.find('[data-starred-move-down]').attributes('disabled')).toBeDefined();
    expect(row.find('[data-starred-remove]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-starred-create-open]').attributes('disabled')).toBeUndefined();

    await wrapper.find('[data-footer-cancel]').trigger('click');
    await flush();
    expect(row.find('[data-starred-toggle]').attributes('disabled')).toBeUndefined();
    expect(row.find('[data-starred-move-down]').attributes('disabled')).toBeUndefined();
    expect(row.find('[data-starred-remove]').attributes('disabled')).toBeUndefined();
  });

  it('disables all mutation controls and closes the inline comment editor when locked', async () => {
    const lockedState = reactive({ locked: false });
    const entry = makeEntry({
      id: 'e1',
      book_id: 'b1',
      spec: { ...variantDefaults('lorebook'), transient: true },
    });
    resetLore({
      starred: [makeNote({ id: 'n1', entry_id: 'e1', lorebook_id: 'b1' })],
      entries: [entry],
    });
    const wrapper = mount(UApp, {
      props: { toaster: null },
      slots: {
        default: () => h(StarredSection, { chatId: 'c1', locked: lockedState.locked }),
      },
      attachTo: document.body,
    });
    await flush();

    await wrapper.find('[data-starred-create-open]').trigger('click');
    await flush();
    await wrapper.find('[data-starred-note="n1"] [data-starred-comment-edit]').trigger('click');
    await flush();
    expect(wrapper.find('[data-starred-comment-form]').exists()).toBe(true);

    lockedState.locked = true;
    await flush();
    expect(wrapper.find('[data-starred-comment-form]').exists()).toBe(false);
    const row = wrapper.find('[data-starred-note="n1"]');
    expect(row.find('[data-starred-toggle]').attributes('disabled')).toBeDefined();
    expect(row.find('[data-starred-promote]').attributes('disabled')).toBeDefined();
    expect(row.find('[data-starred-edit]').attributes('disabled')).toBeDefined();
    expect(row.find('[data-starred-comment-edit]').attributes('disabled')).toBeDefined();
    expect(row.find('[data-starred-remove]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-starred-new-title]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-starred-new-text]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-starred-new-comment]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-starred-create]').attributes('disabled')).toBeDefined();

    await row.find('[data-starred-edit]').trigger('click');
    await flush();
    expect(wrapper.find('[data-starred-editor]').exists()).toBe(false);
    expect(wrapper.findComponent(StarredSection).emitted('update:editing')).toBeUndefined();

    lockedState.locked = false;
    await flush();
    expect(row.find('[data-starred-toggle]').attributes('disabled')).toBeUndefined();
    expect(row.find('[data-starred-edit]').attributes('disabled')).toBeUndefined();
    expect(row.find('[data-starred-remove]').attributes('disabled')).toBeUndefined();
    expect(wrapper.find('[data-starred-create]').attributes('disabled')).toBeUndefined();
  });
});
