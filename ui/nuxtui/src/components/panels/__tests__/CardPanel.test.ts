// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import { mountInApp } from '@/components/container/__tests__/mount';
import { chat, collections, makeEntry, openInApp, resetLore, useUniverse } from './lore-mock';

vi.mock('@/stores', async () => (await import('./lore-mock')).storesMock());
vi.mock('@/app/open-in-app', async () => {
  const { openInApp } = await import('./lore-mock');
  return { useOpenInApp: () => openInApp };
});
const showPanel = vi.hoisted(() => vi.fn());
vi.mock('@/components/chat/chat-panel-drawer', () => ({ useChatPanelToggle: () => ({ showPanel }) }));
vi.mock('@/components/library/ReaderDialog.vue', () => ({ default: { template: '<i />' } }));
vi.mock('@/components/media/ScenarioCover.vue', () => ({ default: { template: '<i />' } }));

import CardPanel from '../CardPanel.vue';

enableAutoUnmount(afterEach);
beforeEach(() => {
  resetLore({ entries: [makeEntry()] });
  useUniverse({ Reef: {}, Fog: { enabled: false } });
  const [card] = collections.universes as [{ data: object }];
  collections.universes = [
    {
      ...card,
      created_by: 'Ada',
      version: '',
      tags: ['sea', 'calm'],
      data: { ...card.data, note: 'Play it slowly', instructions: [{ required: true }, {}], post_instructions: [{}] },
    },
  ];
});

it('has one line to the home of the instructions and one to the lorebook, and no switches', async () => {
  const panel = mountInApp(CardPanel);
  expect(panel.findAll('[data-card-open]').map((line) => line.text())).toEqual([
    '3 instructions, 2 optional',
    'Lorebooks of this chat (2 of 3 on)',
  ]);
  expect(panel.find('[role="switch"]').exists()).toBe(false);
  await panel.find('[data-card-open="chat.lorebooks"]').trigger('click');
  await panel.find('[data-card-open="chat.prompts"]').trigger('click');
  expect(showPanel.mock.calls).toEqual([['c1', 'chat.prompts']]);
  expect(openInApp).toHaveBeenCalledWith('/chat/c1/lorebooks');
  expect(panel.text()).toContain('Changes the card for every chat that uses it.');
  expect(chat.updateSettings).not.toHaveBeenCalled();
});

it('keeps the note and metadata of the card closed, without tokens or empty fields', async () => {
  const about = mountInApp(CardPanel).get('[data-card-about]');
  const button = about.get('button');
  expect(button.attributes('aria-expanded')).toBe('false');
  await button.trigger('click');
  await flushPromises();
  expect(about.get('[data-card-note]').text()).toBe("Creator's notesPlay it slowly");
  expect(about.findAll('dt').map((name) => name.text())).toEqual(['Created by', 'Tags']);
  expect(about.text()).not.toContain('token');
});

it('says when the card no longer has the scenario of the chat', async () => {
  const gone = () => panel.find('[data-card-scenario-gone]').exists();
  chat.settings = { values: { ...chat.settings?.values, scenario: 'Night' } };
  const [card] = collections.universes as [{ data: object }];
  const panel = mountInApp(CardPanel);
  expect(gone()).toBe(true);
  collections.universes = [{ ...card, data: { ...card.data, scenarios: [{ name: 'Night' }] } }];
  await flushPromises();
  expect(gone()).toBe(false);
});
