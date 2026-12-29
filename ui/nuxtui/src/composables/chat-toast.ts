// A message whose buttons act on one chat: it goes when another chat opens, as
// they would then change that one.
import { watch } from 'vue';
import { useToast } from '@nuxt/ui/composables/useToast';
import { useChatStore } from '@/stores';

export function useChatToast() {
  const toast = useToast();
  const chat = useChatStore();

  /** `chatId` is the chat it is about, read before anything was waited for. */
  return (chatId: string | null, message: Parameters<typeof toast.add>[0]): void => {
    if (chat.activeChatId !== chatId) return;
    const { id } = toast.add(message);
    watch(() => chat.activeChatId, () => toast.remove(id), { once: true, flush: 'sync' });
  };
}
