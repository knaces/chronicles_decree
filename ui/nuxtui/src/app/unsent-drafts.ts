// Shows the text of messages a restore kept from being sent when their chat is
// gone too: one toast per chat, in every main window, until one of them copies
// or closes it. Popouts stay quiet.
import { watch } from 'vue';
import { useRoute } from 'vue-router';
import { useToast } from '@nuxt/ui/composables/useToast';
import { copyToClipboard } from '@/components/context/context-helpers';
import { useUnsentDraftsStore } from '@/stores';

const TEXT_CLASS = 'whitespace-pre-wrap break-words select-text';

/** Install the unsent-text notice once at app root. */
export function useUnsentDraftsNotice(): void {
  const route = useRoute();
  const toast = useToast();
  const drafts = useUnsentDraftsStore();
  const shown = new Set<string>();
  const toastId = (chatId: string): string => `unsent-draft:${chatId}`;

  async function copy(chatId: string, text: string): Promise<void> {
    if (await copyToClipboard(text)) await drafts.settle(chatId);
    else {
      toast.update(toastId(chatId), {
        title: 'Could not copy. Select the text to copy it.',
        duration: 0,
        ui: { description: TEXT_CLASS },
      });
    }
  }

  watch(
    () => (route.name === 'popout' ? [] : drafts.stranded),
    (stranded) => {
      for (const chatId of shown) {
        if (stranded.some((draft) => draft.chatId === chatId)) continue;
        shown.delete(chatId);
        toast.remove(toastId(chatId));
      }
      for (const { chatId, text } of stranded) {
        if (shown.has(chatId)) continue;
        shown.add(chatId);
        toast.add({
          id: toastId(chatId),
          title: 'Not sent: the restored backup does not have this chat',
          description: text,
          color: 'warning',
          duration: 0,
          ui: { description: `${TEXT_CLASS} line-clamp-6` },
          actions: [
            { label: 'Copy text', closeOnClick: false, onClick: () => void copy(chatId, text) },
          ],
          'onUpdate:open': (open: boolean) => {
            if (!open) void drafts.settle(chatId);
          },
        });
      }
    },
    { immediate: true },
  );
}
