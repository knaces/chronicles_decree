// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount } from '@vue/test-utils';

const mocks = vi.hoisted(() => ({ chat: null as any }));
vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  mocks.chat = reactive({
    activeChatId: 'c1',
    extensionRecords: [] as unknown[],
    extensionDefinitions: [
      {
        ext_uid: 'demo',
        namespaces: [{
          name: 'stats', label: 'Party', fields: [{ name: 'hp', label: 'Health' }],
          display: { meters: { hp: { max: 10 } }, actions: [{ label: 'Rest', text: '{entry} rests.' }] },
        }],
      },
    ],
    extensionsLoading: false,
    extensionsError: null,
    loadExtensions: vi.fn(),
    addToDraft: vi.fn(),
    send: vi.fn(),
  });
  return { useChatStore: () => mocks.chat };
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
    expect(wrapper.find('h3').text()).toBe('Party');
    expect(wrapper.find('h4').text()).toBe('<i>Mira</i>');
    expect(wrapper.find('[data-state-field="hp"]').text()).toContain('7 / 10');
    expect(wrapper.find('[role="progressbar"]').attributes('aria-valuenow')).toBe('7');

    await wrapper.find('[data-state-action]').trigger('click');
    expect(mocks.chat.addToDraft).toHaveBeenCalledWith('<i>Mira</i> rests.');
    expect(mocks.chat.send).not.toHaveBeenCalled();
  });
});
