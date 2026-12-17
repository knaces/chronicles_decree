import { computed } from 'vue';
import type { ComputedRef } from 'vue';
import { useChatStore } from '@/stores';
import type { SurfaceContext } from '@/surfaces';

// Chat-context resolution shared by surf* panels: pinned `context.chatId`
// wins; otherwise the active chat store. Popout windows have no active chat,
// so the pinned chat is opened in that window's store on demand. When another
// chat is already active in this window, surfaces stay read-only for a pinned
// foreign chat instead of retargeting the user's workspace.

export function contextChatId(context?: SurfaceContext | null): string | null {
  const id = context?.chatId;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

export interface SurfaceChatScope {
  chat: ReturnType<typeof useChatStore>;
  resolvedChatId: ComputedRef<string | null>;
  activeMatches: ComputedRef<boolean>;
  ensureChat: () => Promise<boolean>;
}

export function useSurfaceChat(context?: SurfaceContext | null): SurfaceChatScope {
  const chat = useChatStore();
  const resolvedChatId = computed<string | null>(
    () => contextChatId(context) ?? chat.activeChatId,
  );
  const activeMatches = computed<boolean>(
    () => resolvedChatId.value === null || chat.activeChatId === resolvedChatId.value,
  );

  async function ensureChat(): Promise<boolean> {
    const id = resolvedChatId.value;
    if (!id) return false;
    if (chat.activeChatId === id) return true;
    if (!chat.activeChatId) {
      await chat.openChat(id);
      return chat.activeChatId === id;
    }
    return false;
  }

  return { chat, resolvedChatId, activeMatches, ensureChat };
}
