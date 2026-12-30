// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import type { Component } from 'vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import { useToast } from '@nuxt/ui/composables/useToast';
import { mountInApp } from '@/components/container/__tests__/mount';
import { attachBook, chat, collections, makeEntry, resetLore, templates, useParty, useUniverse } from './lore-mock';

vi.mock('@/stores', async () => (await import('./lore-mock')).storesMock());

import LoreSources from '../LoreSources.vue';

enableAutoUnmount(afterEach);
beforeEach(() => {
  resetLore();
  useToast().clear();
});

const mountSources = () => mountInApp(LoreSources, { props: { selected: '*' } });

describe('LoreSources', () => {
  const lines = (view: ReturnType<typeof mountSources>, group: string) =>
    view.findAll(`[data-lore-source-group="${group}"] [data-lorebook-book]`).map((row) => row.text());

  it('groups the lorebooks by where they come from, with how many entries are on', async () => {
    resetLore({ entries: [makeEntry()] });
    useUniverse({ Reef: {}, Fog: { enabled: false } });
    attachBook('lb1', 'Town', ['Inn']);
    useParty({ mira: ['Lamp'], tom: [] });
    const view = mountSources();
    expect(lines(view, 'all')).toEqual(['All entries4 of 5 on']);
    expect(lines(view, 'chat')).toEqual(['Lorebook of this chat1 of 1 on']);
    expect(lines(view, 'universe')).toEqual(['Tidelands1 of 2 on']);
    expect(lines(view, 'attached')).toEqual(['Town1 of 1 on']);
    expect(lines(view, 'characters')).toEqual(['Mira1 of 1 on', 'TomNo entries']);
    await view.find('[data-lorebooks-select="tom"]').trigger('click');
    expect(view.emitted('select')).toEqual([['tom']]);
  });

  it('keeps empty groups in sight, but no characters without a party', () => {
    const view = mountSources();
    expect(view.get('[data-lore-source-group="universe"]').text()).toContain('no universe');
    expect(view.get('[data-lore-source-group="attached"]').text()).toContain('None from your library yet');
    expect(view.find('[data-lore-source-group="characters"]').exists()).toBe(false);
    expect(view.find('[data-lore-source-group="changes"]').exists()).toBe(false);
  });

  it('switches the lorebook of the chat and of the universe on and off', async () => {
    useUniverse({ Reef: {} }, { 'toggles.lorebook': { universe: false } });
    const section = mountSources();
    const state = (id: string) => section.find(`[data-lorebook-switch="${id}"]`).attributes('aria-checked');
    expect([state('universe'), state('chat')]).toEqual(['false', 'true']);
    await section.find('[data-lorebook-switch="chat"]').trigger('click');
    await flushPromises();
    expect(chat.settings?.values['toggles.lorebook']).toEqual({ universe: false, chat: false });
  });

  it('stops using a library lorebook, keeps what the chat changed in it, and can undo', async () => {
    attachBook('lb1', 'Town', ['Inn']);
    const changes = { 'book:lb1-Inn': { name: 'Inn', book: 'lb1', base: {}, spec: { description: 'Mine' } } };
    chat.settings = { values: { ...chat.settings!.values, 'lorebook.changes': changes } };
    const section = mountSources();
    await section.find('[data-lorebooks-detach="lb1"]').trigger('click');
    await flushPromises();
    expect(chat.settings?.values).toEqual({ 'lorebook.changes': changes });
    expect(section.find('[data-lorebook-book="lb1"]').exists()).toBe(false);
    (useToast().toasts.value[0]!.actions![0]!.onClick as () => void)();
    await flushPromises();
    expect(chat.settings?.values['lorebook.refs']).toEqual(['lb1']);
  });

  it('attaches one from the library', async () => {
    collections.lorebooks = [{ id: 'lb1', name: 'Town' }];
    const section = mountSources();
    section.findComponent(USelectMenu as Component).vm.$emit('update:modelValue', 'lb1');
    await flushPromises();
    expect(chat.settings?.values['lorebook.refs']).toEqual(['lb1']);
    expect(section.emitted('select')).toEqual([['lb1']]);
    // The button is an action: it never shows what was picked.
    expect(section.get('[data-lorebooks-attach]').text()).toBe('Attach a lorebook');
  });

  it('offers a shipped lorebook until it is in the library, and adds it there first', async () => {
    collections.lorebooks = [{ id: 'lb1', name: 'Town' }];
    templates.catalog = {
      lorebooks: [
        { name: '7L7_Sometimes', display_name: 'Sometimes', description: 'By chance.', imported: false },
        { name: '7L7_Known', display_name: 'Known', imported: true },
      ],
    };
    const menu = mountSources().findComponent(USelectMenu as Component);
    const items = (menu.props() as { items: { value: string; label: string }[][] }).items;
    expect(items.map((group) => group.map(({ label }) => label))).toEqual([
      ['Town'],
      ['Comes with the app, added to your library', 'Sometimes'],
    ]);
    // Refused by the server: nothing is attached.
    menu.vm.$emit('update:modelValue', items[1]![1]!.value);
    await flushPromises();
    expect(chat.settings?.values['lorebook.refs']).toBeUndefined();

    templates.import.mockImplementation(async () => {
      collections.lorebooks = [...collections.lorebooks, { id: 'lb2', name: '7L7_Sometimes' }];
      return { tally: {} };
    });
    menu.vm.$emit('update:modelValue', items[1]![1]!.value);
    await flushPromises();
    expect(templates.import).toHaveBeenLastCalledWith({ universes: [], characters: [], lorebooks: ['7L7_Sometimes'], mode: 'skip' });
    expect(chat.settings?.values['lorebook.refs']).toEqual(['lb2']);
  });
});
