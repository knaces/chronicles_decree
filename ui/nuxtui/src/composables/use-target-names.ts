// Names for activity and toast target labels, from the mirrored lists.
import type { ActivityNames } from '@/components/activity/activity-helpers';
import { useChatsStore, useCollectionsStore } from '@/stores';

export function useTargetNames(): ActivityNames {
  const chats = useChatsStore();
  const collections = useCollectionsStore();
  return {
    chat: (id) => chats.get(id)?.name,
    universe: (id) => collections.universes.find((card) => card.id === id)?.name,
    character: (id) => collections.characters.find((card) => card.id === id)?.name,
  };
}
