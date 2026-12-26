// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount } from '@vue/test-utils';

const mocks = vi.hoisted(() => ({ chat: null as any, ui: null as any }));
vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  mocks.chat = reactive({
    activeChatId: 'c1',
    extensionRecords: [] as unknown[],
    extensionDefinitions: [
      {
        ext_uid: 'demo',
        namespaces: [
          { name: 'stats', label: 'Party', fields: [{ name: 'hp', label: 'Health', max: 10 }, { name: 'awake' }] },
          { name: 'bag' },
        ],
        displays: [
          { name: 'party', data: 'stats', actions: [{ label: 'Rest', text: '{entry} rests.' }] },
          { name: 'bag', data: 'bag', label: 'Bag', view: 'table', show: false },
        ],
      },
    ],
    extensionLayouts: [] as unknown[],
    extensionsLoading: false,
    extensionsError: null,
    loadExtensions: vi.fn(),
    addToDraft: vi.fn(),
    isGenerating: false,
    setStoredValue: vi.fn(async (): Promise<string | null> => null),
    send: vi.fn(),
  });
  mocks.chat.settings = { values: { universe_id: 'u1' } };
  const { makeUiKey, UI_NAMESPACE_NAMES } = await import('@/stores/uistate-core');
  const { chatSettingValue } = await import('@/stores/chat-core');
  mocks.ui = reactive({
    order: undefined as unknown,
    openWindows: [] as unknown[],
    getValue: vi.fn(() => mocks.ui.order),
    setValue: vi.fn(async (_namespace: string, _key: string, _scope: string, value: unknown) => {
      mocks.ui.order = value;
      return true;
    }),
    recordWindowOpen: vi.fn(async (record: object) => {
      mocks.ui.openWindows = [...mocks.ui.openWindows, { ...record, open: true }];
      return true;
    }),
    recordWindowClosed: vi.fn(async (_surface: string, key: string) => {
      mocks.ui.openWindows = mocks.ui.openWindows.filter((record: any) => record.instanceKey !== key);
      return true;
    }),
  });
  return {
    useChatStore: () => mocks.chat,
    useUiStateStore: () => mocks.ui,
    chatSettingValue,
    makeUiKey,
    UI_NAMESPACE_NAMES,
  };
});

import StatePanel from '../StatePanel.vue';
import { mountInApp } from '@/components/container/__tests__/mount';

enableAutoUnmount(afterEach);

describe('StatePanel', () => {
  it('loads, follows changed records, and only writes into the message box', async () => {
    const wrapper = mountInApp(StatePanel, { props: { context: { surfaceId: 'chat.state', chatId: 'c1' } } });
    expect(mocks.chat.loadExtensions).toHaveBeenCalledWith('c1');
    expect(wrapper.find('[data-state-empty]').exists()).toBe(true);

    mocks.chat.extensionRecords = [{ ext_uid: 'demo', namespace: 'stats', entry: '<i>Mira</i>', value: { hp: 7 }, revision: 1 }];
    await nextTick();
    expect(wrapper.find('[data-state-toggle]').text()).toBe('Party');
    expect(wrapper.find('h4').text()).toBe('<i>Mira</i>');
    expect(wrapper.find('[data-state-field="hp"]').text()).toContain('7 / 10');
    expect(wrapper.find('[role="progressbar"]').attributes('aria-valuenow')).toBe('7');

    await wrapper.find('[data-state-action]').trigger('click');
    expect(mocks.chat.addToDraft).toHaveBeenCalledWith('<i>Mira</i> rests.');
    expect(mocks.chat.send).not.toHaveBeenCalled();
  });
  it('edits values in place, keeps their type, and waits for a reply', async () => {
    const mira = { ext_uid: 'demo', namespace: 'stats', entry: 'Mira', value: { hp: 7, awake: true }, revision: 4 };
    const items = { ext_uid: 'demo', namespace: 'bag', entry: 'items', value: ['rope', 'sword x2'], revision: 1 };
    mocks.chat.extensionRecords = [mira, items];
    const wrapper = mountInApp(StatePanel, { props: { context: { surfaceId: 'chat.state', chatId: 'c1' } } });
    await nextTick();
    const hp = wrapper.find('[data-state-field="hp"]');
    await hp.find('[data-state-edit]').trigger('click');
    await hp.find('input').setValue('3');
    await hp.find('input').trigger('keydown', { key: 'Enter' });
    expect(mocks.chat.setStoredValue).toHaveBeenLastCalledWith(mira, { hp: 3, awake: true });

    await wrapper.find('[data-state-field="awake"] [role="switch"]').trigger('click');
    expect(mocks.chat.setStoredValue).toHaveBeenLastCalledWith(mira, { hp: 7, awake: false });

    // Nothing to save: left empty, unchanged, or cancelled.
    mocks.chat.setStoredValue.mockClear();
    for (const [text, key] of [['', 'Enter'], ['7', 'Enter'], ['9', 'Escape']] as const) {
      await hp.find('[data-state-edit]').trigger('click');
      await hp.find('input').setValue(text);
      await hp.find('input').trigger('keydown', { key });
    }
    expect(mocks.chat.setStoredValue).not.toHaveBeenCalled();

    // A display that is not shown by default opens on demand; a table edits too.
    expect(wrapper.find('table').exists()).toBe(false);
    await wrapper.findAll('[data-state-toggle]')[1]!.trigger('click');
    await nextTick();
    mocks.chat.setStoredValue.mockResolvedValueOnce('It changed in the meantime.');
    await wrapper.find('table [data-state-edit]').trigger('click');
    await nextTick();
    wrapper.findComponent({ name: 'TagListInput' }).vm.$emit('update:modelValue', ['rope']);
    await nextTick();
    await wrapper.find('[data-state-save]').trigger('click');
    expect(mocks.chat.setStoredValue).toHaveBeenLastCalledWith(items, ['rope']);
    await new Promise((resolve) => setTimeout(resolve));
    expect(wrapper.find('[data-state-save-error]').text()).toContain('It changed in the meantime.');

    mocks.chat.isGenerating = true;
    await nextTick();
    expect(wrapper.find('[data-state-locked]').exists()).toBe(true);
    expect(wrapper.find('[data-state-edit]').exists()).toBe(false);
    mocks.chat.isGenerating = false;
  });

  it("draws a card's own layout, edits in it, and falls back when it has a mistake", async () => {
    const mira = { ext_uid: 'demo', namespace: 'stats', entry: 'Mira', value: { hp: 7, note: '<img src=x>' }, revision: 1 };
    mocks.chat.extensionRecords = [mira];
    const nodes = [
      { tag: 'div', class: ['row', 'nope'], children: [{ text: '<b>Mira</b>' }, { text: '7', field: ['hp'] }] },
      { tag: 'mark', class: ['bad'], children: [{ text: '<img src=x>', field: ['note'] }] },
      { tag: 'progress', value: 7, max: 10 },
      { tag: 'script', children: [{ text: 'plain' }] },
    ];
    mocks.chat.extensionLayouts = [{ ext_uid: 'demo', display: 'party', entries: [{ entry: 'Mira', nodes }] }];
    const wrapper = mountInApp(StatePanel, { props: { context: { surfaceId: 'chat.state', chatId: 'c1' } } });
    const layout = wrapper.find('[data-state-layout]');
    expect(layout.text()).toContain('<b>Mira</b>');
    expect(layout.find('img, script').exists()).toBe(false);
    expect(layout.find('[role="progressbar"]').exists()).toBe(true);
    expect(layout.html()).not.toContain('nope');

    await layout.find('[data-state-field="hp"] [data-state-edit]').trigger('click');
    await nextTick();
    const input = layout.find('[data-state-field="hp"] input');
    await input.setValue('3');
    await input.trigger('keydown', { key: 'Enter' });
    expect(mocks.chat.setStoredValue).toHaveBeenLastCalledWith(mira, { hp: 3, note: '<img src=x>' });

    mocks.chat.extensionLayouts = [{ ext_uid: 'demo', display: 'party', entries: [], error: 'line 2: <b> is not closed' }];
    await nextTick();
    expect(wrapper.find('[data-state-layout-error]').text()).toContain('line 2: <b> is not closed');
    expect(wrapper.find('[data-state-layout]').exists()).toBe(false);
    expect(wrapper.find('[data-state-entry="Mira"]').text()).toContain('Health');
  });

  it("keeps the person's order for the card and takes new displays in", async () => {
    const hp = { ext_uid: 'demo', namespace: 'stats', entry: 'Mira', value: { hp: 7 }, revision: 1 };
    const items = { ext_uid: 'demo', namespace: 'bag', entry: 'items', value: ['rope'], revision: 1 };
    mocks.chat.extensionLayouts = [];
    mocks.chat.extensionRecords = [hp, items];
    const wrapper = mountInApp(StatePanel, { props: { context: { surfaceId: 'chat.state', chatId: 'c1' } } });
    const titles = () => wrapper.findAll('[data-state-toggle]').map((toggle) => toggle.text());
    const choose = async (index: number, label: string): Promise<void> => {
      const items = wrapper.findAllComponents({ name: 'DropdownMenu' })[index]!.props('items') as any[][];
      items.flat().find((item) => item.label === label).onSelect();
      await nextTick();
    };
    expect(titles()).toEqual(['Party', 'Bag']);
    await choose(0, 'Move down');
    expect(titles()).toEqual(['Bag', 'Party']);
    expect(mocks.ui.setValue).toHaveBeenLastCalledWith('ui.layout', 'state-order.u1', 'ui', [
      'demo/bag/bag', 'demo/stats/party',
    ]);

    // A display that shows nothing for a while comes back to its place.
    mocks.chat.extensionRecords = [hp];
    await nextTick();
    expect(titles()).toEqual(['Party']);
    mocks.chat.extensionRecords = [hp, items];
    await nextTick();
    expect(titles()).toEqual(['Bag', 'Party']);
    await choose(0, "Use the card's order");
    expect(titles()).toEqual(['Party', 'Bag']);
  });

  it('opens a display in its own window, once, and takes it back', async () => {
    const popup = { closed: false, focus: vi.fn(), close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
    const wrapper = mountInApp(StatePanel, { props: { context: { surfaceId: 'chat.state', chatId: 'c1' } } });
    await wrapper.findAll('[data-state-popout]')[0]!.trigger('click');
    expect(open.mock.calls[0]![0]).toBe('/popout/chat.state?chat=c1&display=demo%2Fstats%2Fparty&title=Party');
    expect(wrapper.findAll('[data-state-popped]').map((item) => item.text())).toEqual(['PartyPopped out']);
    expect(wrapper.find('[data-state-entry="Mira"]').exists()).toBe(false);

    const own = mountInApp(StatePanel, {
      props: { context: { surfaceId: 'chat.state', chatId: 'c1', extra: { display: 'demo/stats/party' } } },
    });
    expect(own.find('[data-state-entry="Mira"]').exists()).toBe(true);
    expect(own.find('[data-state-toggle], [data-state-popped]').exists()).toBe(false);

    await wrapper.find('[data-state-focus]').trigger('click');
    expect(popup.focus).toHaveBeenCalled();
    await wrapper.find('[data-state-dock]').trigger('click');
    await nextTick();
    expect(popup.close).toHaveBeenCalled();
    expect(wrapper.find('[data-state-entry="Mira"]').exists()).toBe(true);

    mocks.chat.extensionRecords = [];
    await nextTick();
    expect(own.find('[data-state-empty]').text()).toContain('Nothing here right now');
    open.mockRestore();
  });
});
