// Names for activity and toast target labels, from the mirrored lists.
import type { ActivityNames } from '@/components/activity/activity-helpers';
import { useChatsStore, useCollectionsStore } from '@/stores';

function nameOf(
  cards: readonly { id: string; name: string; display_name?: string | null }[],
  id: string,
): string | undefined {
  const card = cards.find((entry) => entry.id === id);
  return card?.display_name || card?.name;
}

export function useTargetNames(): ActivityNames {
  const chats = useChatsStore();
  const collections = useCollectionsStore();
  return {
    chat: (id) => chats.get(id)?.name,
    universe: (id) => nameOf(collections.universes, id),
    character: (id) => nameOf(collections.characters, id),
  };
}
