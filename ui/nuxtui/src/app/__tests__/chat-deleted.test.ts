import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, reactive } from 'vue';

const h = vi.hoisted(() => ({
  route: null as any,
  replace: vi.fn(async () => undefined),
  toastAdd: vi.fn(),
  chats: null as any,
  chat: null as any,
  workspace: null as any,
  rowUi: null as any,
}));

vi.mock('vue-router', () => ({
  useRoute: () => h.route,
  useRouter: () => ({ currentRoute: { get value() { return h.route; } }, replace: h.replace, push: vi.fn(async () => undefined) }),
}));

vi.mock('@nuxt/ui/composables/useToast', () => ({
  useToast: () => ({ add: h.toastAdd }),
}));

vi.mock('@/stores', () => ({
  useChatsStore: () => h.chats,
  useChatStore: () => h.chat,
  useChatWorkspaceStore: () => h.workspace,
  useChatRowUiStore: () => h.rowUi,
}));

import { useChatDeletedHandler } from '../chat-deleted';

const scopes: Array<{ stop: () => void }> = [];

function install(): void {
  const scope = effectScope();
  scope.run(() => useChatDeletedHandler());
  scopes.push(scope);
}

beforeEach(() => {
  vi.clearAllMocks();
  h.replace.mockReset();
  h.replace.mockResolvedValue(undefined);
  h.route = reactive({ name: 'chat', params: { id: 'c1' } as Record<string, unknown> });
  h.chats = reactive({ lastDeletion: null as { chatId: string; seq: number } | null });
  h.chat = reactive({ activeChatId: 'c1' as string | null, closeChat: vi.fn() });
  h.workspace = reactive({ evictChat: vi.fn() });
  h.rowUi = reactive({ clearChat: vi.fn() });
});

afterEach(() => {
  for (const scope of scopes.splice(0)) scope.stop();
});

describe('useChatDeletedHandler', () => {
  it('evicts per-chat state and redirects an open deleted chat route to Chats with a notice', async () => {
    install();
    h.chats.lastDeletion = { chatId: 'c1', seq: 1 };
    await nextTick();

    expect(h.rowUi.clearChat).toHaveBeenCalledWith('c1');
    expect(h.workspace.evictChat).toHaveBeenCalledWith('c1');
    expect(h.chat.closeChat).toHaveBeenCalledTimes(1);
    expect(h.toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Chat deleted', description: expect.stringContaining('#c1') }),
    );
    expect(h.replace).toHaveBeenCalledWith('/');
  });

  it('evicts caches for an inactive deleted chat without closing or navigating', async () => {
    h.chat.activeChatId = 'c2';
    h.route.params = { id: 'c2' };
    install();
    h.chats.lastDeletion = { chatId: 'c1', seq: 1 };
    await nextTick();

    expect(h.rowUi.clearChat).toHaveBeenCalledWith('c1');
    expect(h.workspace.evictChat).toHaveBeenCalledWith('c1');
    expect(h.chat.closeChat).not.toHaveBeenCalled();
    expect(h.toastAdd).not.toHaveBeenCalled();
    expect(h.replace).not.toHaveBeenCalled();
  });

  it('does not navigate or toast inside popout windows (PopoutView owns its reset notice)', async () => {
    h.route = reactive({ name: 'popout', params: { surface: 'chat.party' } as Record<string, unknown> });
    install();
    h.chats.lastDeletion = { chatId: 'c1', seq: 1 };
    await nextTick();

    expect(h.rowUi.clearChat).toHaveBeenCalledWith('c1');
    expect(h.workspace.evictChat).toHaveBeenCalledWith('c1');
    expect(h.chat.closeChat).toHaveBeenCalledTimes(1);
    expect(h.toastAdd).not.toHaveBeenCalled();
    expect(h.replace).not.toHaveBeenCalled();
  });
});
