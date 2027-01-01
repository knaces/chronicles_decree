import { defineStore } from 'pinia';
import { computed, onScopeDispose, ref, watch } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import type { Observable } from 'rxjs';
import { sync } from '@/sync';
import type { ChatDoc } from '@/sync';
import type {
  BundleImportResponse,
  Chat,
  ChatCreateRequestStrict,
  ChatSearchHit,
  ChatUpdateRequestStrict,
} from '../contracts/wire.generated';
import { searchQueryParams } from './chat-core';
import { chatListItem, filterChatList } from './chat-list-core';
import type { ChatListItem } from './chat-list-core';
import { useCollectionsStore } from './collections';
import { toUiError } from './helpers';
import { runStoreMutation } from './mutation';
import { useSessionStore } from './session';
import { useUiStateStore } from './uiState';
import type { UiError } from './types';

// Chat list store: summaries from the Dexie mirror (sorted by last activity),
// CRUD actions, and the landing "last chat" helper (persisted in ui.prefs).
// `active_at` is when the messages last changed; `preview` describes the chat
// without opening it.

function activityTimestamp(chat: ChatDoc): number {
  return chat.active_at;
}

function sortByActivity(chats: readonly ChatDoc[]): ChatDoc[] {
  return [...chats].sort((a, b) => {
    const at = activityTimestamp(a);
    const bt = activityTimestamp(b);
    if (at !== bt) return bt - at;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export interface ChatDeletionSignal {
  chatId: string;
  seq: number;
}

export const useChatsStore = defineStore('chats', () => {
  const session = useSessionStore();
  const uiState = useUiStateStore();
  const collections = useCollectionsStore();

  const loading = ref(false);
  const error = ref<UiError | null>(null);
  const initialized = ref(false);
  /** Last worker-announced chat deletion; app/views react idempotently by chatId. */
  const lastDeletion = ref<ChatDeletionSignal | null>(null);
  let deletionSeq = 0;

  const chatDocs = useObservable(sync.observeChats(), {
    initialValue: [] as ChatDoc[],
    onError: (err: unknown) => {
      error.value = toUiError(err);
    },
  });

  // Worker push covers local deletes and server chat-scope `scope_removed`
  // cleanup for every peer window (main and popouts share one worker port set).
  const chatDeletedStream = (sync as unknown as { chatDeleted$?: Observable<string> }).chatDeleted$;
  const deletionSubscription = chatDeletedStream?.subscribe((chatId) => {
    if (typeof chatId !== 'string' || chatId.length === 0) return;
    lastDeletion.value = { chatId, seq: ++deletionSeq };
  });
  onScopeDispose(() => {
    deletionSubscription?.unsubscribe();
  });

  /** All known chat summaries sorted by last activity desc. */
  const chats = computed<ChatDoc[]>(() => sortByActivity(chatDocs.value ?? []));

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

  // One-shot actions over the shared mutation wrapper (errors capture into
  // `error`); there is no cached idempotent single-flight loader in this store.
  async function refreshList(options: { preserveError?: boolean } = {}): Promise<Chat[] | null> {
    loading.value = true;
    if (!options.preserveError) error.value = null;
    try {
      const result = await runStoreMutation(() => sync.chats.list(), {
        onError: (ui) => {
          if (!options.preserveError) error.value = ui;
        },
        onConflict: (ui) => {
          if (!options.preserveError) error.value = ui;
        },
      });
      return result.ok ? result.value.chats : null;
    } finally {
      loading.value = false;
    }
  }

  async function refresh(): Promise<Chat[] | null> {
    return refreshList();
  }

  async function create(payload: ChatCreateRequestStrict): Promise<Chat | null> {
    error.value = null;
    const result = await runStoreMutation(() => sync.chats.create(payload), {
      onError: (ui) => {
        error.value = ui;
      },
      onConflict: (ui) => {
        error.value = ui;
      },
    });
    // Creating the chat copied these into the library.
    if (result.ok && (payload.universe_characters?.length ?? 0) > 0) {
      void collections.refresh('characters');
    }
    return result.ok ? result.value : null;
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
    const result = await runStoreMutation(() => sync.chats.update(id, body), {
      onError: (ui) => {
        error.value = ui;
      },
      onConflict: (ui) => {
        error.value = ui;
      },
    });
    return result.ok ? result.value : null;
  }

  /** Delete a chat (`DELETE /chats/{id}` with body `{expected_revision}`). */
  async function remove(id: string, expectedRevision?: number): Promise<boolean> {
    const expected = expectedRevision ?? get(id)?.revision ?? 0;
    error.value = null;
    const result = await runStoreMutation(
      () => sync.chats.delete(id, { expected_revision: expected }),
      {
        onError: (ui) => {
          error.value = ui;
        },
        onConflict: (ui) => {
          // Revision conflict: the worker adopted the server `current` summary
          // before rejecting; refresh the list while keeping the error visible
          // so the dialog stays open with a retry affordance and fresh revision.
          error.value = ui;
          void refreshList({ preserveError: true });
        },
      },
    );
    if (!result.ok) return false;
    if (uiState.prefs.lastChatId === id) void clearLastChat();
    return true;
  }

  /** The chat as an archive; the component downloads it. */
  async function exportArchive(id: string, parts: { pictures: boolean; music: boolean }): Promise<Blob | null> {
    error.value = null;
    const result = await runStoreMutation(() => sync.library.bundles.exportArchive('chat', id, parts.music, parts.pictures), {
      onError: (ui) => {
        error.value = ui;
      },
    });
    return result.ok ? result.value : null;
  }

  /**
   * Add an exported chat (tar.zip) as a new chat. `results[0].id` is the new
   * chat and `unresolved` names what this profile does not have.
   */
  async function importArchive(file: Blob): Promise<BundleImportResponse | null> {
    error.value = null;
    const data = await file.arrayBuffer();
    const result = await runStoreMutation(
      () => sync.library.bundles.importArchive(data, 'skip', 'application/zip'),
      {
        onError: (ui) => {
          error.value = ui;
        },
        onConflict: (ui) => {
          error.value = ui;
        },
      },
    );
    if (!result.ok) return null;
    await refreshList({ preserveError: true });
    return result.value;
  }

  /** Remember the last-opened chat (ui.prefs.lastChatId, no rows created by reads). */
  async function recordLastChat(id: string): Promise<boolean> {
    return uiState.setPref('lastChatId', id);
  }

  async function clearLastChat(): Promise<boolean> {
    return uiState.setPref('lastChatId', null);
  }

  // --- List -------------------------------------------------------------------

  const cards = computed(() => new Map(collections.universes.map((card) => [card.id, card])));
  const pinnedIds = computed(() => new Set(uiState.prefs.pinnedChatIds));
  /** Every chat with the names the list shows and searches. */
  const listItems = computed<ChatListItem[]>(() =>
    chats.value.map((chat) => chatListItem(chat, cards.value, pinnedIds.value)),
  );

  /** Chats matching a search by name, universe, scenario, character or last line. */
  function filterChats(text: string): Chat[] {
    return filterChatList(listItems.value, { text }).map((item) => item.chat);
  }

  async function setPinned(id: string, pinned: boolean): Promise<boolean> {
    const rest = uiState.prefs.pinnedChatIds.filter((entry) => entry !== id && byId.value.has(entry));
    return uiState.setPref('pinnedChatIds', pinned ? [...rest, id] : rest);
  }

  // Profile-wide row search (`search.global`): identical in-flight queries
  // share one facade call; the sequence guard keeps superseded failures from
  // overwriting the current error. The per-query in-flight map stays local:
  // this action returns hits per query instead of maintaining cached loader
  // state (the list refresh above is a mutation adapter, not a loader).
  let globalSearchSeq = 0;
  const globalSearchInFlight = new Map<string, Promise<ChatSearchHit[] | null>>();

  async function searchGlobalChats(
    q: string,
    limit?: number,
  ): Promise<ChatSearchHit[] | null> {
    const trimmed = q.trim();
    if (!trimmed) return [];
    const params = searchQueryParams({ q: trimmed, limit });
    const key = `${trimmed}\u0000${params.limit ?? ''}`;
    const inFlight = globalSearchInFlight.get(key);
    if (inFlight) return inFlight;
    const seq = ++globalSearchSeq;
    error.value = null;
    const entry: { promise?: Promise<ChatSearchHit[] | null> } = {};
    const promise: Promise<ChatSearchHit[] | null> = (async () => {
      try {
        const result = await runStoreMutation(() => sync.searchGlobal(params), {
          isCurrent: () => seq === globalSearchSeq,
          onError: (ui) => {
            error.value = ui;
          },
          onConflict: (ui) => {
            error.value = ui;
          },
        });
        return result.ok ? result.value.hits : null;
      } finally {
        if (globalSearchInFlight.get(key) === entry.promise) globalSearchInFlight.delete(key);
      }
    })();
    entry.promise = promise;
    globalSearchInFlight.set(key, promise);
    return promise;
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
    loading,
    error,
    initialized,
    lastDeletion,
    lastChatId,
    // lookups
    byId,
    get,
    listItems,
    filterChats,
    setPinned,
    // actions
    init,
    refresh,
    create,
    update,
    remove,
    exportArchive,
    importArchive,
    searchGlobalChats,
    recordLastChat,
    clearLastChat,
    clearError,
  };
});
