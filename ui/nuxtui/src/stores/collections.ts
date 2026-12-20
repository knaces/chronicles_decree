import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { sync } from '@/sync';
import type { RecordDoc } from '@/sync';
import { COLLECTION_KINDS, entityKindForCollectionKind } from '@/shared/entity-kinds';
import type { CollectionKind } from '@/shared/entity-kinds';
import type { Book, Card, PromptbookEntry, QuickReply, Sheet } from '../contracts/wire.generated';
import { toUiError } from './helpers';
import { createKeyedResourceLoader } from './resource';
import type { UiError } from './types';

// Shared read catalog store: universes, characters, promptbook entries,
// lorebooks, and quick replies for chats.new, composer, and chat party/settings
// pickers. Arrays are driven by the record mirrors (`sync.observeRecords` kinds
// universe/character/promptbook/lorebook/quick_reply) that sync writes after
// each list/detail/mutation; list fetches also apply their returned snapshot
// immediately. Per-kind loads are on-demand and single-flight. This store is
// the single owner of the catalog arrays; library.ts owns mutations and view
// state, never a duplicate array.

export { COLLECTION_KINDS };
export type { CollectionKind };

function recordForKind<T>(value: () => T): Record<CollectionKind, T> {
  const out = {} as Record<CollectionKind, T>;
  for (const kind of COLLECTION_KINDS) out[kind] = value();
  return out;
}

interface NamedCollectionEntity {
  id: string;
  display_name?: string | null;
  name?: string | null;
}

function sortNamed<T extends NamedCollectionEntity>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    const aLabel = (a.display_name || a.name || a.id).toLowerCase();
    const bLabel = (b.display_name || b.name || b.id).toLowerCase();
    if (aLabel !== bLabel) return aLabel < bLabel ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

function sortQuickReplies(items: readonly QuickReply[]): QuickReply[] {
  return [...items].sort((a, b) => {
    if (a.position !== b.position) return a.position - b.position;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export const useCollectionsStore = defineStore('collections', () => {
  const universes = ref<Card[]>([]);
  const characters = ref<Sheet[]>([]);
  const promptbookEntries = ref<PromptbookEntry[]>([]);
  const lorebooks = ref<Book[]>([]);
  const quickReplies = ref<QuickReply[]>([]);

  const loaded = ref<Record<CollectionKind, boolean>>(recordForKind(() => false));
  const loading = ref<Record<CollectionKind, boolean>>(recordForKind(() => false));
  const errors = ref<Record<CollectionKind, UiError | null>>(recordForKind(() => null));

  function reportMirrorError(kind: CollectionKind, err: unknown): void {
    errors.value = { ...errors.value, [kind]: toUiError(err) };
  }

  // Record-mirror subscriptions: every sync list/detail/mutation response
  // updates the mirror, so catalog arrays react without a manual refresh.
  const universeDocs = useObservable(sync.observeRecords<Card>(entityKindForCollectionKind('universes')), {
    initialValue: [] as RecordDoc<Card>[],
    onError: (err: unknown) => reportMirrorError('universes', err),
  });
  const characterDocs = useObservable(sync.observeRecords<Sheet>(entityKindForCollectionKind('characters')), {
    initialValue: [] as RecordDoc<Sheet>[],
    onError: (err: unknown) => reportMirrorError('characters', err),
  });
  const promptbookDocs = useObservable(sync.observeRecords<PromptbookEntry>(entityKindForCollectionKind('promptbook')), {
    initialValue: [] as RecordDoc<PromptbookEntry>[],
    onError: (err: unknown) => reportMirrorError('promptbook', err),
  });
  const lorebookDocs = useObservable(sync.observeRecords<Book>(entityKindForCollectionKind('lorebooks')), {
    initialValue: [] as RecordDoc<Book>[],
    onError: (err: unknown) => reportMirrorError('lorebooks', err),
  });
  const quickReplyDocs = useObservable(sync.observeRecords<QuickReply>(entityKindForCollectionKind('quickReplies')), {
    initialValue: [] as RecordDoc<QuickReply>[],
    onError: (err: unknown) => reportMirrorError('quickReplies', err),
  });

  watch(
    universeDocs,
    (docs) => {
      universes.value = sortNamed((docs ?? []).map((doc) => doc.data));
    },
    { immediate: true },
  );
  watch(
    characterDocs,
    (docs) => {
      characters.value = sortNamed((docs ?? []).map((doc) => doc.data));
    },
    { immediate: true },
  );
  watch(
    promptbookDocs,
    (docs) => {
      promptbookEntries.value = sortNamed((docs ?? []).map((doc) => doc.data));
    },
    { immediate: true },
  );
  watch(
    lorebookDocs,
    (docs) => {
      lorebooks.value = sortNamed((docs ?? []).map((doc) => doc.data));
    },
    { immediate: true },
  );
  watch(
    quickReplyDocs,
    (docs) => {
      quickReplies.value = sortQuickReplies((docs ?? []).map((doc) => doc.data));
    },
    { immediate: true },
  );

  const loader = createKeyedResourceLoader<CollectionKind, void>({
    read: async (kind) => {
      switch (kind) {
        case 'universes': {
          const items = await sync.library.universes.list();
          universes.value = sortNamed(items);
          break;
        }
        case 'characters': {
          const items = await sync.library.characters.list();
          characters.value = sortNamed(items);
          break;
        }
        case 'promptbook': {
          const items = await sync.library.promptbook.list();
          promptbookEntries.value = sortNamed(items);
          break;
        }
        case 'lorebooks': {
          const items = await sync.library.lorebooks.list();
          lorebooks.value = sortNamed(items);
          break;
        }
        case 'quickReplies': {
          const items = await sync.library.quickReplies.list();
          quickReplies.value = sortQuickReplies(items);
          break;
        }
      }
    },
    isReady: (kind) => loaded.value[kind] === true,
    onStart: (kind) => {
      loading.value = { ...loading.value, [kind]: true };
      errors.value = { ...errors.value, [kind]: null };
    },
    onSuccess: (kind) => {
      loaded.value = { ...loaded.value, [kind]: true };
      errors.value = { ...errors.value, [kind]: null };
    },
    onError: (kind, error) => {
      errors.value = { ...errors.value, [kind]: error };
    },
    onSettled: (kind) => {
      loading.value = { ...loading.value, [kind]: false };
    },
  });

  /** Load a kind once; concurrent callers share a single in-flight load. */
  function ensureLoaded(kind: CollectionKind): Promise<void> {
    return loader.load(kind, false);
  }

  /** Force a kind reload (idempotent skip bypassed). */
  function refresh(kind: CollectionKind): Promise<void> {
    return loader.load(kind, true);
  }

  /**
   * Fetch a universe card detail via `library.universes.get` and keep the
   * cached list entry in sync (used by chats.new when selections need data).
   */
  async function loadUniverse(id: string): Promise<Card | null> {
    errors.value = { ...errors.value, universes: null };
    try {
      const card = await sync.library.universes.get(id);
      const index = universes.value.findIndex((universe) => universe.id === id);
      if (index >= 0) {
        const next = universes.value.slice();
        next[index] = card;
        universes.value = next;
      } else {
        universes.value = sortNamed([...universes.value, card]);
      }
      return card;
    } catch (err) {
      errors.value = { ...errors.value, universes: toUiError(err) };
      return null;
    }
  }

  function clearError(kind: CollectionKind): void {
    if (errors.value[kind] === null) return;
    errors.value = { ...errors.value, [kind]: null };
  }

  return {
    // state
    universes,
    characters,
    promptbookEntries,
    lorebooks,
    quickReplies,
    loaded,
    loading,
    errors,
    // actions
    ensureLoaded,
    refresh,
    loadUniverse,
    clearError,
  };
});
