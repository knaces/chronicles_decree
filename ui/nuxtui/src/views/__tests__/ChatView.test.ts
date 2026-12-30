// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { h as createElement, reactive } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';

const h = vi.hoisted(() => ({ chat: null as any, workerError: null as any, listed: undefined as any, remove: null as any }));

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: 'c1' } }),
  useRouter: () => ({ currentRoute: { value: { name: 'chat', params: { id: 'c1' } } }, push: vi.fn() }),
}));
vi.mock('@/stores', () => ({
  useChatStore: () => h.chat,
  useChatWorkspaceStore: () => ({ bindChat: vi.fn() }),
  useChatsStore: () => ({ get: () => h.listed, remove: (id: string) => h.remove(id), clearError: vi.fn() }),
  useSessionStore: () => ({}),
  resolveWorkerBootError: () => h.workerError,
}));
vi.mock('@/composables/use-chat-presence', () => ({ useChatPresence: vi.fn() }));
vi.mock('@/components/chat/ChatWorkspace.vue', () => ({
  default: { name: 'ChatWorkspace', template: '<div data-workspace />' },
}));

import ChatView from '../ChatView.vue';

function shown(state: Record<string, unknown>, workerError: unknown = null): string {
  Object.assign(h.chat, state);
  h.workerError = workerError;
  const wrapper = mount(ChatView, { global: { stubs: { UAlert: true } } });
  const parts = ['[data-workspace]', '[data-chat-loading]', '[data-chat-open-error-wrap]'];
  const found = parts.filter((part) => wrapper.find(part).exists()).join();
  wrapper.unmount();
  return found;
}

describe('ChatView', () => {
  const failure = { code: 'network', message: 'offline' };

  beforeEach(() => {
    h.chat = reactive({ stored: null, loading: true, error: null, openChat: vi.fn(), closeChat: vi.fn() });
  });

  it('shows a stored chat at once, whatever the server or worker does', () => {
    expect(shown({ stored: true })).toBe('[data-workspace]');
    expect(shown({ stored: true, loading: false, error: failure })).toBe('[data-workspace]');
    expect(shown({ stored: true }, failure)).toBe('[data-workspace]');
  });

  it('shows the skeleton only for a chat that is not stored', () => {
    expect(shown({ stored: null })).toBe('');
    expect(shown({ stored: false })).toBe('[data-chat-loading]');
    // Read, but not yet seen in Dexie by this window.
    expect(shown({ stored: false, loading: false })).toBe('[data-chat-loading]');
  });

  it('shows only the reason and Delete for a chat the server cannot read, also when a copy is stored', async () => {
    h.listed = { id: 'c1', unreadable: 'older' };
    expect(shown({ stored: true, loading: true })).toBe('[data-chat-loading]');
    const message = 'This chat was made with an older version.';
    Object.assign(h.chat, { stored: true, loading: false, error: { code: 'chat_unreadable', message, status: 422 } });
    h.remove = vi.fn(async () => true);
    const wrapper = mount(UApp, { props: { toaster: null }, slots: { default: () => createElement(ChatView) }, attachTo: document.body });
    expect(wrapper.find('[data-workspace]').exists()).toBe(false);
    expect(wrapper.text()).toContain(message);
    expect(wrapper.text()).not.toContain('chat_unreadable');
    expect(wrapper.find('[data-chat-retry]').exists()).toBe(false);
    await wrapper.find('[data-chat-delete-unreadable]').trigger('click');
    await flushPromises();
    expect(h.remove).not.toHaveBeenCalled();
    const confirm = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button, [role="alertdialog"] button')].find((b) => b.textContent?.includes('Delete chat'));
    confirm!.click();
    await flushPromises();
    expect(h.remove).toHaveBeenCalledWith('c1');
    wrapper.unmount();
    h.listed = undefined;
  });

  it('shows why a chat that is not stored could not be opened', () => {
    expect(shown({ stored: false, loading: false, error: failure })).toBe('[data-chat-open-error-wrap]');
    expect(shown({ stored: false }, failure)).toBe('[data-chat-open-error-wrap]');
  });
});
