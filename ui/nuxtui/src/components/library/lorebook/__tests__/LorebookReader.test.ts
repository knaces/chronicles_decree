// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { h, ref } from 'vue';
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
      universes: [{ id: 'u1', name: 'Harbor', data: { lorebook: entries }, lorebook_size: { entries: 3 } }],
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
    expect(rows()[2]!.text()).toContain('Triggers off');
    expect(rows()[2]!.text()).not.toContain('Always active');

    await app.find('input[type="search"]').setValue('gate');
    expect(rows()).toHaveLength(1);
    expect(app.find('[data-reading-text]').exists()).toBe(false);
    await rows()[0]!.find('button').trigger('click');
    expect(app.find('[data-reading-text]').text()).toBe('Nobody leaves.');
  });

  it('switches entries for a chat: one, or all that the search found', async () => {
    const changes: Record<string, boolean>[] = [];
    const switches = ref<Record<string, boolean>>({});
    const app = mount(UApp, {
      props: { toaster: null },
      slots: {
        default: () => h(LorebookReader, {
          context: { surfaceId: 'lorebook.view', entityKind: 'universe', entityId: 'u1' },
          switches: switches.value,
          'onUpdate:switches': (next: Record<string, boolean>) => { changes.push(next); switches.value = next; },
        }),
      },
    });
    await flushPromises();
    const row = (key: string) => app.find(`[data-lorebook-reader-entry="${key}"]`);
    const count = () => app.find('[data-lorebook-reader-chat]').text();
    expect(count()).toContain('2 of 3 on in this chat.');
    expect(row('old').text()).not.toContain('Triggers off');
    // The size is what the chat has on: one of the two entries on has no trigger.
    const size = () => app.find('[data-lorebook-size]');
    expect(size().text()).toContain('2 entries, about 2 tokens');
    expect(size().text()).toContain('Always active: 1 entry');
    expect(size().attributes('title')).toContain('Whole lorebook: 3 entries, about 3 tokens');
    await row('old').find('[data-reading-switch]').trigger('click');
    await row('fog').find('[data-reading-switch]').trigger('click');
    expect(changes.at(-1)).toEqual({ 'card:old': true, 'card:fog': false });
    expect(count()).toContain('2 of 3 on');

    await app.find('input[type="search"]').setValue('gate');
    await app.find('[data-lorebook-reader-all="off"]').trigger('click');
    expect(changes.at(-1)).toEqual({ 'card:old': true, 'card:fog': false, 'card:curse': false });
    expect(size().text()).toContain('1 entry, about 1 token');
    await app.find('input[type="search"]').setValue('');
    await app.find('[data-lorebook-reader-all="on"]').trigger('click');
    // Back to what the lorebook says is not kept.
    expect(changes.at(-1)).toEqual({ 'card:old': true });
  });

  it('has no switches without a chat', async () => {
    expect((await read('universe', 'u1')).find('[data-reading-switch]').exists()).toBe(false);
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
