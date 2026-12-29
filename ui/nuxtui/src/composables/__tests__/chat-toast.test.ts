import { beforeEach, expect, it, vi } from 'vitest';
import { reactive } from 'vue';
import { useChatToast } from '../chat-toast';

const mocks = vi.hoisted(() => ({ chat: null as any, add: vi.fn(() => ({ id: 't1' })), remove: vi.fn() }));
vi.mock('@/stores', () => ({ useChatStore: () => mocks.chat }));
vi.mock('@nuxt/ui/composables/useToast', () => ({ useToast: () => ({ add: mocks.add, remove: mocks.remove }) }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.chat = reactive({ activeChatId: 'c1' });
});

it('takes a message with buttons away when another chat opens', () => {
  useChatToast()('c1', { title: 'Reset' });
  expect(mocks.remove).not.toHaveBeenCalled();
  mocks.chat.activeChatId = 'c2';
  expect(mocks.remove).toHaveBeenCalledExactlyOnceWith('t1');
});

it('does not show one for a chat that was left meanwhile', () => {
  useChatToast()('c0', { title: 'Reset' });
  expect(mocks.add).not.toHaveBeenCalled();
});
