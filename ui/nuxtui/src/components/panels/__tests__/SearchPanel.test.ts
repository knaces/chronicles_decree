// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';

const mocks = vi.hoisted(() => ({
  chat: null as any,
  workspace: null as any,
  route: null as any,
  push: vi.fn(async () => undefined),
  openCommandPalette: vi.fn(),
}));

vi.mock('vue-router', async (importOriginal) => {
  const { shallowRef } = await import('vue');
  mocks.route = shallowRef({ name: 'chat', path: '/chat/c1', query: {} });
  return {
    ...(await importOriginal<typeof import('vue-router')>()),
    useRoute: () => mocks.route.value,
    useRouter: () => ({
      currentRoute: mocks.route,
      push: mocks.push,
      resolve: (to: { path: string; query: Record<string, string> }) => ({
        fullPath: `${to.path}?${new URLSearchParams(to.query).toString()}`,
      }),
    }),
  };
});

vi.mock('@/surfaces/openers', () => ({ openCommandPalette: mocks.openCommandPalette }));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  mocks.chat = reactive({
    activeChatId: 'c1',
    searchHits: [] as unknown[],
    searching: false,
    searchError: null as unknown,
    searchQuery: '',
    searchHasMore: false,
    browsing: false,
    searchChat: vi.fn(),
    browseChat: vi.fn(),
    clearSearch: vi.fn(),
  });
  mocks.workspace = reactive({
    searchAsked: null as { chatId: string; query: string } | null,
    takeSearch: vi.fn((chatId: string) => {
      const asked = mocks.workspace.searchAsked;
      if (asked?.chatId !== chatId) return null;
      mocks.workspace.searchAsked = null;
      return asked.query;
    }),
  });
  return { useChatStore: () => mocks.chat, useChatWorkspaceStore: () => mocks.workspace };
});

import SearchPanel from '../SearchPanel.vue';

enableAutoUnmount(afterEach);

const HIT = {
  row: {
    id: 'row-1',
    chat_id: 'c1',
    position: 4,
    turn_ordinal: 2,
    role: 'assistant',
    author: 'Aria',
    origin: 'universe',
    text: 'an ember glows',
    meta: {},
  },
  snippet: '',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.route.value = { name: 'chat', path: '/chat/c1', query: {} };
  Object.assign(mocks.chat, { searchHits: [], searching: false, searchError: null, searchQuery: '' });
  mocks.chat.searchChat.mockImplementation(async (query: string) => {
    mocks.chat.searchQuery = query;
    return mocks.chat.searchHits;
  });
  mocks.workspace.searchAsked = null;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mountPanel() {
  const app = mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(SearchPanel, { context: { surfaceId: 'chat.search', chatId: 'c1' } }) },
    attachTo: document.body,
  });
  await flushPromises();
  return app;
}

/** Ask like the Search button, the shortcut and /search do. */
async function ask(query: string): Promise<void> {
  mocks.workspace.searchAsked = { chatId: 'c1', query };
  await flushPromises();
  await nextTick();
}

function escape(input: Element, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init });
  input.dispatchEvent(event);
  return event;
}

describe('SearchPanel', () => {
  it('puts the cursor in the field when a search is asked for, and runs the words that came along', async () => {
    const app = await mountPanel();
    const input = app.find('[data-search-input]').element;
    expect(document.activeElement).not.toBe(input);
    await ask('');
    expect(document.activeElement).toBe(input);
    expect(mocks.chat.searchChat).not.toHaveBeenCalled();

    await ask('ember');
    expect(mocks.chat.searchChat).toHaveBeenCalledTimes(1);
    expect(mocks.chat.searchChat).toHaveBeenCalledWith('ember');
  });

  it('jumps to a hit and keeps the search and its results', async () => {
    mocks.chat.searchHits = [HIT];
    const app = await mountPanel();
    await ask('ember');
    expect(app.find('[data-search-count]').text()).toBe('1 result');
    const hit = app.find('[data-search-hit]');
    expect(hit.text()).toContain('Turn 2');
    expect(hit.text()).toContain('Aria');
    await hit.trigger('click');
    expect(mocks.push).toHaveBeenCalledWith({
      path: '/chat/c1',
      query: { turn: '2', row: 'row-1' },
      replace: true,
    });
    expect(app.find('[data-search-hit]').exists()).toBe(true);
    expect((app.find('[data-search-input]').element as HTMLInputElement).value).toBe('ember');
  });

  it('jumps in the window it came from when it is in one of its own', async () => {
    mocks.route.value = { name: 'popout', path: '/popout/chat.search', query: {} };
    const opener = { closed: false, postMessage: vi.fn(), focus: vi.fn() };
    vi.stubGlobal('opener', opener);
    mocks.chat.searchHits = [HIT];
    const app = await mountPanel();
    // The command palette is not there.
    expect(app.find('[data-search-all-chats]').exists()).toBe(false);
    await ask('ember');
    await app.find('[data-search-hit]').trigger('click');
    expect(opener.postMessage).toHaveBeenCalledWith(
      { kind: 'open-in-app', path: '/chat/c1?turn=2&row=row-1' },
      window.location.origin,
    );
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('waits for a pause in typing, and goes back to its start when emptied', async () => {
    const app = await mountPanel();
    vi.useFakeTimers();
    const input = app.find('[data-search-input]');
    await input.setValue('needle');
    await vi.advanceTimersByTimeAsync(249);
    expect(mocks.chat.searchChat).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.chat.searchChat).toHaveBeenCalledWith('needle');
    await input.setValue('');
    expect(mocks.chat.clearSearch).toHaveBeenCalled();
    expect(app.find('[data-search-browse]').exists()).toBe(true);
    await app.find('[data-search-all-chats]').trigger('click');
    expect(mocks.openCommandPalette).toHaveBeenCalled();
  });

  it('empties the field on Escape, and leaves every other Escape alone', async () => {
    const app = await mountPanel();
    const input = app.find('[data-search-input]').element as HTMLInputElement;
    expect(escape(input).defaultPrevented).toBe(false);

    await ask('ember');
    for (const init of [{ ctrlKey: true }, { shiftKey: true }, { isComposing: true }]) {
      expect(escape(input, init).defaultPrevented).toBe(false);
    }
    await nextTick();
    expect(input.value).toBe('ember');
    expect(escape(input).defaultPrevented).toBe(true);
    await nextTick();
    expect(input.value).toBe('');
  });

  it('says why a search failed and tries it again', async () => {
    mocks.chat.searchError = { message: 'Search failed', code: 'internal', requestId: 'req-s' };
    const app = await mountPanel();
    await ask('ember');
    const alert = app.find('[data-search-error]');
    expect(alert.text()).toContain('Search failed');
    expect(alert.text()).toContain('Request ID: req-s');
    await alert.find('[data-search-retry]').trigger('click');
    expect(mocks.chat.searchChat).toHaveBeenCalledTimes(2);
  });
});
