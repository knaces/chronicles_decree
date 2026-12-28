// The switches of a shared lorebook for the open chat, as the props and the
// listener of LorebookReader. The dialog and the own window both bind them.
import { computed } from 'vue';
import { useChatSwitches } from '@/composables/chat-switches';
import { useChatStore } from '@/stores';

export function useLoreEntrySwitches(chatId: () => string, ofUniverse: () => boolean) {
  const chat = useChatStore();
  const entries = useChatSwitches('toggles.lore_entries');
  const books = useChatSwitches('toggles.lorebook');

  return computed(() => ({
    switches: chatId() && chat.settings && chat.activeChatId === chatId() ? entries.switches() : undefined,
    bookOff: ofUniverse() && books.switches().universe === false,
    disabled: entries.saving.value !== '',
    'onUpdate:switches': (next: Record<string, boolean>) => void entries.save(next, 'entries', 'The entry'),
  }));
}
