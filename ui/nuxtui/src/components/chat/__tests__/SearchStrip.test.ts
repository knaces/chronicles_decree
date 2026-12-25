// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';

const mocks = vi.hoisted(() => ({
  chat: null as any,
  chats: null as any,
  route: null as any,
  push: vi.fn(),
  replace: vi.fn(),
}));

vi.mock('vue-router', async () => {
  const { reactive } = await import('vue');
  mocks.route = reactive({
    path: '/chat/c1',
    params: { id: 'c1' } as Record<string, unknown>,
    query: {} as Record<string, unknown>,
  });
  return {
    useRoute: () => mocks.route,
    useRouter: () => ({ currentRoute: { get value() { return mocks.route; } }, push: mocks.push, replace: mocks.replace }),
  };
});

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const chat = reactive({
    searchHits: [] as unknown[],
    searching: false,
    searchError: null as { message: string; code?: string; requestId?: string } | null,
    searchQuery: '',
    searchChat: vi.fn(async () => []),
    clearSearch: vi.fn(),
  });
  const chats = reactive({
    chats: [] as unknown[],
    init: vi.fn(async () => undefined),
  });
  mocks.chat = chat;
  mocks.chats = chats;
  return { useChatStore: () => chat, useChatsStore: () => chats };
});

import SearchStrip from '../SearchStrip.vue';

enableAutoUnmount(afterEach);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.chat.searchHits = [];
  mocks.chat.searching = false;
  mocks.chat.searchError = null;
  mocks.chat.searchQuery = '';
  mocks.chat.searchChat.mockReset();
  mocks.chat.searchChat.mockResolvedValue([]);
  mocks.chat.clearSearch.mockReset();
  mocks.chats.chats = [];
});

async function flush(): Promise<void> {
  await nextTick();
  await flushPromises();
}

function mountStrip() {
  const app = mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(SearchStrip, { chatId: 'c1' }) },
    attachTo: document.body,
  });
  const strip = app.findComponent(SearchStrip);
  const section = document.body.querySelector<HTMLElement>('[data-search-strip]');
  const input = document.body.querySelector<HTMLInputElement>('[data-search-input]');
  return { app, strip, section: section!, input: input! };
}

function press(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

describe('SearchStrip Escape matrix', () => {
  it('closes and prevents/stops on Escape and the Esc alias', async () => {
    const { input, section, strip } = mountStrip();
    await flush();
    const bubbled = vi.fn();
    section.addEventListener('keydown', bubbled);

    const escape = press(input, { key: 'Escape' });
    await nextTick();
    expect(escape.defaultPrevented).toBe(true);
    expect(bubbled).not.toHaveBeenCalled();
    expect(strip.emitted('close')).toHaveLength(1);

    const alias = press(input, { key: 'Esc' });
    await nextTick();
    expect(alias.defaultPrevented).toBe(true);
    expect(bubbled).not.toHaveBeenCalled();
    expect(strip.emitted('close')).toHaveLength(2);
  });

  it('leaves modified, IME, prevented, unrelated-key, and off-target events unswallowed', async () => {
    const { input, section, strip } = mountStrip();
    await flush();
    const bubbled = vi.fn();
    section.addEventListener('keydown', bubbled);

    for (const init of [
      { key: 'Escape', ctrlKey: true },
      { key: 'Escape', metaKey: true },
      { key: 'Escape', altKey: true },
      { key: 'Escape', shiftKey: true },
    ]) {
      const event = press(input, init);
      await nextTick();
      expect(event.defaultPrevented).toBe(false);
      expect(bubbled).toHaveBeenCalledTimes(1);
      bubbled.mockClear();
    }

    const composing = press(input, { key: 'Escape', isComposing: true });
    await flush();
    expect(composing.defaultPrevented).toBe(false);
    expect(bubbled).toHaveBeenCalledTimes(1);
    bubbled.mockClear();

    const legacy = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(legacy, 'keyCode', { value: 229 });
    input.dispatchEvent(legacy);
    await flush();
    expect(legacy.defaultPrevented).toBe(false);
    expect(bubbled).toHaveBeenCalledTimes(1);
    bubbled.mockClear();

    const prevented = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    prevented.preventDefault();
    input.dispatchEvent(prevented);
    await nextTick();
    expect(prevented.defaultPrevented).toBe(true);
    expect(bubbled).toHaveBeenCalledTimes(1);
    bubbled.mockClear();

    const unrelated = press(input, { key: 'Enter' });
    await nextTick();
    expect(unrelated.defaultPrevented).toBe(false);
    expect(bubbled).toHaveBeenCalledTimes(1);
    bubbled.mockClear();

    const closeButton = document.body.querySelector<HTMLButtonElement>('[data-search-close]')!;
    const offTarget = press(closeButton, { key: 'Escape' });
    await nextTick();
    expect(offTarget.defaultPrevented).toBe(false);
    expect(bubbled).toHaveBeenCalledTimes(1);
    expect(strip.emitted('close')).toBeUndefined();
  });
});

describe('SearchStrip touch targets', () => {
  it('marks the search input, retry, copy, and close controls with recipe or size targets', async () => {
    mocks.chat.searchError = { message: 'Search failed', requestId: 'req-1' };
    const { strip } = mountStrip();
    await flush();

    const input = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="Search chat history"]',
    );
    expect(input).not.toBeNull();
    expect(input!.classList.contains('touch-target')).toBe(true);

    const retry = document.body.querySelector<HTMLButtonElement>('[data-search-retry]');
    expect(retry).not.toBeNull();
    expect(retry!.classList.contains('touch-target')).toBe(true);

    const copy = document.body.querySelector<HTMLButtonElement>('[data-search-copy-request-id]');
    expect(copy).not.toBeNull();
    expect(copy!.classList.contains('hit-target')).toBe(true);

    const close = document.body.querySelector<HTMLButtonElement>('[data-search-close]');
    expect(close).not.toBeNull();
    expect(close!.classList.contains('touch-target')).toBe(true);
    expect(close!.classList.contains('touch-square')).toBe(true);

    close!.click();
    await nextTick();
    expect(strip.emitted('close')).toHaveLength(1);
  });
});
