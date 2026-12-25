// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, reactive } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import UApp from '@nuxt/ui/components/App.vue';
import TokenCount from '../TokenCount.vue';

vi.unmock('@/components/tokens/TokenCount.vue');

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  settings: null as any,
}));

vi.mock('@/sync', () => ({ sync: { prompting: { tokens: { count: mocks.request } } } }));
vi.mock('@/stores', async () => {
  const { reactive: reactiveImpl } = await import('vue');
  const tokens = await import('@/stores/tokenCounts');
  mocks.settings = reactiveImpl({
    defaultId: 'conn-1',
    connections: [{ id: 'conn-1', name: 'Writer', type: 'chat', model: 'm', tokenizer: '' }],
    defaultConnectionForRole: () => mocks.settings.defaultId,
    connectionById: (id: string | null) =>
      mocks.settings.connections.find((c: { id: string }) => c.id === id),
    init: vi.fn(),
  });
  return {
    CHAT_CONNECTION_ROLE: 'chat.connection_id',
    useSettingsStore: () => mocks.settings,
    useTokenCountsStore: tokens.useTokenCountsStore,
  };
});

enableAutoUnmount(afterEach);

beforeEach(() => {
  vi.useFakeTimers();
  setActivePinia(createPinia());
  mocks.request.mockReset();
  mocks.request.mockImplementation(async (body: { texts: string[] }) => ({
    counts: body.texts.map((text) => text.length),
    encoding: 'cl100k_base',
  }));
});

afterEach(() => {
  vi.useRealTimers();
  mocks.settings.defaultId = 'conn-1';
});

function mountCounts(texts: string[], props: Record<string, unknown> = {}) {
  const state = reactive({ texts });
  const app = mount(UApp, {
    props: { toaster: null },
    slots: { default: () => state.texts.map((text) => h(TokenCount, { text, ...props })) },
    attachTo: document.body,
  });
  return { app, state };
}

async function settle(): Promise<void> {
  await nextTick();
  await vi.advanceTimersByTimeAsync(400);
  await nextTick();
}

const shown = (app: ReturnType<typeof mountCounts>['app']) =>
  app.findAll('[data-token-count]').map((node) => node.text());

describe('TokenCount', () => {
  it('counts with the default writing connection and names it, in one request', async () => {
    const { app } = mountCounts(['abc', 'abcdef', '  ']);
    await settle();
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(mocks.request).toHaveBeenCalledWith({ texts: ['abc', 'abcdef'], connection_id: 'conn-1' });
    expect(shown(app)).toEqual(['3 tokens - Writer', '6 tokens - Writer']);
  });

  it('labels the number an estimate when no writing connection is set', async () => {
    mocks.settings.defaultId = '';
    const { app } = mountCounts(['abcd']);
    await settle();
    expect(mocks.request).toHaveBeenCalledWith({ texts: ['abcd'] });
    expect(shown(app)).toEqual(['~4 tokens (estimate, no writing connection)']);
  });

  it('counts once after typing pauses', async () => {
    const { app, state } = mountCounts(['a']);
    await nextTick();
    for (const text of ['ab', 'abc']) {
      await vi.advanceTimersByTimeAsync(100);
      state.texts = [text];
      await nextTick();
    }
    await settle();
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(shown(app)).toEqual(['3 tokens - Writer']);
  });

  it('shows only the number when compact, and "-" when counting fails', async () => {
    const { app, state } = mountCounts(['abc'], { compact: true, connectionId: 'conn-1' });
    await settle();
    expect(shown(app)).toEqual(['~3']);
    mocks.request.mockRejectedValueOnce(new Error('no tokenizer'));
    state.texts = ['abcd'];
    await settle();
    expect(shown(app)).toEqual(['-']);
  });
});
