import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { sync } from '@/sync';
import type { ChatDoc } from '@/sync';
import type {
  Chat,
  ChatCreateRequestStrict,
  ChatUpdateRequestStrict,
} from '../contracts/wire.generated';
import { toUiError } from './helpers';
import { useChatLorebooksStore } from './chatLorebooks';
import { useSessionStore } from './session';
import { withStepUp } from './step-up';
import { useUiStateStore } from './uiState';
import type { UiError } from './types';

// Chat list store: summaries from the Dexie mirror (sorted by last activity),
// CRUD actions, and the landing "last chat" helper (persisted in ui.prefs).
// Server Chat is `{id, name, created_at, updated_at, revision}` (unix ms).

function activityTimestamp(chat: ChatDoc): number {
  return chat.updated_at;
}

function sortByActivity(chats: readonly ChatDoc[]): ChatDoc[] {
  return [...chats].sort((a, b) => {
    const at = activityTimestamp(a);
    const bt = activityTimestamp(b);
    if (at !== bt) return bt - at;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export const useChatsStore = defineStore('chats', () => {
  const session = useSessionStore();
  const uiState = useUiStateStore();

  const loading = ref(false);
  const error = ref<UiError | null>(null);
  const initialized = ref(false);

  const chatDocs = useObservable(sync.observeChats(), {
    initialValue: [] as ChatDoc[],
    onError: (err: unknown) => {
      error.value = toUiError(err);
    },
  });

  /** All known chat summaries sorted by last activity desc. */
  const chats = computed<ChatDoc[]>(() => sortByActivity(chatDocs.value ?? []));
  const sortedChats = computed<ChatDoc[]>(() => chats.value);

  const byId = computed(() => {
    const map = new Map<string, ChatDoc>();
    for (const chat of chats.value) map.set(chat.id, chat);
    return map;
  });

  function get(id: string): ChatDoc | undefined {
    return byId.value.get(id);
  }

  /** Persisted last-opened chat id, resolved against existing chats (or null). */
  const lastChatId = computed<string | null>(() => {
    const stored = uiState.prefs.lastChatId;
    if (!stored) return null;
    return byId.value.has(stored) ? stored : null;
  });

  const lastChat = computed<ChatDoc | null>(() => {
    const id = lastChatId.value;
    return id ? byId.value.get(id) ?? null : null;
  });

  async function refresh(): Promise<Chat[] | null> {
    loading.value = true;
    error.value = null;
    try {
      const res = await withStepUp(() => sync.chats.list());
      return res.chats;
    } catch (err) {
      error.value = toUiError(err);
      return null;
    } finally {
      loading.value = false;
    }
  }

  async function create(payload: ChatCreateRequestStrict): Promise<Chat | null> {
    error.value = null;
    try {
      return await withStepUp(() => sync.chats.create(payload));
    } catch (err) {
      error.value = toUiError(err);
      return null;
    }
  }

  /** Rename a chat (PUT `{expected_revision, name}`). */
  async function update(
    id: string,
    name: string,
    expectedRevision?: number,
  ): Promise<Chat | null> {
    const expected = expectedRevision ?? get(id)?.revision ?? 0;
    const body: ChatUpdateRequestStrict = { expected_revision: expected, name };
    error.value = null;
    try {
      return await withStepUp(() => sync.chats.update(id, body));
    } catch (err) {
      error.value = toUiError(err);
      return null;
    }
  }

  /** Delete a chat (`DELETE /chats/{id}` with body `{expected_revision}`). */
  async function remove(id: string, expectedRevision?: number): Promise<boolean> {
    const expected = expectedRevision ?? get(id)?.revision ?? 0;
    error.value = null;
    try {
      await withStepUp(() => sync.chats.delete(id, { expected_revision: expected }));
      useChatLorebooksStore().invalidateChat(id);
      if (uiState.prefs.lastChatId === id) void clearLastChat();
      return true;
    } catch (err) {
      error.value = toUiError(err);
      return false;
    }
  }

  /** Remember the last-opened chat (ui.prefs.lastChatId, no rows created by reads). */
  async function recordLastChat(id: string): Promise<boolean> {
    return uiState.setPref('lastChatId', id);
  }

  async function clearLastChat(): Promise<boolean> {
    return uiState.setPref('lastChatId', null);
  }

  /** Client-side landing list filter (id / name). */
  function filterChats(text: string): ChatDoc[] {
    const needle = text.trim().toLowerCase();
    if (!needle) return chats.value;
    return chats.value.filter((chat) =>
      [chat.id, chat.name].join(' ').toLowerCase().includes(needle),
    );
  }

  /** Subscribe is established at setup; init marks readiness and loads when signed in. */
  function init(): void {
    if (initialized.value) return;
    initialized.value = true;
    if (session.authenticated) void refresh();
  }

  watch(
    () => session.authenticated,
    (authed) => {
      if (initialized.value && authed) void refresh();
    },
  );

  function clearError(): void {
    error.value = null;
  }

  return {
    // state
    chats,
    sortedChats,
    loading,
    error,
    initialized,
    lastChatId,
    lastChat,
    // lookups
    byId,
    get,
    filterChats,
    // actions
    init,
    refresh,
    create,
    update,
    remove,
    recordLastChat,
    clearLastChat,
    clearError,
  };
});
