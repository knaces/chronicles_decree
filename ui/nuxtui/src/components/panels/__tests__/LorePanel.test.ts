// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import type { SurfaceContext } from '@/surfaces/types';
import { chat, lore, makeEntry, makeNote, openInApp, quickEntry, resetLore, useUniverse } from './lore-mock';

vi.mock('@/stores', async () => (await import('./lore-mock')).storesMock());
vi.mock('@/app/open-in-app', async () => {
  const { openInApp } = await import('./lore-mock');
  return { useOpenInApp: () => openInApp };
});

import LorePanel from '../LorePanel.vue';

enableAutoUnmount(afterEach);

function mountPanel(context?: SurfaceContext) {
  return mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () => h(LorePanel, context ? { context } : {}),
    },
    attachTo: document.body,
  });
}

async function flush(): Promise<void> {
  await nextTick();
  await flushPromises();
}

beforeEach(() => {
  resetLore();
});

describe('LorePanel', () => {
  it('calls load on mount, on chat switch, and when a pinned context chat is provided', async () => {
    resetLore();
    const wrapper = mountPanel();
    await flush();
    expect(lore.load).toHaveBeenCalledTimes(1);
    expect(lore.load).toHaveBeenCalledWith('c1');

    chat.activeChatId = 'c2';
    await flush();
    expect(lore.load).toHaveBeenCalledTimes(2);
    expect(lore.load).toHaveBeenLastCalledWith('c2');
    wrapper.unmount();

    resetLore();
    const pinned = mountPanel({ surfaceId: 'chat.lore', chatId: 'ctx-chat' });
    await flush();
    expect(lore.load).toHaveBeenCalledTimes(1);
    expect(lore.load).toHaveBeenCalledWith('ctx-chat');
    expect(pinned.find('[data-lore-unavailable]').exists()).toBe(false);
  });

  it('has the starred entries only, and a way to the lorebooks', async () => {
    resetLore({ starred: [makeNote()], entries: [quickEntry(), makeEntry({ id: 'e2' }, { enabled: false })] });
    useUniverse({ Reef: {} });
    const wrapper = mountPanel();
    await flush();
    expect(wrapper.findAll('h2').map((heading) => heading.text())).toEqual(['Starred']);
    expect(wrapper.find('[data-lore-summary]').text()).toBe('2 lorebooks, 2 of 3 entries on');
    expect(wrapper.text()).not.toContain('Harbor');
    await wrapper.find('[data-lore-open-lorebooks]').trigger('click');
    expect(openInApp).toHaveBeenCalledWith('/chat/c1/lorebooks');
  });

  it('shows the loading skeleton only while there is no data', async () => {
    resetLore({ loading: true });
    const wrapper = mountPanel();
    await flush();
    expect(wrapper.find('[data-lore-loading]').exists()).toBe(true);
    expect(wrapper.find('[data-lore-loading]').attributes('aria-busy')).toBe('true');
    expect(wrapper.find('[data-starred-section]').exists()).toBe(false);

    lore.loading = false;
    lore.starred = [makeNote()];
    lore.entries = [makeEntry()];
    await flush();
    expect(wrapper.find('[data-starred-section]').exists()).toBe(true);
    expect(wrapper.find('[data-lore-loading]').exists()).toBe(false);

    lore.loading = true;
    await flush();
    expect(wrapper.find('[data-lore-loading]').exists()).toBe(false);
    expect(wrapper.find('[data-starred-section]').exists()).toBe(true);
  });

  it('shows an error alert with Retry calling load + clearError and Dismiss', async () => {
    resetLore({
      error: { message: 'Lore load failed', code: 'internal', requestId: 'req-500' },
    });
    const wrapper = mountPanel();
    await flush();

    const alert = wrapper.find('[data-lore-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('Lore load failed');
    expect(alert.text()).toContain('Request ID: req-500');

    await wrapper.find('[data-lore-error-retry]').trigger('click');
    await flush();
    expect(lore.clearError).toHaveBeenCalledTimes(1);
    expect(lore.load).toHaveBeenCalledTimes(2);
    expect(lore.load).toHaveBeenLastCalledWith('c1');
    expect(wrapper.find('[data-lore-error]').exists()).toBe(false);

    lore.error = { message: 'Second failure', code: 'internal' };
    await flush();
    expect(wrapper.find('[data-lore-error]').text()).toContain('Second failure');
    await wrapper.find('[data-lore-error-dismiss]').trigger('click');
    await flush();
    expect(lore.clearError).toHaveBeenCalledTimes(2);
    expect(wrapper.find('[data-lore-error]').exists()).toBe(false);
  });

  it('shows the unavailable state with no chat selected and refreshes once a chat appears', async () => {
    chat.activeChatId = null;
    const wrapper = mountPanel();
    await flush();

    const alert = wrapper.find('[data-lore-unavailable]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('No chat selected');
    expect(lore.load).not.toHaveBeenCalled();
    expect(wrapper.find('[data-starred-section]').exists()).toBe(false);

    chat.activeChatId = 'c9';
    await flush();
    expect(lore.load).toHaveBeenCalledTimes(1);
    expect(lore.load).toHaveBeenCalledWith('c9');
    expect(wrapper.find('[data-lore-unavailable]').exists()).toBe(false);
    expect(wrapper.find('[data-starred-section]').exists()).toBe(true);
  });
});
