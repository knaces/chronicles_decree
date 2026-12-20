// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import TokenMeter from '../TokenMeter.vue';

const mocks = vi.hoisted(() => {
  return { chat: null as any };
});

vi.mock('@/stores', async () => {
  const { reactive: reactiveImpl } = await import('vue');
  mocks.chat = reactiveImpl({
    activeChatId: 'c1',
    tokenCount: null,
    tokenCounting: false,
    tokenError: null,
    countTokens: vi.fn(),
    clearTokenMeter: vi.fn(() => {
      mocks.chat.tokenCount = null;
      mocks.chat.tokenCounting = false;
      mocks.chat.tokenError = null;
    }),
  });
  return {
    useChatStore: () => mocks.chat,
  };
});

enableAutoUnmount(afterEach);

function resetChat(): void {
  mocks.chat.activeChatId = 'c1';
  mocks.chat.tokenCount = null;
  mocks.chat.tokenCounting = false;
  mocks.chat.tokenError = null;
  mocks.chat.countTokens.mockClear();
  mocks.chat.clearTokenMeter.mockClear();
}

function mountMeter(initial: { text?: string; connectionId?: string | null } = {}) {
  const state = reactive({
    text: initial.text ?? '',
    connectionId: initial.connectionId === undefined ? 'chat-1' : initial.connectionId,
  });
  const app = mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () =>
        h(TokenMeter, {
          text: state.text,
          connectionId: state.connectionId,
        }),
    },
    attachTo: document.body,
  });
  return { app, state };
}

async function settle(): Promise<void> {
  await nextTick();
  await flushPromises();
  await nextTick();
}

beforeEach(() => {
  resetChat();
});

describe('TokenMeter', () => {
  it('stays hidden for empty text and never calls countTokens', async () => {
    const { app } = mountMeter({ text: '' });
    await settle();
    expect(app.find('[data-token-meter]').exists()).toBe(false);
    expect(mocks.chat.countTokens).not.toHaveBeenCalled();
  });

  it('shows pending, then the counted estimate with an accessible status + tooltip', async () => {
    const { app } = mountMeter({ text: 'Hello there' });
    await settle();

    expect(mocks.chat.countTokens).toHaveBeenCalledWith('Hello there', 'chat-1');
    const pending = app.find('[data-token-meter]');
    expect(pending.exists()).toBe(true);
    expect(pending.attributes('role')).toBe('status');
    expect(pending.attributes('aria-label')).toBe('Token count');
    expect(pending.text()).toBe('~...');

    mocks.chat.tokenCounting = true;
    await settle();
    mocks.chat.tokenCount = 42;
    mocks.chat.tokenCounting = false;
    await settle();

    const ready = app.find('[data-token-meter]');
    expect(ready.text()).toBe('~42');
    expect(ready.attributes('role')).toBe('status');
    const tooltip = app.findComponent({ name: 'Tooltip' });
    expect(String(tooltip.props('text'))).toContain('Estimated token count');
    expect(String(tooltip.props('text'))).toContain('no context budget total');
  });

  it('shows "-" when the count fails', async () => {
    const { app } = mountMeter({ text: 'Bad draft' });
    await settle();
    mocks.chat.tokenCounting = true;
    await settle();
    mocks.chat.tokenError = { message: 'tokenizer unavailable' };
    mocks.chat.tokenCounting = false;
    await settle();

    const meter = app.find('[data-token-meter]');
    expect(meter.text()).toBe('-');
    expect(meter.attributes('aria-label')).toBe('Token count');
  });

  it('hides when cleared and reuses the cached count without re-counting', async () => {
    const { app, state } = mountMeter({ text: 'Cached draft' });
    await settle();
    mocks.chat.tokenCounting = true;
    await settle();
    mocks.chat.tokenCount = 7;
    mocks.chat.tokenCounting = false;
    await settle();
    expect(app.find('[data-token-meter]').text()).toBe('~7');

    state.text = '   ';
    await settle();
    expect(app.find('[data-token-meter]').exists()).toBe(false);
    expect(mocks.chat.clearTokenMeter).toHaveBeenCalled();
    mocks.chat.countTokens.mockClear();

    state.text = 'Cached draft';
    await settle();
    expect(app.find('[data-token-meter]').text()).toBe('~7');
    expect(mocks.chat.countTokens).not.toHaveBeenCalled();
  });

  it('resets stale state on chat switch and clears the store on unmount', async () => {
    const { app, state } = mountMeter({ text: 'Draft' });
    await settle();
    expect(mocks.chat.countTokens).toHaveBeenCalledTimes(1);

    // Store reset + chat switch: the meter hides and re-requests the draft.
    mocks.chat.tokenCount = null;
    mocks.chat.tokenCounting = false;
    mocks.chat.tokenError = null;
    mocks.chat.activeChatId = 'c2';
    await settle();
    expect(app.find('[data-token-meter]').text()).toBe('~...');
    expect(mocks.chat.countTokens).toHaveBeenCalledTimes(2);
    expect(state.text).toBe('Draft');

    app.unmount();
    await settle();
    expect(mocks.chat.clearTokenMeter).toHaveBeenCalled();
  });
});
