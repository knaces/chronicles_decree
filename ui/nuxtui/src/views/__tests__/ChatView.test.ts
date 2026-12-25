// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';
import { mount } from '@vue/test-utils';

const h = vi.hoisted(() => ({ chat: null as any, workerError: null as any }));

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: 'c1' } }),
  useRouter: () => ({ currentRoute: { value: { params: { id: 'c1' } } }, push: vi.fn() }),
}));
vi.mock('@/stores', () => ({
  useChatStore: () => h.chat,
  useChatWorkspaceStore: () => ({ bindChat: vi.fn() }),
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

  it('shows why a chat that is not stored could not be opened', () => {
    expect(shown({ stored: false, loading: false, error: failure })).toBe('[data-chat-open-error-wrap]');
    expect(shown({ stored: false }, failure)).toBe('[data-chat-open-error-wrap]');
  });
});
