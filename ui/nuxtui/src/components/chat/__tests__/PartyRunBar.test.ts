// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PartyRunBar from '../PartyRunBar.vue';

const mocks = vi.hoisted(() => ({ chat: null as any, party: null as any }));

const showPanel = vi.hoisted(() => vi.fn());
vi.mock('../chat-panel-drawer', () => ({ useChatPanelToggle: () => ({ showPanel }) }));
vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  mocks.chat = reactive({ isGenerating: false, error: null, party: null as any });
  mocks.party = reactive({ view: null as any, run: null as any, brakes: null as any });
  return { useChatStore: () => mocks.chat, usePartyRunStore: () => mocks.party };
});

const show = (view: object, paused: string | null = null) => {
  mocks.party.run = { paused };
  mocks.party.view = view;
};

describe('PartyRunBar', () => {
  beforeEach(() => {
    mocks.chat.isGenerating = false;
    mocks.chat.party = { members: [{ id: 'm1' }] };
    Object.assign(mocks.party, {
      chatId: 'c1',
      brakes: { readingSpeed: 240, waitForMe: false, replyLimit: 10, cutOnPause: false },
      watching: vi.fn(async () => undefined),
      skipGap: vi.fn(),
      worldReacts: vi.fn(),
      setBrakes: vi.fn(async () => true),
    });
  });

  it('counts the break down, and can skip it', async () => {
    show({ state: 'gap', name: 'Bob', seconds: 7, done: 20 });
    const bar = mount(PartyRunBar);
    expect(bar.find('[data-party-run-status]').text()).toBe('Bob is next in 7 s');
    // Read aloud once, not every second.
    expect(bar.find('[role="status"]').text()).toBe('Bob is next');
    expect(mocks.party.watching).toHaveBeenCalled();
    await bar.find('[data-party-run-now]').trigger('click');
    expect(mocks.party.skipGap).toHaveBeenCalledOnce();
  });

  it('says why it stands still', async () => {
    show({ state: 'paused', reason: 'user', name: 'Bob', error: null, seconds: 0 }, 'user');
    const bar = mount(PartyRunBar);
    const status = () => bar.find('[data-party-run-status]').text();
    expect(status()).toBe('Paused. Bob would be next.');

    show({ state: 'paused', reason: 'user', name: 'Bob', error: null, seconds: 4 }, 'user');
    await flushPromises();
    expect(status()).toBe('Paused. Bob is next, 4 s after you go on.');
    show({ state: 'paused', reason: 'limit', name: '', error: null }, 'limit');
    await flushPromises();
    expect(status()).toBe('Paused after 10 replies without you');
    show({ state: 'paused', reason: 'error', name: '', error: 'No key.' }, 'error');
    await flushPromises();
    expect(status()).toBe('Paused: No key.');
  });

  it('asks the world to react, not while a reply is written', async () => {
    show({ state: 'idle' });
    const bar = mount(PartyRunBar);
    await bar.find('[data-party-run-world]').trigger('click');
    expect(mocks.party.worldReacts).toHaveBeenCalledOnce();
    mocks.chat.isGenerating = true;
    await flushPromises();
    expect(bar.find('[data-party-run-world]').attributes('disabled')).toBeDefined();
  });

  it('says that nobody is in the party, and leads there', async () => {
    mocks.chat.party = { members: [] };
    show({ state: 'nobody', why: 'empty' });
    const bar = mount(PartyRunBar);
    expect(bar.find('[data-party-run-status]').text()).toBe('Nobody is in the party yet');
    expect(bar.find('[data-party-run-world]').attributes('disabled')).toBeDefined();
    expect(bar.find('[data-party-run-world]').attributes('title')).toContain('Add someone');
    await bar.find('[data-party-run-open]').trigger('click');
    expect(showPanel).toHaveBeenCalledWith('c1', 'chat.party', expect.anything());

    mocks.chat.party = { members: [{ id: 'm1' }] };
    show({ state: 'nobody', why: 'muted' });
    await flushPromises();
    expect(bar.find('[data-party-run-status]').text()).toBe('Everyone in the party is muted');
    expect(bar.find('[data-party-run-world]').attributes('disabled')).toBeUndefined();
  });
});
