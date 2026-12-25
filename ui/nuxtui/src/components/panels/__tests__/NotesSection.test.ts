// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import type { VueWrapper } from '@vue/test-utils';
import { mountInApp } from '@/components/container/__tests__/mount';
import { lore, makeBook, makeEntry, makeNote, QUICK_BOOK, quickEntry, resetLore } from './lore-mock';
import { chooseItem, openMenu } from './menu';

vi.mock('@/stores', async () => (await import('./lore-mock')).storesMock());

import NotesSection from '../NotesSection.vue';

enableAutoUnmount(afterEach);
beforeEach(() => resetLore({ starred: [makeNote()], books: [QUICK_BOOK, makeBook()], entries: [quickEntry()] }));

const card = (section: VueWrapper, id = 'n1') => section.find(`[data-starred-note="${id}"]`);
const text = (section: VueWrapper, id = 'n1') => card(section, id).find<HTMLTextAreaElement>('textarea');

describe('NotesSection text', () => {
  it('hands every keystroke to the store and has no Save button', async () => {
    const section = mountInApp(NotesSection);
    await text(section).trigger('focus');
    await text(section).setValue('One');
    await text(section).setValue('One two');
    expect(lore.writeNote.mock.calls).toEqual([
      ['n1', { text: 'One' }],
      ['n1', { text: 'One two' }],
    ]);
    expect(section.findAll('button').map((button) => button.text())).not.toContain('Save');
  });

  it('keeps what is typed when the stored text changes, and shows the stored one after leaving', async () => {
    const section = mountInApp(NotesSection);
    await text(section).trigger('focus');
    await text(section).setValue('Mine');
    lore.notes = [makeNote({ text: 'Theirs', revision: 2 })];
    await nextTick();
    expect(text(section).element.value).toBe('Mine');
    await text(section).trigger('blur');
    await flushPromises();
    expect(text(section).element.value).toBe('Theirs');
  });

  it('puts the text back when a note is left empty', async () => {
    const section = mountInApp(NotesSection);
    await text(section).trigger('focus');
    await text(section).setValue('N');
    lore.notes = [makeNote({ text: 'N' })];
    await text(section).setValue('');
    await text(section).trigger('blur');
    await flushPromises();
    expect(lore.writeNote.mock.calls).toEqual([
      ['n1', { text: 'N' }],
      ['n1', { text: 'Note body' }],
    ]);
    expect(card(section).find('[data-note-hint]').text()).toContain('A note needs some text');
  });

  it('says how the save is doing and offers another try', async () => {
    const section = mountInApp(NotesSection);
    const edit = { id: 'n1', create: false, failed: false, offline: false, message: '' };
    const state = async (next: Record<string, unknown> | undefined) => {
      lore.notes = [makeNote(next ? { edit: next } : {})];
      await nextTick();
      return card(section).find('[data-note-state]').text();
    };
    expect(await state(edit)).toBe('Saving');
    expect(await state({ ...edit, offline: true })).toBe('Waiting for the connection');
    expect(await state(undefined)).toBe('Saved');
    await state({ ...edit, failed: true, message: 'Too long' });
    expect(card(section).find('[data-note-error]').text()).toContain('Not saved: Too long');
    await card(section).find('[data-note-error] button').trigger('click');
    expect(lore.writeNote).toHaveBeenCalledWith('n1', {});
  });
});

describe('NotesSection list', () => {
  it('adds a note that is stored with its first word, and drops one left empty', async () => {
    const section = mountInApp(NotesSection);
    const cards = () => section.findAll('[data-starred-note]');
    await section.find('[data-starred-create-open]').trigger('click');
    expect(cards()).toHaveLength(2);
    const id = cards()[1]!.attributes('data-starred-note')!;
    expect(document.activeElement).toBe(text(section, id).element);
    expect(lore.writeNote).not.toHaveBeenCalled();
    await cards()[1]!.trigger('focusout');
    expect(cards()).toHaveLength(1);

    await section.find('[data-starred-create-open]').trigger('click');
    const next = cards()[1]!.attributes('data-starred-note')!;
    await text(section, next).setValue('Rain');
    expect(lore.writeNote).toHaveBeenCalledWith(next, { text: 'Rain' });
    await cards()[1]!.trigger('focusout');
    expect(cards()).toHaveLength(2);
  });

  it('shows where a starred entry comes from, how it differs, and warns when it is not transient', async () => {
    resetLore({
      starred: [makeNote({ lorebook_id: 'b1' }), makeNote({ id: 'n2', entry_id: 'e2' })],
      books: [QUICK_BOOK, makeBook()],
      entries: [makeEntry(), quickEntry({ id: 'e2' })],
    });
    const section = mountInApp(NotesSection);
    expect(card(section).find('[data-starred-origin]').text()).toBe('From World');
    expect(card(section).findAll('[data-starred-difference]').map((badge) => badge.text())).toEqual(['Counts toward budget']);
    expect(card(section).find('[aria-label="About changing this note"]').exists()).toBe(true);
    expect(card(section).find('[data-note-title]').exists()).toBe(false);
    expect(card(section, 'n2').find('[aria-label="About changing this note"]').exists()).toBe(false);
    expect(card(section, 'n2').find('[data-starred-origin]').exists()).toBe(false);

    await openMenu(card(section).find('[data-starred-menu]'));
    await chooseItem('Make transient');
    expect(lore.updateEntry).toHaveBeenCalledWith('b1', 'e1', expect.objectContaining({ spec: expect.objectContaining({ transient: true }) }));
  });

  it('removes a star at once but asks before it deletes a note', async () => {
    resetLore({
      starred: [makeNote(), makeNote({ id: 'n2', entry_id: 'e2', lorebook_id: 'b1' })],
      books: [QUICK_BOOK, makeBook()],
      entries: [quickEntry(), makeEntry({ id: 'e2' })],
    });
    const section = mountInApp(NotesSection);
    await openMenu(card(section, 'n2').find('[data-starred-menu]'));
    await chooseItem('Remove star');
    expect(lore.deleteNote).toHaveBeenCalledTimes(1);

    await openMenu(card(section).find('[data-starred-menu]'));
    await chooseItem('Delete note');
    expect(lore.deleteNote).toHaveBeenCalledTimes(1);
    document.body.querySelector<HTMLElement>('[data-confirm-dialog-confirm]')!.click();
    await flushPromises();
    expect(lore.deleteNote).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'n1' }));
  });

  it('moves a note with its menu and switches it off', async () => {
    lore.starred = [makeNote(), makeNote({ id: 'n2', position: 1 }), makeNote({ id: 'n3', position: 2 })];
    lore.notes = lore.starred;
    const section = mountInApp(NotesSection);
    await openMenu(card(section).find('[data-starred-menu]'));
    await chooseItem('Move down');
    expect(lore.reorderStarred).toHaveBeenCalledWith(['n2', 'n1', 'n3']);
    await card(section).find('[data-starred-toggle]').trigger('click');
    await flushPromises();
    expect(lore.updateStarred).toHaveBeenCalledWith('n1', { expected_revision: 1, enabled: false });
  });

  it('offers to remove a star whose entry is gone', async () => {
    resetLore({ starred: [makeNote({ missing: true })] });
    const section = mountInApp(NotesSection);
    expect(card(section).text()).toContain('is gone');
    await card(section).find('[data-starred-remove]').trigger('click');
    expect(lore.deleteNote).toHaveBeenCalledTimes(1);
  });
});
