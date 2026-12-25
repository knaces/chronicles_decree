// Window-level chat-deleted consumer: every window (shell tabs and popouts)
// clears per-chat in-memory UI state when the sync worker announces deletion,
// independent of which window issued the delete. The main window redirects an
// open deleted chat route to Chats with a notice; popouts render their own
// reset notice in PopoutView.
import { watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useToast } from '@nuxt/ui/composables/useToast';
import { useChatRoute } from './chat-route';
import {
  useChatRowUiStore,
  useChatStore,
  useChatWorkspaceStore,
  useChatsStore,
} from '@/stores';

/** Install the chat-deleted watcher once at app root. */
export function useChatDeletedHandler(): void {
  const route = useRoute();
  const { chatId: openChatId } = useChatRoute();
  const router = useRouter();
  const toast = useToast();
  const chats = useChatsStore();
  const chat = useChatStore();
  const workspace = useChatWorkspaceStore();
  const rowUi = useChatRowUiStore();

  watch(
    () => chats.lastDeletion,
    (deletion) => {
      if (!deletion) return;
      const chatId = deletion.chatId;
      rowUi.clearChat(chatId);
      workspace.evictChat(chatId);
      if (chat.activeChatId === chatId) chat.closeChat();
      if (route.name === 'popout') return;
      if (openChatId.value !== chatId) return;
      toast.add({
        title: 'Chat deleted',
        description: `Chat #${chatId} was deleted.`,
        color: 'neutral',
      });
      void router.replace('/').catch(() => {
        // Redundant/aborted navigation is harmless; the chat is already gone.
      });
    },
    { immediate: true },
  );
}
