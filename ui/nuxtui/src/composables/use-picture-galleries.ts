// The galleries a chat or a card can take pictures from: the card's own, those of
// the party, and those of the card's characters.
import { computed, type ComputedRef } from 'vue';
import type { MediaKind } from '@/shared/entity-kinds';
import { bundledCharacterMediaId } from '@/shared/universe-characters';
import { chatSettingValue, useChatStore, useCollectionsStore, useLibraryStore } from '@/stores';

export interface PictureGallery {
  kind: MediaKind;
  id: string;
  /** Empty for the card's own gallery. */
  name: string;
}

/** The card whose stored data is edited: what is saved of it has galleries. */
export interface StorageCard {
  universe_id?: string;
  character_id?: string;
  /** It is a character, in the library or in a universe. */
  character?: boolean;
}

/** The galleries of a card, or without one those of the open chat. */
export function usePictureGalleries(edited: () => StorageCard | undefined): {
  cardId: ComputedRef<string>;
  galleries: ComputedRef<PictureGallery[]>;
  load: () => Promise<void>;
} {
  const chat = useChatStore();
  const collections = useCollectionsStore();
  const library = useLibraryStore();
  const cardId = computed(() => edited()?.universe_id ?? (edited() ? '' : String(chatSettingValue(chat.settings, 'universe_id') ?? '')));
  const galleries = computed<PictureGallery[]>(() => {
    const card = collections.universes.find((entry) => entry.id === cardId.value);
    const own = edited()?.character_id;
    const members = edited() ? [] : (chat.party?.members ?? []).filter((member) => member.character_id);
    return [
      ...(own ? [{ kind: 'characters', id: own, name: '' } as const] : []),
      ...(cardId.value ? [{ kind: 'universes', id: cardId.value, name: '' } as const] : []),
      ...members.map((member): PictureGallery => ({ kind: 'characters', id: member.character_id, name: member.name })),
      ...(card?.data.characters ?? []).map((character): PictureGallery => ({
        kind: 'universes', id: bundledCharacterMediaId(cardId.value, character.key), name: character.name,
      })),
    ];
  });
  async function load(): Promise<void> {
    await collections.ensureLoaded('universes');
    await Promise.all(galleries.value.map((gallery) => library.loadEntityMedia(gallery.kind, gallery.id)));
  }
  return { cardId, galleries, load };
}
