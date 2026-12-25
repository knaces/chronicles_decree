import { defineStore } from 'pinia';
import { computed, reactive, watch } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { sync } from '@/sync';
import type { DraftDoc } from '@/sync';
import { toUiError } from './helpers';
import { useSessionStore } from './session';

// Messages a restore kept from being sent wait in their chat's draft. When the
// restored data has the chat, its composer shows the text; `stranded` lists the
// others, whose text has no composer.

export const useUnsentDraftsStore = defineStore('unsentDrafts', () => {
  const session = useSessionStore();
  const unsent = useObservable(sync.observeUnsentDrafts(), { initialValue: [] as DraftDoc[] });
  const checked = new Set<string>();
  const missing = reactive(new Set<string>());

  async function check(chatId: string): Promise<void> {
    if (checked.has(chatId)) return;
    checked.add(chatId);
    try {
      await sync.chats.get(chatId);
      await settle(chatId);
    } catch (err) {
      if (toUiError(err).status === 404) missing.add(chatId);
      // Unknown (offline): the mark stays and the next sign-in or load asks again.
      else checked.delete(chatId);
    }
  }

  watch(
    [unsent, () => session.authenticated],
    ([drafts, authenticated]) => {
      if (authenticated) for (const draft of drafts) void check(draft.chatId);
    },
    { immediate: true },
  );

  const stranded = computed(() => unsent.value.filter((draft) => missing.has(draft.chatId)));

  /** The notice is done; the text stays as the draft of that chat id. */
  function settle(chatId: string): Promise<void> {
    return sync.settleUnsentDraft(chatId);
  }

  return { stranded, settle };
});
