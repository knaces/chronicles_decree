// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import { defineComponent, h, provide } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { mountInApp } from '@/components/container/__tests__/mount';
import { attachBook, chat, collections, libraryEntries, profile, resetLore, useUniverse } from './lore-mock';

vi.mock('@/stores', async () => (await import('./lore-mock')).storesMock());

import TagAskers from '@/components/settings/regex/TagAskers.vue';
import { OPEN_CARD } from '@/composables/tag-partners';
import AskedTwice from '../AskedTwice.vue';
import TagReaders from '../TagReaders.vue';

enableAutoUnmount(afterEach);

const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:rest(.*)*', component: { template: '<div />' } }] });
const plugins = [router];
const ASKS = 'Include one <image>a few details</image> tag.';
const rule = (id: string, overrides: Record<string, unknown> = {}) => ({
  id, name: id, find: '<image>(.*?)</image>', replace: '', targets: ['to_user_response'], enabled: true, ...overrides,
});
const rules = (...response: unknown[]) => ({ rules: { request: [], response, display: [] } });
const plain = (text: string): string => text.replace(/\s+/g, ' ').trim();

beforeEach(() => resetLore());

describe('what reads a tag', () => {
  function read(props: Record<string, unknown>) {
    const view = mountInApp(TagReaders, { props, plugins });
    return view.findAll('[data-tag-reader]').map((line) => [line.attributes('data-tag-state'), plain(line.text())]);
  }

  it('names the rule, says when it is off, and when there is none', () => {
    profile.regex = rules(rule('pictures'));
    expect(read({ text: ASKS })).toEqual([['on', '<image> is read by the rule pictures.']]);
    profile.regex = rules(rule('pictures', { enabled: false }));
    expect(read({ text: ASKS })).toEqual([['off', '<image> stays in the reply as text, because this rule is off: pictures.']]);
    profile.regex = rules(rule('other', { find: '<map>' }));
    expect(read({ text: ASKS })[0]![0]).toBe('missing');
  });

  it('leads to the rule, knows the tags of the app, and is quiet otherwise', () => {
    profile.regex = rules(rule('pictures'));
    const view = mountInApp(TagReaders, { props: { text: ASKS }, plugins });
    expect(view.get('a').attributes('href')).toBe('/settings/regex?rule=pictures');
    expect(read({ text: '<choices>\nGo\n</choices>' })[0]![0]).toBe('app');
    expect(read({ text: 'Mention an <image> tag.' })).toEqual([]);
    // Rules that are not read yet are not called missing.
    profile.regex = null;
    expect(read({ text: ASKS })).toEqual([]);
  });

  it('knows the rules of the card, and what a chat switched off', () => {
    profile.regex = rules();
    expect(read({ text: ASKS, cardRegex: { response: [rule('mine')] } })).toEqual([
      ['on', '<image> is read by the rule mine (this card).'],
    ]);
    useUniverse({}, { 'regex.disabled': ['theirs'] });
    Object.assign((collections.universes[0] as { data: Record<string, unknown> }).data, { regex: { response: [rule('theirs')] } });
    expect(read({ text: ASKS, chatId: 'c1' })).toEqual([
      ['off', '<image> stays in the reply as text, because this rule is off: theirs (Tidelands).'],
    ]);
  });
});

describe('what asks for a tag', () => {
  it('names promptbook, lorebook and card entries', async () => {
    collections.promptbookEntries = [{ id: 'p1', name: 'Pictures', text: ASKS }, { id: 'p2', name: 'Other', text: 'Be brief.' }];
    collections.lorebooks = [{ id: 'b1', name: 'Sometimes' }];
    libraryEntries.b1 = [{ id: 'e1', key: 'Now and then', position: 0, spec: { description: ASKS } }];
    profile.values = { prompting: { promptbook: ['p1'] } };
    const view = mountInApp(TagAskers, { props: { tags: ['image'] }, plugins });
    await flushPromises();
    expect(plain(view.text())).toBe(
      'The AI is asked for <image> by Pictures (promptbook, in new chats), Now and then (Sometimes).',
    );
    expect(view.findAll('a').map((link) => link.attributes('href'))).toEqual(['/library/promptbook/p1', '/library/lorebooks/b1']);
  });

  it('knows the card that is open as it is in the editor, not as it is saved', async () => {
    collections.universes = [{ id: 'u1', name: 'Inn', data: { instructions: [{ name: 'Old', instructions: ASKS }] } }];
    const data = { post_instructions: [{ name: 'New', instructions: ASKS }] };
    const Editor = defineComponent(() => {
      provide(OPEN_CARD, () => ({ id: 'u1', data }));
      return () => h(TagAskers, { tags: ['image'] });
    });
    const view = mountInApp(Editor, { plugins });
    await flushPromises();
    expect(plain(view.text())).toBe('The AI is asked for <image> by New (this card).');
  });

  it('says when nothing does', () => {
    expect(plain(mountInApp(TagAskers, { props: { tags: ['map'] }, plugins }).text())).toContain('Nothing in your promptbook');
  });
});

describe('asked for twice', () => {
  it('names a promptbook entry and a lore entry that are both on', async () => {
    collections.promptbookEntries = [{ id: 'p1', name: 'Pictures', text: ASKS }];
    attachBook('b1', 'Sometimes', ['Now and then']);
    libraryEntries.b1 = [{ id: 'e1', key: 'Now and then', position: 0, spec: { description: ASKS } }];
    const values = { ...chat.settings!.values, 'promptbook.refs': ['p1'] };
    chat.settings = { values };
    const texts = () => mountInApp(AskedTwice, { props: { chatId: 'c1' } }).element.parentElement!.querySelectorAll('[data-asked-twice]');
    const shown = texts();
    expect(shown).toHaveLength(1);
    expect(plain(shown[0]!.textContent!)).toContain('Pictures (Promptbook) and Now and then (Sometimes)');
    document.body.innerHTML = '';
    chat.settings = { values: { ...values, 'toggles.lore_entries': { 'book:e1': false } } };
    expect(texts()).toHaveLength(0);
  });
});
