// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import type { SurfaceContext } from '@/surfaces/types';
import { chat, lore, makeEntry, makeNote, quickEntry, resetLore, useUniverse } from './lore-mock';

vi.mock('@/stores', async () => (await import('./lore-mock')).storesMock());

import { chooseItem, openMenu } from './menu';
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

  it('shows the starred entries above the lorebook and opens its entries in their place', async () => {
    resetLore({
      starred: [makeNote()],
      entries: [quickEntry(), makeEntry({ id: 'e2' })],
    });
    const wrapper = mountPanel();
    await flush();
    expect(wrapper.findAll('h2').map((heading) => heading.text())).toEqual(['Starred', 'Lorebook']);

    await wrapper.find('[data-lorebooks-select="chat"]').trigger('click');
    await flush();
    expect(wrapper.find('[data-lorebooks-selected="chat"]').exists()).toBe(true);
    expect(wrapper.find('[data-starred-section]').exists()).toBe(false);

    await wrapper.find('[data-lorebooks-back]').trigger('click');
    await flush();
    expect(wrapper.find('[data-starred-section]').exists()).toBe(true);
  });

  it('adds an entry in one click, and leads from a note to its entry', async () => {
    resetLore({ starred: [makeNote()], entries: [quickEntry()] });
    const wrapper = mountPanel();
    await flush();
    await wrapper.find('[data-lorebooks-new-entry]').trigger('click');
    await flush();
    expect(wrapper.find('[data-chat-entry-editor]').text()).toContain('New entry for this chat');
    await wrapper.find('[data-footer-cancel]').trigger('click');
    await wrapper.find('[data-lorebooks-back]').trigger('click');
    await flush();
    await openMenu(wrapper.find('[data-starred-menu]'));
    await chooseItem('Show in the lorebook');
    expect(wrapper.find('[data-chat-entry-editor]').text()).toContain('Note 1');
  });

  it('locks the lorebook while a starred entry is open in its editor', async () => {
    resetLore({ starred: [makeNote({ entry_id: 'Reef', book_scope: 'universe' })] });
    useUniverse({ Reef: {} });
    const wrapper = mountPanel();
    await flush();
    await openMenu(wrapper.find('[data-starred-menu]'));
    await chooseItem('Edit for this chat');
    await flush();
    expect(wrapper.find('[data-chat-entry-editor]').exists()).toBe(true);
    expect(wrapper.find('[data-lorebooks-select="chat"]').attributes('disabled')).toBeDefined();

    await wrapper.find('[data-footer-cancel]').trigger('click');
    await flush();
    expect(wrapper.find('[data-chat-entry-editor]').exists()).toBe(false);
    expect(wrapper.find('[data-lorebooks-select="chat"]').attributes('disabled')).toBeUndefined();
  });

  it('shows the loading skeleton with no data and a busy strip when refreshing existing data', async () => {
    resetLore({ loading: true });
    const wrapper = mountPanel();
    await flush();
    expect(wrapper.find('[data-lore-loading]').exists()).toBe(true);
    expect(wrapper.find('[data-lore-loading]').attributes('aria-busy')).toBe('true');
    expect(wrapper.find('[data-starred-section]').exists()).toBe(false);
    expect(wrapper.find('[data-lorebooks-section]').exists()).toBe(false);

    lore.loading = false;
    lore.starred = [makeNote()];
    lore.entries = [makeEntry()];
    await flush();
    expect(wrapper.find('[data-starred-section]').exists()).toBe(true);
    expect(wrapper.find('[data-lorebooks-section]').exists()).toBe(true);
    expect(wrapper.find('[data-lore-loading]').exists()).toBe(false);

    lore.loading = true;
    await flush();
    expect(wrapper.find('[data-lore-loading]').exists()).toBe(true);
    expect(wrapper.find('[data-starred-section]').exists()).toBe(true);
    expect(wrapper.find('[data-lorebooks-section]').exists()).toBe(true);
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
    expect(wrapper.find('[data-lorebooks-section]').exists()).toBe(false);

    chat.activeChatId = 'c9';
    await flush();
    expect(lore.load).toHaveBeenCalledTimes(1);
    expect(lore.load).toHaveBeenCalledWith('c9');
    expect(wrapper.find('[data-lore-unavailable]').exists()).toBe(false);
    expect(wrapper.find('[data-starred-section]').exists()).toBe(true);
    expect(wrapper.find('[data-lorebooks-section]').exists()).toBe(true);
  });
});
