// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import type { VueWrapper } from '@vue/test-utils';
import { useToast } from '@nuxt/ui/composables/useToast';
import { mountInApp } from '@/components/container/__tests__/mount';
import { NORMAL_ENTRY_HINT } from '../lore-helpers';
import { attachBook, chat, collections, guided, lore, makeEntry, makeNote, resetLore, useParty, useUniverse } from './lore-mock';
import { chooseItem, openMenu } from './menu';
import { TYPING_PAUSE_MS } from '@/composables/use-auto-save';
import { useDraftsStore } from '@/stores/drafts';

vi.mock('@/stores', async () => (await import('./lore-mock')).storesMock());
vi.mock('@/app/open-in-app', async () => {
  const { openInApp } = await import('./lore-mock');
  return { useOpenInApp: () => openInApp };
});
// The list is virtual; here every row is drawn.
vi.mock('@/components/container/ListPane.vue', () => ({
  default: {
    props: ['rows'],
    template:
      '<div><slot name="leading" /><slot name="actions" /><slot name="search" /><template v-if="rows"><div v-for="item in rows" :key="item.id"><slot name="row" :item="item" /></div></template><slot v-else name="rows" /></div>',
  },
}));

import ChatLorebooks from '../ChatLorebooks.vue';

enableAutoUnmount(afterEach);
beforeEach(() => {
  resetLore({ entries: [makeEntry()] });
  useToast().clear();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
});

function mountView(source = 'chat', entry = ''): VueWrapper {
  const extra = { source, ...(entry && { entry }) };
  return mountInApp(ChatLorebooks, { props: { context: { surfaceId: 'chat.lorebooks', chatId: 'c1', extra } } });
}
const shown = (view: VueWrapper) => view.findAll('[data-lorebook-entry]').map((row) => row.attributes('data-lorebook-entry'));
const stored = (key: string) => chat.settings?.values[key];
async function click(view: VueWrapper, selector: string): Promise<void> {
  await view.get(selector).trigger('click');
  await flushPromises();
}

async function pause(): Promise<void> {
  await vi.advanceTimersByTimeAsync(TYPING_PAUSE_MS);
  await flushPromises();
}

describe('the entries of the chat itself', () => {
  it('searches them', async () => {
    lore.entries = [makeEntry(), makeEntry({ id: 'e2', key: 'Mira', position: 1 })];
    const view = mountView();
    expect(shown(view)).toEqual(['chat:e1', 'chat:e2']);
    await view.find('input[type="search"]').setValue('mir');
    expect(shown(view)).toEqual(['chat:e2']);
    await view.find('input[type="search"]').setValue('nothing');
    expect(view.find('[data-lorebooks-entries-empty]').text()).toBe('No entry matches.');
  });

  it('offers a drafted entry, also while there is none', async () => {
    lore.entries = [];
    const view = mountView();
    expect(view.find('[data-lorebooks-entries-empty]').text()).toContain('Empty so far');
    await click(view, '[data-lorebooks-guided-add]');
    expect(guided.openGuidedLoreEntry).toHaveBeenCalledWith({
      chatId: 'c1',
      id: 'c1',
      name: 'the lorebook of this chat',
      entries: [],
    });
  });

  it('switches one off and keeps the rest of it', async () => {
    await click(mountView(), '[data-entry-toggle="chat:e1"]');
    expect(lore.updateEntry).toHaveBeenCalledWith(
      'e1',
      expect.objectContaining({ expected_revision: 3, key: 'Harbor', spec: expect.objectContaining({ enabled: false, description: 'A cold port' }) }),
    );
    expect(chat.updateSettings).not.toHaveBeenCalled();
  });

  it('adds one at the end, which stays open beside the list', async () => {
    lore.createEntry.mockImplementation(async () => {
      const added = makeEntry({ id: 'e2', key: 'Mira' });
      lore.entries = [...lore.entries, added];
      return added;
    });
    const view = mountView();
    await click(view, '[data-lorebooks-add-entry]');
    await view.find('[data-entry-key]').setValue('Mira');
    await view.find('[data-entry-description]').setValue('Runs the inn');
    await click(view, '[data-footer-save]');
    expect(lore.createEntry).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'Mira', position: 1, spec: expect.objectContaining({ description: 'Runs the inn' }) }),
    );
    expect(view.find('[data-lorebooks-editor]').exists()).toBe(true);
    expect(view.find('[data-chat-entry-editor] h2').text()).toBe('Mira');
  });

  it('puts what is typed on top of a change from another window', async () => {
    const view = mountView();
    await click(view, '[data-entry-edit="chat:e1"]');
    await view.find('[data-entry-description]').setValue('Mine');
    lore.updateEntry.mockImplementationOnce(async () => {
      lore.error = { message: 'Changed', code: 'conflict', current: makeEntry({ revision: 8, key: 'Theirs' }) };
      return null;
    });
    lore.updateEntry.mockImplementationOnce(async (_id: string, body: object) => makeEntry({ ...body, revision: 9 }));
    await pause();
    expect(lore.updateEntry.mock.calls[0]![1]).toMatchObject({ expected_revision: 3 });
    expect(lore.updateEntry.mock.calls[1]![1]).toMatchObject({ expected_revision: 8, key: 'Theirs', spec: { description: 'Mine' } });
    expect(view.find<HTMLInputElement>('[data-entry-key]').element.value).toBe('Theirs');
    expect(view.find('[data-auto-save]').attributes('data-state')).toBe('saved');
  });

  it('saves the text while a trigger is not finished, and takes it back with Undo', async () => {
    lore.updateEntry.mockImplementation(async (_id: string, body: { expected_revision: number }) =>
      makeEntry({ ...body, revision: body.expected_revision + 1 }));
    const view = mountView();
    await click(view, '[data-entry-edit="chat:e1"]');
    const before = view.find<HTMLTextAreaElement>('[data-entry-description]').element.value;
    await view.find('[data-entry-description]').setValue('Mine');
    await pause();
    expect(lore.updateEntry).toHaveBeenCalledTimes(1);
    await click(view, '[data-auto-save-undo]');
    expect(lore.updateEntry.mock.calls[1]![1]).toMatchObject({ expected_revision: 4, spec: { description: before } });
    expect(view.find<HTMLTextAreaElement>('[data-entry-description]').element.value).toBe(before);

    await view.find('[data-entry-key]').setValue('');
    await pause();
    expect(lore.updateEntry).toHaveBeenCalledTimes(2);
    expect(view.find('[data-auto-save]').text()).toContain('check the marked field');
    await view.find('[data-entry-description]').setValue('Still saved');
    await pause();
    expect(lore.updateEntry.mock.calls[2]![1]).toMatchObject({ key: 'Harbor', spec: { description: 'Still saved' } });
    expect(view.find<HTMLInputElement>('[data-entry-key]').element.value).toBe('');
  });

  it('are saved as a lorebook of the library, once there are some', async () => {
    lore.copyToLibrary.mockResolvedValue({ results: [{ id: 'lb9', name: 'Night train' }] });
    const view = mountView();
    await openMenu(view.find('[data-lorebooks-book-menu]'));
    await chooseItem('Save as library lorebook');
    const [toast] = useToast().toasts.value;
    expect(toast?.description).toContain('"Night train"');
    expect(toast?.actions?.[0]?.label).toBe('Open in library');
  });

  it('asks before it deletes one', async () => {
    const view = mountView();
    await openMenu(view.find('[data-entry-menu="chat:e1"]'));
    await chooseItem('Delete entry');
    expect(lore.deleteEntry).not.toHaveBeenCalled();
    document.body.querySelector<HTMLElement>('[data-confirm-dialog-confirm]')!.click();
    await flushPromises();
    expect(lore.deleteEntry).toHaveBeenCalledWith('e1', 3);
  });
});

describe('the star', () => {
  it('changes nothing about the entry, and hints once for the profile when it is a normal one', async () => {
    lore.createStarred.mockResolvedValue(makeNote());
    const view = mountView();
    await click(view, '[data-entry-star="chat:e1"]');
    expect(lore.createStarred).toHaveBeenCalledWith({
      book_scope: 'chat',
      lorebook_id: '',
      entry_id: 'e1',
      title: '',
      text: '',
      comment: '',
    });
    expect(lore.updateEntry).not.toHaveBeenCalled();
    const [hint] = useToast().toasts.value;
    expect(hint?.description).toBe(NORMAL_ENTRY_HINT);

    // The offer in the hint is what changes the entry.
    (hint!.actions![0]!.onClick as (event?: unknown) => void)();
    await flushPromises();
    expect(lore.updateEntry).toHaveBeenCalledWith(
      'e1',
      expect.objectContaining({ spec: expect.objectContaining({ transient: true, ignore_budget: false }) }),
    );

    useToast().clear();
    await click(view, '[data-entry-star="chat:e1"]');
    expect(lore.createStarred).toHaveBeenCalledTimes(2);
    expect(useToast().toasts.value).toEqual([]);
  });

  it('gives no hint for a transient entry, one that joins by chance, or a star the server refused', async () => {
    lore.entries = [makeEntry({}, { transient: true })];
    lore.createStarred.mockResolvedValue(makeNote());
    const view = mountView();
    await click(view, '[data-entry-star="chat:e1"]');
    lore.entries = [makeEntry({}, { probability: 30 })];
    await flushPromises();
    await click(view, '[data-entry-star="chat:e1"]');
    lore.entries = [makeEntry()];
    lore.createStarred.mockResolvedValue(null);
    await flushPromises();
    await click(view, '[data-entry-star="chat:e1"]');
    expect(lore.createStarred).toHaveBeenCalledTimes(3);
    expect(useToast().toasts.value).toEqual([]);
  });

  it('goes away again without its entry', async () => {
    lore.starred = [makeNote()];
    lore.notes = lore.starred;
    const view = mountView();
    expect(view.find('[data-entry-star="chat:e1"]').attributes('aria-pressed')).toBe('true');
    await click(view, '[data-entry-star="chat:e1"]');
    expect(lore.deleteNote).toHaveBeenCalledWith(expect.objectContaining({ id: 'n1' }));
    expect(lore.createStarred).not.toHaveBeenCalled();
  });

  it('names an entry of the universe by its name and one of the library by its lorebook', async () => {
    useUniverse({ Reef: { transient: true } });
    attachBook('lb1', 'Town', ['Inn']);
    lore.createStarred.mockResolvedValue(makeNote());
    const view = mountView('*');
    await click(view, '[data-entry-star="card:Reef"]');
    await click(view, '[data-entry-star="book:lb1-Inn"]');
    expect(lore.createStarred.mock.calls.map(([body]) => [body.book_scope, body.lorebook_id, body.entry_id])).toEqual([
      ['universe', '', 'Reef'],
      ['profile', 'lb1', 'lb1-Inn'],
    ]);
  });
});

describe('the entries of the universe and of library lorebooks', () => {
  it('stand in one list with those of the chat, by where they come from', async () => {
    useUniverse({ Reef: {}, Fog: { enabled: false } });
    attachBook('lb1', 'Town', ['Inn']);
    const view = mountView('*');
    expect(shown(view)).toEqual(['chat:e1', 'card:Reef', 'card:Fog', 'book:lb1-Inn']);
    expect(view.findAll('[data-entry-source]').map((badge) => badge.text())).toEqual(['This chat', 'Tidelands', 'Tidelands', 'Town']);
    expect(shown(mountView('universe'))).toEqual(['card:Reef', 'card:Fog']);
    expect(shown(mountView('lb1'))).toEqual(['book:lb1-Inn']);
  });

  it('are changed for the chat only, by what differs, and go back with Reset', async () => {
    useUniverse({ Reef: { priority: 7 } });
    const view = mountView('universe');
    await click(view, '[data-entry-edit="card:Reef"]');
    expect(view.get('[data-chat-entry-inherited]').text()).toContain('for this chat only');
    await view.find('[data-entry-description]').setValue('Broken after the storm');
    await pause();
    expect(stored('lorebook.changes')).toEqual({
      'card:Reef': {
        name: 'Reef',
        book: 'universe',
        base: { description: 'About Reef', priority: 7 },
        spec: { description: 'Broken after the storm' },
      },
    });
    expect(view.text()).toContain('Broken after the storm');
    expect(view.find('[data-entry-changed]').exists()).toBe(true);
    expect(lore.createEntry).not.toHaveBeenCalled();

    await openMenu(view.find('[data-entry-menu="card:Reef"]'));
    await chooseItem('Reset');
    expect(stored('lorebook.changes')).toBeUndefined();
    expect(view.text()).toContain('About Reef');
  });

  it('saved as they were are no change', async () => {
    useUniverse({ Reef: {} });
    const view = mountView('universe', 'card:Reef');
    await flushPromises();
    await view.find('[data-entry-description]').setValue('x');
    await view.find('[data-entry-description]').setValue('About Reef');
    await pause();
    expect(stored('lorebook.changes')).toBeUndefined();
  });

  it('removed ones stay out until restored, with the change they had', async () => {
    const change = { name: 'Reef', book: 'universe', base: {}, spec: { description: 'Mine' } };
    useUniverse({ Reef: {}, Fog: {} }, { 'lorebook.changes': { 'card:Reef': change } });
    const view = mountView('universe');
    await openMenu(view.find('[data-entry-menu="card:Reef"]'));
    await chooseItem('Remove from this chat');
    expect(stored('lorebook.changes')).toEqual({ 'card:Reef': { ...change, removed: true } });
    expect(shown(view)).toEqual(['card:Fog']);

    expect(view.get('[data-lorebooks-show-removed]').text()).toContain('1 removed from this chat');
    await click(view, '[data-lorebooks-show-removed]');
    await click(view, '[data-entry-restore="card:Reef"]');
    expect(stored('lorebook.changes')).toEqual({ 'card:Reef': change });
  });

  it('are known by their id, so a new name brings none back and loses no change', async () => {
    useUniverse(
      { 'Great reef': {}, 'Sea fog': {} },
      {
        'lorebook.changes': {
          'card:Reef': { name: 'Reef', book: 'universe', base: {}, removed: true },
          'card:Fog': { name: 'Fog', book: 'universe', base: {}, spec: { description: 'Mine' } },
        },
      },
    );
    const [card] = collections.universes as { data: { lorebook: { id?: string }[] } }[];
    card!.data.lorebook.forEach((entry, i) => (entry.id = ['Reef', 'Fog'][i]));
    const view = mountView('universe');
    expect(shown(view)).toEqual(['card:Fog']);
    expect(view.text()).toContain('Sea fog');
    expect(view.text()).toContain('Mine');
  });

  it('that a new version of the card no longer has stay with their change, until Reset', async () => {
    const change = { name: 'Reef', book: 'universe', base: { description: 'Old' }, spec: { description: 'Mine' } };
    useUniverse({ Fog: {} }, { 'lorebook.changes': { 'card:Reef': change } });
    const view = mountView('universe');
    expect(shown(view)).toEqual(['card:Fog', 'card:Reef']);
    expect(view.get('[data-lorebook-entry="card:Reef"]').text()).toContain('Only in this chat now');
    expect(await openMenu(view.find('[data-entry-menu="card:Reef"]'))).toEqual(['Edit for this chat', 'Reset']);
    await chooseItem('Reset');
    expect(shown(view)).toEqual(['card:Fog']);
  });

  it('are switched for the chat, alone or all found at once', async () => {
    useUniverse({ Reef: {}, Fog: {}, Tide: { enabled: false } });
    const view = mountView('universe');
    expect(view.get('[data-lorebooks-on]').text()).toBe('2 of 3 on');
    await click(view, '[data-entry-toggle="card:Reef"]');
    expect(stored('toggles.lore_entries')).toEqual({ 'card:Reef': false });
    await click(view, '[data-lorebooks-all="on"]');
    expect(stored('toggles.lore_entries')).toEqual({ 'card:Tide': true });
    await view.find('input[type="search"]').setValue('fog');
    await click(view, '[data-lorebooks-all="off"]');
    expect(stored('toggles.lore_entries')).toEqual({ 'card:Tide': true, 'card:Fog': false });
  });
});

describe('the open entry', () => {
  const choice = () => useDraftsStore();
  beforeEach(() => {
    lore.entries = [makeEntry(), makeEntry({ id: 'e2', key: 'Mira', position: 1 })];
  });
  const name = (view: VueWrapper) => view.get('[data-chat-entry-editor] h2').text();

  it('is the one asked for, once it is read, and where the user is goes to a window of its own', async () => {
    lore.entries = [];
    const view = mountView('*', 'chat:e2');
    expect(view.find('[data-chat-entry-editor]').exists()).toBe(false);
    lore.entries = [makeEntry({ id: 'e2', key: 'Mira' })];
    await flushPromises();
    expect(name(view)).toBe('Mira');
    expect(view.emitted('place')!.at(-1)).toEqual([{ source: '*', entry: 'chat:e2' }]);
  });

  it('is saved before another one takes its place', async () => {
    lore.updateEntry.mockImplementation(async (_id: string, body: object) => makeEntry({ ...body, revision: 4 }));
    const view = mountView('chat', 'chat:e1');
    await flushPromises();
    await view.find('[data-entry-description]').setValue('Typed');
    await click(view, '[data-entry-edit="chat:e2"]');
    expect(lore.updateEntry).toHaveBeenCalledTimes(1);
    expect(name(view)).toBe('Mira');
  });

  it('asks before a new one that is not added yet is left', async () => {
    const view = mountView('chat');
    await click(view, '[data-lorebooks-add-entry]');
    await view.find('[data-entry-description]').setValue('Typed');
    await click(view, '[data-entry-edit="chat:e2"]');
    expect(view.find('[data-chat-entry-new]').exists()).toBe(true);
    choice().guardDiscard();
    await flushPromises();
    expect(name(view)).toBe('Mira');
    expect(lore.createEntry).not.toHaveBeenCalled();
  });

  it('follows a change made elsewhere, unless something is typed', async () => {
    const view = mountView('chat', 'chat:e1');
    await flushPromises();
    const text = () => view.find<HTMLTextAreaElement>('[data-entry-description]').element.value;
    lore.entries = [makeEntry({ revision: 4 }, { description: 'Theirs' })];
    await flushPromises();
    expect(text()).toBe('Theirs');
    await view.find('[data-entry-description]').setValue('Mine');
    lore.entries = [makeEntry({ revision: 5 }, { description: 'Later' })];
    await flushPromises();
    expect(text()).toBe('Mine');
  });
});

it('finds entries of the lorebooks that are not shown', async () => {
  useUniverse({ Reef: {} });
  const view = mountView('chat');
  await view.find('input[type="search"]').setValue('reef');
  expect(shown(view)).toEqual([]);
  await click(view, '[data-lorebooks-elsewhere]');
  expect(shown(view)).toEqual(['card:Reef']);
});

it('has the entries of the characters in the party, changed for this chat only', async () => {
  useParty({ mira: ['Lamp'] });
  const view = mountView('mira');
  expect(shown(view)).toEqual(['character:mira:Lamp']);
  await click(view, '[data-entry-toggle="character:mira:Lamp"]');
  expect(stored('toggles.lore_entries')).toEqual({ 'character:mira:Lamp': false });
});
