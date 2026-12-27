// The characters of the open chat as the server sees them: the user's own, then
// the party in its order, each once. Their cards bring instructions, regex rules
// and stored data, named after them where a chat switches them.
import { computed, onMounted } from 'vue';
import { useChatStore, useCollectionsStore } from '@/stores';
import type { InstructionSet, SheetData } from '@/contracts/wire.generated';
import { entityDisplayName } from '@/shared/entities';

export interface ChatCharacter {
  id: string;
  name: string;
  data: SheetData;
}

/** What a chat calls a rule or instruction of a character. */
export const ownedId = (characterId: string, id: string): string => `${characterId}/${id}`;

/** The instructions of the characters under the names a chat switches them by. */
export function characterInstructions(characters: readonly ChatCharacter[]): (InstructionSet & { label: string })[] {
  return characters.flatMap(({ id, name, data }) =>
    [...(data.instructions ?? []), ...(data.post_instructions ?? [])].map((set) => ({
      ...set, name: ownedId(id, set.name), label: `${name}: ${set.name}`,
    })));
}

export function useChatCharacters(chatId: () => string) {
  const chat = useChatStore();
  const collections = useCollectionsStore();
  onMounted(() => void collections.ensureLoaded('characters'));
  return computed<ChatCharacter[]>(() => {
    // The roster is known for the open chat only.
    const party = chat.activeChatId === chatId() ? chat.party : null;
    const ids = [party?.user?.character_id, ...(party?.members ?? []).map((member) => member.character_id)];
    return [...new Set(ids)].flatMap((id) => {
      const sheet = id ? collections.characters?.find((item) => item.id === id) : undefined;
      return sheet ? [{ id: sheet.id, name: entityDisplayName(sheet), data: sheet.data }] : [];
    });
  });
}
