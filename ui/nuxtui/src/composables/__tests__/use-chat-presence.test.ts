// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, ref } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';

const mocks = vi.hoisted(() => ({
  chat: null as any,
}));

vi.mock('@/stores', () => ({
  useChatStore: () => mocks.chat,
}));

import { useChatPresence } from '../use-chat-presence';

enableAutoUnmount(afterEach);

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', {
    value: state,
    configurable: true,
  });
}

function fire(target: Element, type: string, bubbles = true): void {
  target.dispatchEvent(new Event(type, { bubbles, cancelable: true }));
}

// Harness mirrors the real workspace event surfaces: a composer textarea
// (input/keydown) and a timeline scroller (wheel/touch) under one
// workspace root, exactly where ChatView attaches the detector.
const Harness = defineComponent({
  name: 'PresenceHarness',
  props: { chatId: { type: String, default: 'c1' } },
  setup(props) {
    const root = ref<HTMLElement | null>(null);
    useChatPresence(() => props.chatId || null, root);
    return () =>
      h('div', { ref: root, 'data-workspace-root': '' }, [
        h('textarea', { 'data-testid': 'composer', 'aria-label': 'Message text' }),
        h('div', { 'data-testid': 'timeline' }, [
          h('div', { 'data-testid': 'timeline-turn' }, 'turn'),
        ]),
      ]);
  },
});

beforeEach(() => {
  mocks.chat = {
    recordChatPresenceInteraction: vi.fn(),
    setChatPresenceVisible: vi.fn(),
    clearChatPresence: vi.fn(),
  };
  setVisibility('visible');
});

afterEach(() => {
  setVisibility('visible');
});

function kinds(): string[] {
  return mocks.chat.recordChatPresenceInteraction.mock.calls.map(
    (call: unknown[]) => call[0] as string,
  );
}

describe('useChatPresence detector wiring', () => {
  it('forwards composer/timeline/workspace events to the store with kinds', async () => {
    const wrapper = mount(Harness, { props: { chatId: 'c1' } });
    await nextTick();
    const composer = wrapper.get('[data-testid="composer"]').element;
    const timeline = wrapper.get('[data-testid="timeline"]').element;
    const turn = wrapper.get('[data-testid="timeline-turn"]').element;

    fire(composer, 'input');
    fire(composer, 'keydown');
    // The timeline scrolls itself (open, streaming); that is no sign of a user.
    fire(timeline, 'scroll', false);
    fire(timeline, 'wheel');
    fire(timeline, 'touchstart');
    fire(turn, 'pointerdown');

    expect(kinds()).toEqual(['typing', 'key', 'wheel', 'pointer', 'pointer']);
    expect(mocks.chat.recordChatPresenceInteraction).toHaveBeenCalledWith('typing', {
      visible: true,
    });

    // Focus alone is never forwarded as an interaction kind.
    fire(composer, 'focusin');
    expect(kinds()).toHaveLength(5);
    expect(kinds()).not.toContain('composer-focus');

    // Events outside the workspace root do not count.
    const outside = document.createElement('div');
    document.body.appendChild(outside);
    fire(outside, 'pointerdown');
    fire(outside, 'input');
    expect(kinds()).toHaveLength(5);
    outside.remove();
  });

  it('clears on hide/blur/pagehide, chat switch, and dispose', async () => {
    const wrapper = mount(Harness, { props: { chatId: 'c1' } });
    await nextTick();
    const composer = wrapper.get('[data-testid="composer"]').element;
    const rootEl = wrapper.get('[data-workspace-root]').element;

    setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(mocks.chat.setChatPresenceVisible).toHaveBeenCalledWith(false);

    setVisibility('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(mocks.chat.setChatPresenceVisible).toHaveBeenCalledWith(true);

    window.dispatchEvent(new Event('blur'));
    expect(mocks.chat.clearChatPresence).toHaveBeenCalledWith({ visible: true });

    window.dispatchEvent(new Event('pagehide'));
    expect(mocks.chat.clearChatPresence).toHaveBeenCalledWith({ visible: false });

    const clearsBeforeSwitch = mocks.chat.clearChatPresence.mock.calls.length;
    await wrapper.setProps({ chatId: 'c2' });
    await nextTick();
    expect(mocks.chat.clearChatPresence.mock.calls.length).toBeGreaterThan(clearsBeforeSwitch);

    const clearsBeforeDispose = mocks.chat.clearChatPresence.mock.calls.length;
    wrapper.unmount();
    expect(mocks.chat.clearChatPresence.mock.calls.length).toBeGreaterThan(clearsBeforeDispose);
    const recordsAtDispose = mocks.chat.recordChatPresenceInteraction.mock.calls.length;
    fire(rootEl, 'input');
    fire(composer, 'input');
    expect(mocks.chat.recordChatPresenceInteraction.mock.calls.length).toBe(recordsAtDispose);
  });

  it('records nothing when no chat is bound', async () => {
    const wrapper = mount(Harness, { props: { chatId: '' } });
    await nextTick();
    fire(wrapper.get('[data-testid="composer"]').element, 'input');
    fire(wrapper.get('[data-testid="timeline"]').element, 'pointerdown');
    expect(mocks.chat.recordChatPresenceInteraction).not.toHaveBeenCalled();
  });

  it('reports the current visibility with each interaction', async () => {
    const wrapper = mount(Harness, { props: { chatId: 'c1' } });
    await nextTick();
    setVisibility('hidden');
    fire(wrapper.get('[data-testid="composer"]').element, 'input');
    expect(mocks.chat.recordChatPresenceInteraction).toHaveBeenCalledWith('typing', {
      visible: false,
    });
  });
});
