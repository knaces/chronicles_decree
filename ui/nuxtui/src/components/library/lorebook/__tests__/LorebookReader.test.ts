// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { h } from 'vue';
import UApp from '@nuxt/ui/components/App.vue';

const mocks = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock('@/stores', () => {
  const keyword = (list: string[]) => ({ match: { keyword: { list } } });
  const entries = [
    { key: 'fog', position: 1, spec: { description: 'Fog hides the harbor.' } },
    { key: 'curse', position: 0, spec: { description: 'Nobody leaves.', ...keyword(['leave', 'gate']) } },
    { key: 'old', position: 2, spec: { description: 'Gone.', enabled: false } },
  ];
  return {
    CHAT_CONNECTION_ROLE: 'chat.connection_id',
    useCollectionsStore: () => ({
      universes: [{ id: 'u1', name: 'Harbor', data: { lorebook: entries } }],
      lorebooks: [{ id: 'b1', name: 'Town' }],
      errors: {},
      ensureLoaded: async () => undefined,
    }),
    useLibraryStore: () => ({
      entriesForBook: () => entries.map((entry) => ({ ...entry, id: `id-${entry.key}` })),
      loadLorebookEntries: mocks.load,
      error: { message: 'offline' },
      clearError: () => undefined,
    }),
    useSettingsStore: () => ({
      ensureLoaded: async () => undefined,
      init: async () => undefined,
      connectionById: () => null,
      chatConnectionFor: () => '',
    }),
    useTokenCountsStore: () => ({ count: async () => ({ count: 1, encoding: 'x' }) }),
  };
});

import LorebookReader from '../LorebookReader.vue';

enableAutoUnmount(afterEach);

async function read(entityKind: string, entityId: string) {
  const app = mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () => h(LorebookReader, { context: { surfaceId: 'lorebook.view', entityKind, entityId } }),
    },
  });
  await flushPromises();
  return app;
}

describe('LorebookReader', () => {
  it('shows the entries of a universe: order, reach, keywords, search and text', async () => {
    const app = await read('universe', 'u1');
    expect(app.text()).toContain('Lorebook of Harbor');
    const rows = () => app.findAll('[data-lorebook-reader-entry]');
    expect(rows().map((row) => row.attributes('data-lorebook-reader-entry'))).toEqual(['curse', 'fog', 'old']);
    expect(rows()[0]!.text()).toContain('Keyword');
    expect(rows()[0]!.text()).toContain('Keywords: leave, gate');
    expect(rows()[1]!.text()).toContain('Always active');
    expect(rows()[2]!.text()).toContain('Off');
    expect(rows()[2]!.text()).not.toContain('Always active');

    await app.find('input[type="search"]').setValue('gate');
    expect(rows()).toHaveLength(1);
    expect(app.find('[data-lorebook-reader-text]').exists()).toBe(false);
    await rows()[0]!.find('button').trigger('click');
    expect(app.find('[data-lorebook-reader-text]').text()).toBe('Nobody leaves.');
  });

  it('loads a library lorebook and says when that fails', async () => {
    mocks.load.mockResolvedValueOnce([]);
    const app = await read('lorebook', 'b1');
    expect(mocks.load).toHaveBeenCalledWith('b1');
    expect(app.findAll('[data-lorebook-reader-entry]')).toHaveLength(3);
    mocks.load.mockResolvedValueOnce(null);
    expect((await read('lorebook', 'b1')).text()).toContain('offline');
  });
});
