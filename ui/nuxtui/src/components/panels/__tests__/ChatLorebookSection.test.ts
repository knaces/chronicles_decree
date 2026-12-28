// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import type { Component } from 'vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import { useToast } from '@nuxt/ui/composables/useToast';
import { mountInApp } from '@/components/container/__tests__/mount';
import { attachBook, chat, collections, makeEntry, makeSize, resetLore, useUniverse } from './lore-mock';

vi.mock('@/stores', async () => (await import('./lore-mock')).storesMock());

import ChatLorebookSection from '../ChatLorebookSection.vue';

enableAutoUnmount(afterEach);
beforeEach(() => {
  resetLore();
  useToast().clear();
});

describe('ChatLorebookSection', () => {
  it('always shows the lorebook of the chat, also while it is empty', async () => {
    const section = mountInApp(ChatLorebookSection);
    expect(section.findAll('[data-lorebook-book]').map((row) => row.text())).toEqual(['Lorebook of this chat0 entries']);
    await section.find('[data-lorebooks-select="chat"]').trigger('click');
    expect(section.emitted('open')).toEqual([['chat']]);
    await section.find('[data-lorebooks-new-entry]').trigger('click');
    expect(section.emitted('add')).toHaveLength(1);
  });

  it('lists the universe and attached lorebooks beside it', () => {
    resetLore({ entries: [makeEntry()], size: makeSize({ entries: 1, tokens: 12 }) });
    useUniverse({ Reef: {}, Fog: { enabled: false } });
    attachBook('lb1', 'Town', ['Inn']);
    const section = mountInApp(ChatLorebookSection);
    expect(section.findAll('[data-lorebook-book]').map((row) => row.text())).toEqual([
      'Lorebook of this chat1 entry, about 12 tokens',
      'TidelandsFrom the universe1 of 2 on',
      'TownFrom your library1 of 1 on',
    ]);
  });

  it('switches the lorebook of the chat and of the universe on and off', async () => {
    useUniverse({ Reef: {} }, { 'toggles.lorebook': { universe: false } });
    const section = mountInApp(ChatLorebookSection);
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
    const section = mountInApp(ChatLorebookSection);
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
    const section = mountInApp(ChatLorebookSection);
    section.findComponent(USelectMenu as Component).vm.$emit('update:modelValue', 'lb1');
    await flushPromises();
    expect(chat.settings?.values['lorebook.refs']).toEqual(['lb1']);
  });

  it('opens nothing while a note is being edited', () => {
    const section = mountInApp(ChatLorebookSection, { props: { locked: true } });
    expect(section.find('[data-lorebooks-select="chat"]').attributes('disabled')).toBeDefined();
  });
});
