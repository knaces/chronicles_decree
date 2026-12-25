import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { sync } from '@/sync';
import type { RecordDoc } from '@/sync';
import { COLLECTION_KINDS, entityKindForCollectionKind } from '@/shared/entity-kinds';
import type { CollectionKind } from '@/shared/entity-kinds';
import type { Book, Card, PromptbookEntry, QuickReply, Sheet } from '../contracts/wire.generated';
import { toUiError } from './helpers';
import { createKeyedResourceLoader, useMirror } from './resource';
import { useSessionStore } from './session';
import type { UiError } from './types';

// Shared read catalog store: universes, characters, promptbook entries,
// lorebooks, and quick replies for chats.new, composer, and chat party/settings
// pickers. Arrays are computed from the record mirrors that sync writes after
// each list/detail/mutation. Per-kind loads are on-demand and single-flight.
// This store is the single owner of the catalog arrays; library.ts owns
// mutations and view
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

const NO_FAVORITES: ReadonlySet<string> = new Set();

function sortQuickReplies(items: readonly QuickReply[]): QuickReply[] {
  return [...items].sort((a, b) => {
    if (a.position !== b.position) return a.position - b.position;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export const useCollectionsStore = defineStore('collections', () => {
  const loaded = ref<Record<CollectionKind, boolean>>(recordForKind(() => false));
  const loading = ref<Record<CollectionKind, boolean>>(recordForKind(() => false));
  const errors = ref<Record<CollectionKind, UiError | null>>(recordForKind(() => null));

  function mirror<T>(kind: CollectionKind) {
    return useMirror<RecordDoc<T>[]>(
      () => sync.observeRecords<T>(entityKindForCollectionKind(kind)),
      [],
      (error) => {
        errors.value = { ...errors.value, [kind]: error };
      },
    );
  }

  const mirrors = {
    universes: mirror<Card>('universes'),
    characters: mirror<Sheet>('characters'),
    promptbook: mirror<PromptbookEntry>('promptbook'),
    lorebooks: mirror<Book>('lorebooks'),
    quickReplies: mirror<QuickReply>('quickReplies'),
  };

  const favoriteDocs = useMirror<RecordDoc<{ ids: string[] }>[]>(
    () => sync.observeRecords<{ ids: string[] }>('favorites'),
    [],
    () => {},
  );
  /** Favorite ids per entity kind, as the last list or toggle reported them. */
  const favorites = computed(
    () => new Map(favoriteDocs.value.value.map((doc) => [doc.id, new Set(doc.data.ids)])),
  );

  function favoriteIds(kind: CollectionKind): ReadonlySet<string> {
    return favorites.value.get(entityKindForCollectionKind(kind)) ?? NO_FAVORITES;
  }

  /** Copy an entity on the server; the new id, or null when it failed. */
  async function duplicate(kind: CollectionKind, id: string): Promise<string | null> {
    errors.value = { ...errors.value, [kind]: null };
    try {
      const copy = await sync.library.duplicate(entityKindForCollectionKind(kind), id);
      await mirrors[kind].pull();
      return copy.id;
    } catch (err) {
      errors.value = { ...errors.value, [kind]: toUiError(err) };
      return null;
    }
  }

  /** Mark or unmark an entity; the mark is per profile and not content. */
  async function setFavorite(kind: CollectionKind, id: string, favorite: boolean): Promise<void> {
    errors.value = { ...errors.value, [kind]: null };
    try {
      await sync.library.setFavorite(entityKindForCollectionKind(kind), id, favorite);
      await favoriteDocs.pull();
    } catch (err) {
      errors.value = { ...errors.value, [kind]: toUiError(err) };
    }
  }

  const universes = computed(() => sortNamed(mirrors.universes.value.value.map((doc) => doc.data)));
  const characters = computed(() =>
    sortNamed(mirrors.characters.value.value.map((doc) => doc.data)),
  );
  const promptbookEntries = computed(() =>
    sortNamed(mirrors.promptbook.value.value.map((doc) => doc.data)),
  );
  const lorebooks = computed(() => sortNamed(mirrors.lorebooks.value.value.map((doc) => doc.data)));
  const quickReplies = computed(() =>
    sortQuickReplies(mirrors.quickReplies.value.value.map((doc) => doc.data)),
  );

  const loader = createKeyedResourceLoader<CollectionKind, void>({
    read: async (kind) => {
      await sync.library[kind].list();
      await mirrors[kind].pull();
      await favoriteDocs.pull();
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

  // The worker wipes the mirror with the session; load again on the next visit.
  const session = useSessionStore();
  watch(
    () => session.mirrorEpoch,
    () => {
      for (const kind of COLLECTION_KINDS) loader.invalidate(kind);
      loaded.value = recordForKind(() => false);
    },
    { flush: 'sync' },
  );

  /** Load a kind once; concurrent callers share a single in-flight load. */
  function ensureLoaded(kind: CollectionKind): Promise<void> {
    return loader.load(kind, false);
  }

  /** Force a kind reload (idempotent skip bypassed). */
  function refresh(kind: CollectionKind): Promise<void> {
    return loader.load(kind, true);
  }

  /** Fetch one universe card into the mirror (chats.new and chat settings). */
  async function loadUniverse(id: string): Promise<Card | null> {
    errors.value = { ...errors.value, universes: null };
    try {
      const card = await sync.library.universes.get(id);
      await mirrors.universes.pull();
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
    favoriteIds,
    setFavorite,
    duplicate,
    loadUniverse,
    clearError,
  };
});
