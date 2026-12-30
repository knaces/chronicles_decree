// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import type { DefineComponent } from 'vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import { mountInApp } from '@/components/container/__tests__/mount';
import { chat, collections, resetLore } from './lore-mock';

const { openInApp, settings } = vi.hoisted(() => ({
  openInApp: vi.fn(),
  settings: { loaded: true, effectiveValues: {} as Record<string, unknown>, ensureLoaded: vi.fn() },
}));
vi.mock('@/composables/profile-form-helpers', () => ({ promptbookOptionLabel: ({ name }: { name: string }) => name }));
vi.mock('@/stores', async () => ({
  ...(await (await import('./lore-mock')).storesMock()),
  useChatsStore: () => ({ get: () => undefined }),
  useSettingsStore: () => settings,
  scenarioLabel: (name: string) => name,
}));
vi.mock('@/app/open-in-app', () => ({ useOpenInApp: () => openInApp }));
vi.mock('@/composables/chat-characters', () => ({
  characterInstructions: () => [],
  useChatCharacters: () => ({ value: [] }),
}));

import ChatSettingsPromptsTab from '@/components/settings/ChatSettingsPromptsTab.vue';
import PromptsPanel from '../PromptsPanel.vue';

enableAutoUnmount(afterEach);

const entry = (id: string, name: string) => ({ id, name, display_name: name, text: `${name} text` });
const book = collections as unknown as Record<string, unknown>;

function open(values: Record<string, unknown>) {
  chat.settings = { values };
  return mountInApp(ChatSettingsPromptsTab, { props: { chatId: 'c1' } });
}

function openPanel(values: Record<string, unknown>) {
  chat.settings = { values };
  return mountInApp(PromptsPanel, { props: { context: { surfaceId: 'chat.prompts', chatId: 'c1' } } });
}

beforeEach(() => {
  resetLore();
  chat.activeChatId = 'c1';
  Object.assign(book, {
    promptbookEntries: [entry('p1', 'Core'), entry('p2', 'Style'), entry('p3', 'Choices')],
    loaded: { promptbook: true },
    loading: { promptbook: false },
    errors: { promptbook: null },
    refresh: vi.fn(),
  });
});

describe('PromptsPanel', () => {
  it('switches the entries of the chat, with the required instructions folded, and edits nothing', async () => {
    const set = (name: string, required: boolean) => ({ name, instructions: `${name} text`, required });
    collections.universes = [{ id: 'u1', name: 'Port', data: { instructions: [set('Rules', true), set('Mood', false)] } }];
    const panel = openPanel({ universe_id: 'u1', 'promptbook.refs': ['p1'] });
    const always = panel.find('[data-prompts-always]');
    expect(always.text()).toContain('Always on (1)');
    expect(panel.findAll('[data-prompt-row]').map((row) => row.attributes('data-prompt-row'))).toEqual(['Mood', 'p1']);
    await always.find('button').trigger('click');
    expect(always.find('[data-prompt-row="Rules"]').exists()).toBe(true);
    expect(panel.find('[data-prompts-add], [data-prompt-remove], [data-drag-grip]').exists()).toBe(false);
    await panel.find('[data-prompt-row="p1"] [data-reading-switch]').trigger('click');
    await flushPromises();
    expect(chat.updateSettings).toHaveBeenCalledWith({ 'toggles.promptbook': { p1: false } });
    await panel.find('[data-prompts-settings]').trigger('click');
    expect(openInApp).toHaveBeenCalledWith('/chat/c1/settings?tab=prompts');
  });
});

describe('the Prompts tab of Chat settings', () => {
  it('marks what differs from a new chat and resets it', async () => {
    settings.effectiveValues = { prompting: { promptbook: ['p1'] } };
    const same = open({ 'promptbook.refs': ['p1'] });
    expect(same.find('[data-prompts-reset-entries]').exists()).toBe(false);
    const tab = open({ 'promptbook.refs': ['p1'], 'toggles.promptbook': { p1: false } });
    expect(tab.find('[data-prompt-row="p1"]').text()).toContain('Changed');
    await tab.find('[data-prompts-reset-entries]').trigger('click');
    await flushPromises();
    expect(chat.updateSettings).toHaveBeenCalledWith({}, { clear: ['promptbook.refs', 'toggles.promptbook'] });
  });


  it('adds an entry the chat does not use yet', async () => {
    const panel = open({ 'promptbook.refs': ['p2'] });
    const menu = panel.findComponent(USelectMenu as unknown as DefineComponent<{ items: { value: string }[]; multiple: boolean }>);
    expect(menu.props('items').map(({ value }) => value)).toEqual(['p1', 'p3']);
    // The menu stays open for more; one picked during a save waits for it.
    expect(menu.props('multiple')).toBe(true);
    menu.vm.$emit('update:modelValue', ['p3']);
    menu.vm.$emit('update:modelValue', ['p1']);
    await flushPromises();
    expect(chat.updateSettings).toHaveBeenCalledTimes(2);
    expect(chat.updateSettings).toHaveBeenCalledWith({ 'promptbook.refs': ['p2', 'p3'] });
  });

  it('moves an entry in the order of the prompt', async () => {
    const panel = open({ 'promptbook.refs': ['p1', 'p2', 'p3'] });
    await panel.find('[data-prompt-row="p2"]').element.parentElement!
      .querySelector('[data-drag-grip]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    await flushPromises();
    expect(chat.updateSettings).toHaveBeenCalledWith({ 'promptbook.refs': ['p2', 'p1', 'p3'] });
  });

  it('takes an entry out together with its switch', async () => {
    const panel = open({ 'promptbook.refs': ['p1', 'p2'], 'toggles.promptbook': { p1: false } });
    await panel.findAll('[data-prompt-remove]')[0]!.trigger('click');
    await flushPromises();
    expect(chat.updateSettings).toHaveBeenCalledWith({ 'promptbook.refs': ['p2'] }, { clear: ['toggles.promptbook'] });
  });

  it('shows an entry switched off by its name, and one that was deleted without a switch', async () => {
    const panel = open({ 'promptbook.refs': ['p1', 'old'], 'toggles.promptbook': { Core: false } });
    const row = (key: string) => panel.find(`[data-prompt-row="${key}"]`);
    expect(row('p1').find('[data-reading-switch]').attributes('aria-checked')).toBe('false');
    expect(row('old').text()).toContain('Deleted entry');
    expect(row('old').find('[data-reading-switch]').exists()).toBe(false);
    await row('p1').find('[data-reading-switch]').trigger('click');
    await flushPromises();
    expect(chat.updateSettings).toHaveBeenCalledWith({}, { clear: ['toggles.promptbook'] });
  });

  it('offers to load the promptbook again when that failed', async () => {
    book.errors = { promptbook: { message: 'Promptbook failed', requestId: 'req-pb' } };
    const panel = open({ 'promptbook.refs': [] });
    const alert = panel.find('[data-prompts-error]');
    expect(alert.text()).toContain('Request ID: req-pb');
    await alert.findAll('button').find((button) => button.text() === 'Retry')!.trigger('click');
    expect(book.refresh).toHaveBeenCalledWith('promptbook');
  });
});
