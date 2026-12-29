// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import type { VueWrapper } from '@vue/test-utils';
import { useToast } from '@nuxt/ui/composables/useToast';
import { mountInApp } from '@/components/container/__tests__/mount';
import { attachBook, chat, collections, lore, makeEntry, makeNote, openInApp, quickEntry, resetLore, useParty, useUniverse } from './lore-mock';
import { chooseItem, openMenu } from './menu';

vi.mock('@/stores', async () => (await import('./lore-mock')).storesMock());
vi.mock('@/app/open-in-app', async () => {
  const { openInApp } = await import('./lore-mock');
  return { useOpenInApp: () => openInApp };
});

import StarredSection from '../StarredSection.vue';
import { openNotes } from '@/composables/starred-notes';

enableAutoUnmount(afterEach);
beforeEach(() => resetLore({ starred: [makeNote()], entries: [quickEntry()] }));

/** With every note open, as most of these tests need it. */
function mountOpen(): VueWrapper {
  openNotes.value = { c1: lore.notes.map(({ id }) => id) };
  return mountInApp(StarredSection);
}

const card = (section: VueWrapper, id = 'n1') => section.find(`[data-starred-note="${id}"]`);
const text = (section: VueWrapper, id = 'n1') => card(section, id).find<HTMLTextAreaElement>('textarea');

describe('StarredSection text', () => {
  it('hands every keystroke to the store and has no Save button', async () => {
    const section = mountOpen();
    await text(section).trigger('focus');
    await text(section).setValue('One');
    await text(section).setValue('One two');
    expect(lore.writeNote.mock.calls).toEqual([
      ['n1', { text: 'One' }, undefined],
      ['n1', { text: 'One two' }, undefined],
    ]);
    expect(section.findAll('button').map((button) => button.text())).not.toContain('Save');
  });

  it('keeps what is typed when the stored text changes, and shows the stored one after leaving', async () => {
    const section = mountOpen();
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
    const section = mountOpen();
    await text(section).trigger('focus');
    await text(section).setValue('N');
    lore.notes = [makeNote({ text: 'N' })];
    await text(section).setValue('');
    await text(section).trigger('blur');
    await flushPromises();
    expect(lore.writeNote.mock.calls).toEqual([
      ['n1', { text: 'N' }, undefined],
      ['n1', { text: 'Note body' }, undefined],
    ]);
    expect(card(section).find('[data-note-hint]').text()).toContain('A note needs some text');
  });

  it('says how the save is doing and offers another try', async () => {
    const section = mountOpen();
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

describe('StarredSection list', () => {
  it('adds a note that is stored with its first word, and drops one left empty', async () => {
    const section = mountOpen();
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
    expect(lore.writeNote).toHaveBeenCalledWith(next, { text: 'Rain' }, undefined);
    await cards()[1]!.trigger('focusout');
    expect(cards()).toHaveLength(2);
  });

  it('shows where a starred entry comes from, how it differs, and warns when it is not transient', async () => {
    resetLore({
      starred: [
        makeNote({ entry_id: 'Reef', book_scope: 'universe', title: 'Reef', text: '' }),
        makeNote({ id: 'n2' }),
        makeNote({ id: 'n3', entry_id: 'lb1-Inn', book_scope: 'profile', lorebook_id: 'lb1' }),
      ],
      entries: [quickEntry()],
    });
    const change = { name: 'Reef', book: 'universe', base: {}, spec: { description: 'Broken' } };
    useUniverse({ Reef: {} }, { 'lorebook.changes': { 'card:Reef': change } });
    attachBook('lb1', 'Town', ['Inn']);
    const section = mountOpen();
    expect(card(section).find('[data-starred-origin]').text()).toBe('From Tidelands, changed for this chat');
    expect(text(section).element.value).toBe('Broken');
    expect(text(section).element.readOnly).toBe(true);
    expect(card(section).findAll('[data-starred-difference]').map((badge) => badge.text())).toEqual(['Not transient', 'Ignore budget off']);
    expect(card(section).find('[data-starred-difference]').attributes('title')).toContain('another updated copy');
    expect(card(section, 'n2').find('[data-starred-origin]').exists()).toBe(false);
    expect(card(section, 'n3').find('[data-starred-origin]').text()).toBe('From Town');

    expect(await openMenu(card(section).find('[data-starred-menu]'))).not.toContain('Delete note');
    await chooseItem('Switch to transient');
    expect(chat.settings?.values['lorebook.changes']).toMatchObject({
      'card:Reef': { spec: { description: 'Broken', transient: true } },
    });
    await card(section).find('[data-starred-toggle]').trigger('click');
    await flushPromises();
    expect(chat.settings?.values['toggles.lore_entries']).toEqual({ 'card:Reef': false });
    expect(lore.updateStarred).not.toHaveBeenCalled();
  });

  it('takes a star away with one click, and says where the entry stays', async () => {
    useToast().clear();
    const section = mountOpen();
    await card(section).find('[data-entry-star]').trigger('click');
    await flushPromises();
    expect(lore.deleteNote).toHaveBeenCalledWith(expect.objectContaining({ id: 'n1' }));
    const [said] = useToast().toasts.value;
    expect(said?.description).toBe('It stays in the lorebook of this chat.');
    (said!.actions![0]!.onClick as () => void)();
    expect(openInApp).toHaveBeenCalledWith('/chat/c1/lorebooks?entry=chat%3Ae1');
  });

  it('asks before it deletes a note with its entry', async () => {
    const section = mountOpen();
    await openMenu(card(section).find('[data-starred-menu]'));
    await chooseItem('Delete note');
    expect(lore.deleteNote).not.toHaveBeenCalled();
    document.body.querySelector<HTMLElement>('[data-confirm-dialog-confirm]')!.click();
    await flushPromises();
    expect(lore.deleteNote).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'n1' }), true);
  });

  it('says when the starred entries are not sent because the lorebook of the chat is off', () => {
    chat.settings = { values: { 'toggles.lorebook': { chat: false } } };
    expect(mountOpen().find('[data-starred-off]').exists()).toBe(true);
  });

  it('offers to restore a starred entry that was removed from the chat', async () => {
    resetLore({ starred: [makeNote({ entry_id: 'Reef', book_scope: 'universe' })] });
    useUniverse({ Reef: {} }, { 'lorebook.changes': { 'card:Reef': { name: 'Reef', book: 'universe', base: {}, removed: true } } });
    const section = mountOpen();
    expect(card(section).text()).toContain('"Reef" is removed from this chat.');
    await card(section).find('[data-starred-restore]').trigger('click');
    await flushPromises();
    expect(chat.settings?.values).toEqual({ universe_id: 'u1' });
  });

  it('names an entry after its star, without a second way to all its settings', async () => {
    const section = mountOpen();
    expect(section.find('h2').text()).toBe('Starred');
    expect(section.find('[data-starred-create-open]').text()).toBe('Add note');
    expect(await openMenu(card(section).find('[data-starred-menu]'))).toEqual(['Show in Lorebooks', 'Comment for yourself', 'Delete note']);
  });

  it('moves a note with its grip and switches it off', async () => {
    lore.starred = [makeNote(), makeNote({ id: 'n2', position: 1 }), makeNote({ id: 'n3', position: 2 })];
    lore.notes = lore.starred;
    const section = mountOpen();
    await card(section).find('[data-drag-grip]').trigger('keydown', { key: 'ArrowDown' });
    expect(lore.reorderStarred).toHaveBeenCalledWith(['n2', 'n1', 'n3'], 'c1');
    await card(section).find('[data-starred-toggle]').trigger('click');
    await flushPromises();
    expect(lore.updateStarred).toHaveBeenCalledWith('n1', { expected_revision: 1, enabled: false });
  });

  it('offers to remove a star whose entry is gone', async () => {
    resetLore({ starred: [makeNote({ missing: true })] });
    const section = mountOpen();
    expect(card(section).text()).toContain('no longer in this chat');
    await card(section).find('[data-starred-remove]').trigger('click');
    expect(lore.deleteNote).toHaveBeenCalledTimes(1);
  });
});

describe('Advanced settings of a starred entry', () => {
  const advanced = (section: VueWrapper) => card(section).find('[data-starred-advanced]');
  const state = (section: VueWrapper) => card(section).find('[data-starred-settings-state]').text();
  async function open(section: VueWrapper): Promise<void> {
    await advanced(section).trigger('click');
    await flushPromises();
  }
  async function pass(ms = 400): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
    await flushPromises();
  }
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    lore.patchEntry.mockImplementation(async (id: string, change: (spec: unknown) => never) => {
      lore.entries = lore.entries.map((entry) => (entry.id === id ? { ...entry, spec: change(entry.spec) } : entry));
      return lore.entries[0];
    });
  });
  afterEach(() => vi.useRealTimers());

  it('is closed at first and has the settings of the entry form, without what the card has', async () => {
    const section = mountOpen();
    expect(advanced(section).attributes('aria-expanded')).toBe('false');
    expect(section.find('[data-entry-editor]').exists()).toBe(false);
    await open(section);
    expect(advanced(section).attributes('aria-expanded')).toBe('true');
    for (const there of ['priority', 'transient', 'ignore-budget', 'triggers']) {
      expect(section.find(`[data-entry-${there}]`).exists(), there).toBe(true);
    }
    for (const gone of ['key', 'description', 'mode', 'enabled', 'compress']) {
      expect(section.find(`[data-entry-${gone}]`).exists(), gone).toBe(false);
    }
    expect(section.find('[data-footer-save]').exists()).toBe(false);
  });

  it('saves a chance as it is set, over text saved meanwhile, and says it on the closed card', async () => {
    const section = mountOpen();
    await open(section);
    await section.find('[data-trigger-step="probability"] [data-step-switch]').trigger('click');
    await section.find<HTMLInputElement>('[data-entry-probability]').setValue('3');
    await section.find<HTMLInputElement>('[data-entry-probability]').setValue('30');
    expect(state(section)).toBe('Saving');
    expect(lore.patchEntry).not.toHaveBeenCalled();
    lore.entries = [quickEntry({ spec: { ...(lore.entries[0]!.spec as object), description: 'Typed meanwhile', enabled: false } })];
    await pass();
    expect(state(section)).toBe('Saved');
    expect(lore.patchEntry).toHaveBeenCalledTimes(1);
    expect(lore.entries[0]!.spec).toMatchObject({ probability: 30, description: 'Typed meanwhile', enabled: false, transient: true });
    await open(section);
    expect(section.find('[data-entry-editor]').exists()).toBe(false);
    expect(card(section).find('[data-starred-difference]').text()).toBe('30% chance');
  });

  it('keeps a change that is not valid to itself, and saves at once when the part is closed', async () => {
    const section = mountOpen();
    await open(section);
    await section.find('[data-trigger-step="probability"] [data-step-switch]').trigger('click');
    await section.find<HTMLInputElement>('[data-entry-probability]').setValue('300');
    await pass();
    expect(state(section)).toContain('Not saved yet');
    expect(lore.patchEntry).not.toHaveBeenCalled();
    await section.find<HTMLInputElement>('[data-entry-probability]').setValue('40');
    await open(section);
    expect(lore.entries[0]!.spec).toMatchObject({ probability: 40 });
  });

  it('offers another try when a change could not be saved', async () => {
    lore.patchEntry.mockResolvedValueOnce(null);
    const section = mountOpen();
    await open(section);
    await section.find('[data-entry-ignore-budget]').trigger('click');
    await pass();
    expect(state(section)).toBe('Not saved');
    await section.find('[data-starred-settings-retry]').trigger('click');
    await flushPromises();
    expect(state(section)).toBe('Saved');
    expect(lore.entries[0]!.spec).toMatchObject({ ignore_budget: false });
  });

  it('changes an entry of the universe for this chat only', async () => {
    resetLore({ starred: [makeNote({ entry_id: 'Reef', book_scope: 'universe' })] });
    useUniverse({ Reef: {} });
    const section = mountOpen();
    await open(section);
    expect(section.find('[data-starred-settings]').text()).toContain('for this chat only. Tidelands keeps its own version');
    await section.find<HTMLInputElement>('[data-entry-priority]').setValue('500');
    await pass();
    expect(chat.settings?.values['lorebook.changes']).toMatchObject({ 'card:Reef': { spec: { priority: 500 } } });
    expect(lore.patchEntry).not.toHaveBeenCalled();
  });
});

describe('Folded notes', () => {
  const shown = (section: VueWrapper) => section.findAll('[data-starred-list] textarea').length;
  beforeEach(() => {
    lore.starred = [makeNote({ text: '\n  Rain all week\nmore' }), makeNote({ id: 'n2', entry_id: 'e2', title: 'Table' })];
    lore.notes = lore.starred;
    lore.entries = [quickEntry(), quickEntry({ id: 'e2', key: 'Table' })];
    openNotes.value = {};
  });

  it('are one row with the first line, and stay as they were left for each chat', async () => {
    const section = mountInApp(StarredSection);
    expect(shown(section)).toBe(0);
    expect(card(section).find('[data-starred-first-line]').text()).toBe('Rain all week');
    await card(section).find('[data-starred-fold]').trigger('click');
    expect(shown(section)).toBe(1);
    expect(shown(mountInApp(StarredSection))).toBe(1);
    chat.activeChatId = lore.activeChatId = 'c2';
    expect(shown(mountInApp(StarredSection))).toBe(0);
    lore.activeChatId = 'c1';
  });

  it('open and close all at once, and a new one starts open', async () => {
    const section = mountInApp(StarredSection);
    await section.find('[data-starred-fold-all]').trigger('click');
    expect(shown(section)).toBe(2);
    await section.find('[data-starred-fold-all]').trigger('click');
    expect(shown(section)).toBe(0);
    await section.find('[data-starred-create-open]').trigger('click');
    expect(shown(section)).toBe(1);
  });

  it('say when the last prompt went without them', async () => {
    chat.contextPreview = { lore_activation: { dropped: ['Table'] } };
    const section = mountInApp(StarredSection);
    expect(card(section).find('[data-starred-warning]').exists()).toBe(false);
    expect(card(section, 'n2').find('[data-starred-warning]').text()).toBe('Did not fit');
  });
});

describe('Notes about a character', () => {
  const groups = (section: VueWrapper) =>
    section.findAll('[data-starred-group]').map((group) => [group.get('h3').text(), group.findAll('[data-starred-note]').length]);

  it('are under their name, below those of the chat, and rest while they are away', async () => {
    useParty({ mira: [] });
    collections.characters = [...collections.characters, { id: 'tom', name: 'Tom', data: {} }];
    resetNotes();
    const section = mountInApp(StarredSection);
    expect(groups(section)).toEqual([
      ['This chat', 1],
      ['Mira', 1],
      ['Tom not in the party', 1],
    ]);
    expect(card(section, 'n3').find('[data-starred-warning]').text()).toBe('Not in the party');
    expect(card(section, 'n2').find('[data-starred-warning]').exists()).toBe(false);
  });

  function resetNotes(): void {
    lore.starred = [makeNote(), makeNote({ id: 'n2', entry_id: 'e2' }), makeNote({ id: 'n3', entry_id: 'e3' })];
    lore.notes = lore.starred;
    lore.entries = [
      quickEntry(),
      quickEntry({ id: 'e2', key: 'Limp', character_id: 'mira' }),
      quickEntry({ id: 'e3', key: 'Debt', character_id: 'tom' }),
    ];
  }

  it('are entries of the chat that name whom they are about', async () => {
    useParty({ mira: [] });
    const section = mountInApp(StarredSection);
    await section.find('[data-starred-create-open="mira"]').trigger('click');
    const added = section.find('[data-starred-group="mira"] [data-starred-note]');
    await added.find('textarea').setValue('Limps');
    expect(lore.writeNote).toHaveBeenCalledWith(added.attributes('data-starred-note'), { text: 'Limps' }, 'mira');
  });

  it('wait with a name until there is a text to save it with', async () => {
    const section = mountInApp(StarredSection);
    await section.find('[data-starred-create-open=""]').trigger('click');
    const added = section.findAll('[data-starred-note]').at(-1)!;
    await added.find('input').setValue('Debt');
    expect(lore.writeNote).not.toHaveBeenCalled();
    await added.find('textarea').setValue('Owes Tom');
    expect(lore.writeNote.mock.lastCall?.[1]).toEqual({ title: 'Debt', text: 'Owes Tom' });
  });
});
