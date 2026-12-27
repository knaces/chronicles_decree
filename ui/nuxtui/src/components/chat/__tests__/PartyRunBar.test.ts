// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PartyRunBar from '../PartyRunBar.vue';

const mocks = vi.hoisted(() => ({ chat: null as any, party: null as any }));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  mocks.chat = reactive({ isGenerating: false, error: null });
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
    Object.assign(mocks.party, {
      brakes: { pace: 1, waitForMe: false, replyLimit: 10, cutOnPause: false },
      watching: vi.fn(async () => undefined),
      pause: vi.fn(),
      resume: vi.fn(),
      skipGap: vi.fn(),
      worldReacts: vi.fn(),
      setBrakes: vi.fn(async () => true),
    });
  });

  it('counts the break down, and can skip it or pause', async () => {
    show({ state: 'gap', name: 'Bob', seconds: 7, done: 20 });
    const bar = mount(PartyRunBar);
    expect(bar.find('[data-party-run-status]').text()).toBe('Bob is next in 7 s');
    // Read aloud once, not every second.
    expect(bar.find('[role="status"]').text()).toBe('Bob is next');
    expect(mocks.party.watching).toHaveBeenCalled();
    await bar.find('[data-party-run-now]').trigger('click');
    await bar.find('[data-party-run-pause]').trigger('click');
    expect(mocks.party.skipGap).toHaveBeenCalledOnce();
    expect(mocks.party.pause).toHaveBeenCalledOnce();
  });

  it('says why it stands still and goes on when asked', async () => {
    show({ state: 'paused', reason: 'user', name: 'Bob', error: null }, 'user');
    const bar = mount(PartyRunBar);
    const status = () => bar.find('[data-party-run-status]').text();
    expect(status()).toBe('Paused. Bob would be next.');
    expect(bar.find('[data-party-run-pause]').exists()).toBe(false);
    await bar.find('[data-party-run-go]').trigger('click');
    expect(mocks.party.resume).toHaveBeenCalledOnce();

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
});
