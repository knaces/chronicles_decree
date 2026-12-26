// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import { useToast } from '@nuxt/ui/composables/useToast';
import { mountInApp } from '@/components/container/__tests__/mount';
import { NOT_TRANSIENT_HINT } from '../lore-helpers';
import { chat, guided, lore, makeBook, makeEntry, makeNote, makeSize, resetLore } from './lore-mock';
import { chooseItem, openMenu } from './menu';

vi.mock('@/stores', async () => (await import('./lore-mock')).storesMock());
// The list is virtual; here every row is drawn.
vi.mock('@/components/container/ListPane.vue', () => ({
  default: {
    props: ['rows'],
    template:
      '<div><slot name="leading" /><slot name="actions" /><slot name="search" /><template v-if="rows"><div v-for="item in rows" :key="item.id"><slot name="row" :item="item" /></div></template><slot v-else name="rows" /></div>',
  },
}));

import ChatLorebookView from '../ChatLorebookView.vue';

enableAutoUnmount(afterEach);
beforeEach(() => {
  resetLore({ books: [makeBook()], entries: [makeEntry()] });
  useToast().clear();
});

const mountView = (book = makeBook()) => mountInApp(ChatLorebookView, { props: { book } });

describe('ChatLorebookView', () => {
  it("shows what the book holds beside the chat's lore limit, and marks a large Ignore budget", async () => {
    const view = mountView(
      makeBook({
        size: makeSize({
          entries: 140,
          tokens: 18204,
          always_entries: 12,
          always_tokens: 3120,
          ignore_budget_entries: 3,
          ignore_budget_tokens: 903,
        }),
      }),
    );
    const lines = () => view.get('[data-lorebook-size]').text();
    expect(lines()).toContain('140 entries, about 18.2k tokens, about 130 each');
    expect(lines()).toContain('Always active: 12 entries, about 3.1k tokens, about 260 each');
    expect(lines()).toContain('Ignore budget: 3 entries, about 900 tokens, about 300 each');
    expect(lines()).not.toContain('lore limit');

    chat.contextPreview = { budget: { mcw: 32000, lore_ceiling: 4800 } };
    await flushPromises();
    expect(lines()).toContain("(this chat's lore limit: about 4.8k)");
    expect(view.find('[data-lorebook-size-large]').exists()).toBe(false);

    chat.contextPreview = { budget: { mcw: 8000, lore_ceiling: 1200 } };
    await flushPromises();
    expect(view.get('[data-lorebook-size-large]').attributes('title')).toBe(
      'Together they can take 11% of the context.',
    );
  });

  it('searches the entries of this book and goes back', async () => {
    lore.entries = [makeEntry(), makeEntry({ id: 'e2', key: 'Mira', position: 1 }), makeEntry({ id: 'other', book_id: 'b2' })];
    const view = mountView();
    const shown = () => view.findAll('[data-lorebook-entry]').map((row) => row.attributes('data-lorebook-entry'));
    expect(shown()).toEqual(['e1', 'e2']);
    await view.find('input[type="search"]').setValue('mir');
    expect(shown()).toEqual(['e2']);
    await view.find('input[type="search"]').setValue('nothing');
    expect(view.find('[data-lorebooks-entries-empty]').text()).toBe('No entry matches.');
    await view.find('[data-lorebooks-back]').trigger('click');
    expect(view.emitted('back')).toHaveLength(1);
  });

  it('offers a drafted entry for this book, also while it is empty', async () => {
    lore.entries = [];
    const view = mountView();
    await view.find('[data-lorebooks-guided-add]').trigger('click');
    expect(guided.openGuidedLoreEntry).toHaveBeenCalledWith({ chatId: 'c1', id: 'b1', name: 'World', entries: [] });
  });

  it('switches an entry off and keeps the rest of it', async () => {
    const view = mountView();
    await view.find('[data-entry-toggle="e1"]').trigger('click');
    await flushPromises();
    expect(lore.updateEntry).toHaveBeenCalledWith(
      'b1',
      'e1',
      expect.objectContaining({ expected_revision: 3, key: 'Harbor', spec: expect.objectContaining({ enabled: false, description: 'A cold port' }) }),
    );
  });

  it('stars an entry without changing it, and hints when it is not transient', async () => {
    lore.createStarred.mockResolvedValue(makeNote());
    const view = mountView();
    await view.find('[data-entry-star="e1"]').trigger('click');
    await flushPromises();
    expect(lore.createStarred).toHaveBeenCalledWith({
      book_scope: 'chat',
      lorebook_id: 'b1',
      entry_id: 'e1',
      title: '',
      text: '',
      comment: '',
    });
    expect(lore.updateEntry).not.toHaveBeenCalled();
    const [hint] = useToast().toasts.value;
    expect(hint?.description).toBe(NOT_TRANSIENT_HINT);

    // The offer in the hint is what changes the entry.
    const action = hint!.actions![0]!;
    (action.onClick as (event?: unknown) => void)();
    await flushPromises();
    expect(lore.updateEntry).toHaveBeenCalledWith(
      'b1',
      'e1',
      expect.objectContaining({ spec: expect.objectContaining({ transient: true, ignore_budget: false }) }),
    );
  });

  it('says nothing for a transient entry or a star the server refused', async () => {
    lore.entries = [makeEntry({}, { transient: true })];
    lore.createStarred.mockResolvedValue(makeNote());
    const view = mountView();
    await view.find('[data-entry-star="e1"]').trigger('click');
    await flushPromises();
    lore.entries = [makeEntry()];
    lore.createStarred.mockResolvedValue(null);
    await flushPromises();
    await view.find('[data-entry-star="e1"]').trigger('click');
    await flushPromises();
    expect(lore.createStarred).toHaveBeenCalledTimes(2);
    expect(useToast().toasts.value).toEqual([]);
  });

  it('takes the star away again', async () => {
    lore.starred = [makeNote({ lorebook_id: 'b1' })];
    const view = mountView();
    expect(view.find('[data-entry-star="e1"]').attributes('aria-pressed')).toBe('true');
    await view.find('[data-entry-star="e1"]').trigger('click');
    await flushPromises();
    expect(lore.deleteNote).toHaveBeenCalledWith(expect.objectContaining({ id: 'n1' }));
    expect(lore.createStarred).not.toHaveBeenCalled();
  });

  it('adds an entry at the end of the book in the place of the list', async () => {
    lore.createEntry.mockResolvedValue(makeEntry({ id: 'e2' }));
    const view = mountView();
    await view.find('[data-lorebooks-add-entry]').trigger('click');
    expect(view.find('[data-lorebooks-editor]').exists()).toBe(true);
    await view.find('[data-entry-key]').setValue('Mira');
    await view.find('[data-entry-description]').setValue('Runs the inn');
    await view.find('[data-footer-save]').trigger('click');
    await flushPromises();
    expect(lore.createEntry).toHaveBeenCalledWith(
      'b1',
      expect.objectContaining({ key: 'Mira', position: 1, spec: expect.objectContaining({ description: 'Runs the inn' }) }),
    );
    expect(view.find('[data-lorebooks-editor]').exists()).toBe(false);
  });

  it('does not replace a change from another window unless saved again', async () => {
    const view = mountView();
    await view.find('[data-entry-edit="e1"]').trigger('click');
    await view.find('[data-entry-description]').setValue('Mine');
    lore.entries = [makeEntry({ revision: 8 }, { description: 'Theirs' })];
    lore.updateEntry.mockImplementationOnce(async () => {
      lore.error = { message: 'Changed', code: 'conflict' };
      return null;
    });
    await view.find('[data-footer-save]').trigger('click');
    await flushPromises();
    expect(lore.updateEntry.mock.calls[0]![2]).toMatchObject({ expected_revision: 3 });
    expect(view.find('[data-chat-entry-error]').text()).toContain('changed somewhere else');

    lore.updateEntry.mockResolvedValue(makeEntry({ revision: 9 }));
    await view.find('[data-footer-save]').trigger('click');
    await flushPromises();
    expect(lore.updateEntry.mock.calls[1]![2]).toMatchObject({ expected_revision: 8 });
    expect(view.find('[data-lorebooks-editor]').exists()).toBe(false);
  });

  it('asks before it deletes an entry or the lorebook', async () => {
    const view = mountView();
    await openMenu(view.find('[data-entry-menu="e1"]'));
    await chooseItem('Delete entry');
    expect(lore.deleteEntry).not.toHaveBeenCalled();
    document.body.querySelector<HTMLElement>('[data-confirm-dialog-confirm]')!.click();
    await flushPromises();
    expect(lore.deleteEntry).toHaveBeenCalledWith('b1', 'e1', 3);

    await openMenu(view.find('[data-lorebooks-book-menu]'));
    await chooseItem('Delete lorebook');
    document.body.querySelector<HTMLElement>('[data-confirm-dialog-confirm]')!.click();
    await flushPromises();
    expect(lore.deleteBook).toHaveBeenCalledWith('b1', 1);
    expect(view.emitted('back')).toHaveLength(1);
  });
});
