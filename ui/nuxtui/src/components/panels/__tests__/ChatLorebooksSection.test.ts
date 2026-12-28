// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import { mountInApp } from '@/components/container/__tests__/mount';
import { chat, collections, lore, makeBook, makeEntry, makeNote, makeSize, QUICK_BOOK, quickEntry, resetLore } from './lore-mock';

vi.mock('@/stores', async () => (await import('./lore-mock')).storesMock());

import ChatLorebooksSection from '../ChatLorebooksSection.vue';

enableAutoUnmount(afterEach);
beforeEach(() => resetLore());

describe('ChatLorebooksSection', () => {
  it('lists each book with its size, without the storage of quick notes, and opens one', async () => {
    resetLore({
      books: [
        QUICK_BOOK,
        makeBook({ size: makeSize({ entries: 1, tokens: 12 }) }),
        makeBook({ id: 'b2', name: 'People', size: makeSize({ entries: 140, tokens: 18204 }) }),
      ],
      entries: [quickEntry({ id: 'q1' }), makeEntry(), makeEntry({ id: 'e2', book_id: 'b2' }), makeEntry({ id: 'e3', book_id: 'b2' })],
      starred: [makeNote({ entry_id: 'q1' })],
    });
    const section = mountInApp(ChatLorebooksSection);
    expect(section.findAll('[data-lorebook-book]').map((row) => row.text())).toEqual([
      'World1 entry, about 12 tokens',
      'People140 entries, about 18.2k tokens',
    ]);
    await section.find('[data-lorebooks-select="b2"]').trigger('click');
    expect(section.emitted('open')).toEqual([['b2']]);
  });

  it('switches a book and the lorebook of the universe on and off for the chat', async () => {
    resetLore({ books: [makeBook()] });
    chat.settings = { values: { universe_id: 'u1', 'toggles.lorebook': { universe: false } } };
    collections.universes = [{ id: 'u1', data: { lorebook: [{}, {}] } }];
    const section = mountInApp(ChatLorebooksSection);
    expect(section.find('[data-shared-lorebook="universe"]').text()).toContain('2 entries');
    const state = (id: string) => section.find(`[data-lorebook-switch="${id}"]`).attributes('aria-checked');
    expect([state('universe'), state('b1')]).toEqual(['false', 'true']);
    await section.find('[data-lorebook-switch="b1"]').trigger('click');
    expect(chat.updateSettings).toHaveBeenCalledWith({ 'toggles.lorebook': { universe: false, b1: false } });
  });

  it('lists the lorebooks attached from the library, to open', () => {
    chat.settings = { values: { 'lorebook.refs': ['lb1', 'gone'] } };
    collections.lorebooks = [{ id: 'lb1', name: 'Town', size: makeSize({ entries: 1 }) }];
    const section = mountInApp(ChatLorebooksSection);
    expect(section.findAll('[data-shared-lorebook]').map((row) => row.text())).toEqual(['Town1 entry']);
  });

  it('opens nothing while a note is being edited', () => {
    resetLore({ books: [makeBook()] });
    const section = mountInApp(ChatLorebooksSection, { props: { locked: true } });
    expect(section.find('[data-lorebooks-select="b1"]').attributes('disabled')).toBeDefined();
  });

  it('asks for a name, shows a refusal beside it, and opens the book it made', async () => {
    const section = mountInApp(ChatLorebooksSection);
    expect(section.find('[data-lorebooks-empty]').exists()).toBe(true);
    await section.find('[data-lorebooks-new]').trigger('click');
    await flushPromises();
    expect(document.activeElement).toBe(section.find('[data-lorebooks-new-name] input, input[data-lorebooks-new-name]').element);

    await section.find('[data-lorebooks-create-form]').trigger('submit');
    expect(section.find('[data-lorebooks-create-error]').text()).toBe('Give the lorebook a name');
    expect(lore.createBook).not.toHaveBeenCalled();

    await section.find('input').setValue('  Ports ');
    lore.createBook.mockImplementation(async () => {
      lore.error = { message: 'Name is taken' };
      return null;
    });
    await section.find('[data-lorebooks-create-form]').trigger('submit');
    await flushPromises();
    expect(lore.createBook).toHaveBeenCalledWith('Ports');
    expect(section.find('[data-lorebooks-create-error]').text()).toBe('Name is taken');

    lore.createBook.mockResolvedValue(makeBook({ id: 'b9' }));
    await section.find('[data-lorebooks-create-form]').trigger('submit');
    await flushPromises();
    expect(section.emitted('open')).toEqual([['b9']]);
    expect(section.find('[data-lorebooks-create-form]').exists()).toBe(false);
  });
});
