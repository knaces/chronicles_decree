import { defineStore } from 'pinia';
import { computed } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { watchDebounced } from '@vueuse/core';
import { sync } from '@/sync';
import type { RecordDoc } from '@/sync';
import { mediaKindForImageKind } from '@/shared/entity-kinds';
import type { EntityImageKind } from '@/shared/entity-kinds';
import type { EntityAvatarsResponse } from '../contracts/wire.generated';
import { useCollectionsStore } from './collections';
import { useLibraryStore } from './library';
import { runStoreMutation } from './mutation';

// The picture that stands for a character or universe: the first one of its
// gallery, and the covers of scenarios. One mirrored list serves every window; it is read again whenever a
// gallery may have changed.

export const useAvatarsStore = defineStore('avatars', () => {
  const collections = useCollectionsStore();
  const library = useLibraryStore();
  const listed = useObservable(sync.observeRecord<EntityAvatarsResponse>('avatars', 'default'), {
    initialValue: undefined as RecordDoc<EntityAvatarsResponse> | undefined,
    // Without the list everyone keeps their initials.
    onError: () => undefined,
  });
  const byOwner = computed(
    () => new Map((listed.value?.data.avatars ?? []).map((a) => [`${a.entity_kind}:${a.entity_id}`, a.asset_id])),
  );

  /** Bytes URL of the avatar; empty without one. */
  function urlFor(kind: EntityImageKind, id: string): string {
    const asset = byOwner.value.get(`${kind}:${id}`);
    return asset ? sync.media.assetBytesUrl(mediaKindForImageKind(kind), id, asset) : '';
  }

  /** Bytes URL of the picture a scenario has as its cover; empty without one. */
  function coverFor(universeId: string, scenario: string): string {
    const cover = listed.value?.data.covers.find((one) => one.universe_id === universeId && one.scenario === scenario);
    return cover ? sync.media.assetBytesUrl(mediaKindForImageKind(cover.entity_kind as EntityImageKind), cover.entity_id, cover.asset_id) : '';
  }

  const cards = (list: readonly { id: string; revision: number }[]): string =>
    list.map((card) => `${card.id}:${card.revision}`).join();
  watchDebounced(
    [
      () => cards(collections.universes),
      () => cards(collections.characters),
      () => library.galleryChanges,
    ],
    () => void runStoreMutation(() => sync.media.avatars(), {}),
    { debounce: 100, immediate: true },
  );

  return { urlFor, coverFor };
});
