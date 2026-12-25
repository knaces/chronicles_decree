// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount } from '@vue/test-utils';
import type { TurnVM } from '@/stores';

const mocks = vi.hoisted(() => ({ chat: null as any }));
vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  mocks.chat = reactive({
    isGenerating: false,
    blocked: null as string | null,
    sendBlockFor: () => mocks.chat.blocked,
    send: vi.fn(async () => ({ ok: true })),
    addToDraft: vi.fn(),
  });
  return { useChatStore: () => mocks.chat };
});

import TurnChoices from '../TurnChoices.vue';
import { mountInApp } from '@/components/container/__tests__/mount';

enableAutoUnmount(afterEach);

function turn(patch: Partial<TurnVM> = {}, choices: string[] = ['Open <b>it</b>', 'Run']): TurnVM {
  return {
    isTail: true,
    hasLive: false,
    rows: [
      { id: 'u', role: 'user' },
      { id: 'a', role: 'assistant', meta: { choices } },
      { id: 'b', role: 'assistant', meta: {} },
    ],
    ...patch,
  } as TurnVM;
}
const mount = (value: TurnVM) => mountInApp(TurnChoices, { props: { turn: value } });

beforeEach(() => {
  mocks.chat.isGenerating = false;
  mocks.chat.blocked = null;
  vi.clearAllMocks();
});

describe('TurnChoices', () => {
  it('sends a choice, or puts it in the message box, as plain text', async () => {
    const wrapper = mount(turn());
    const buttons = wrapper.findAll('[data-turn-choice]');
    expect(buttons.map((button) => button.text())).toEqual(['Open <b>it</b>', 'Run']);
    expect(wrapper.find('b').exists()).toBe(false);
    await buttons[1]!.trigger('click');
    expect(mocks.chat.send).toHaveBeenCalledWith('Run');
    await wrapper.findAll('[data-turn-choice-edit]')[0]!.trigger('click');
    expect(mocks.chat.addToDraft).toHaveBeenCalledWith('Open <b>it</b>');
  });

  it('shows only the newest unanswered reply while nothing is written', async () => {
    const shown = (value: TurnVM) => mount(value).find('[data-turn-choices]').exists();
    expect(shown(turn({ isTail: false }))).toBe(false);
    expect(shown(turn({ hasLive: true }))).toBe(false);
    expect(shown(turn({}, []))).toBe(false);
    const answered = turn();
    answered.rows.push({ id: 'u2', role: 'user' } as never);
    expect(shown(answered)).toBe(false);
    const wrapper = mount(turn());
    mocks.chat.isGenerating = true;
    await nextTick();
    expect(wrapper.find('[data-turn-choices]').exists()).toBe(false);
  });

  it('says why sending is blocked and still allows editing', () => {
    mocks.chat.blocked = 'No connection';
    const wrapper = mount(turn());
    const button = wrapper.find('[data-turn-choice]');
    expect(button.attributes('disabled')).toBeDefined();
    expect(button.attributes('title')).toBe('No connection');
    expect(wrapper.find('[data-turn-choice-edit]').attributes('disabled')).toBeUndefined();
  });
});
