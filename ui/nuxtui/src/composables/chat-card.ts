// The universe card and scenario a chat plays, and what of the card it can switch.
import { computed } from 'vue';
import { scenarioLabel, useChatStore, useChatsStore, useCollectionsStore } from '@/stores';

export function useChatCard(chatId: () => string) {
  const chat = useChatStore();
  const chats = useChatsStore();
  const collections = useCollectionsStore();

  const values = computed<Record<string, unknown>>(() => {
    const id = chatId();
    if (!id) return {};
    const open = chat.activeChatId === id ? (chat.settings ?? chat.chat?.settings) : null;
    return (open ?? chats.get(id)?.settings)?.values ?? {};
  });
  const text = (key: string): string => {
    const raw = values.value[key];
    return typeof raw === 'string' ? raw.trim() : '';
  };
  const universeId = computed(() => text('universe_id'));
  const scenario = computed(() => text('scenario'));
  const card = computed(() =>
    universeId.value
      ? collections.universes?.find((universe) => universe.id === universeId.value)
      : undefined,
  );
  const cardName = computed(
    () => card.value?.display_name || card.value?.name || card.value?.id || universeId.value,
  );
  const scenarioName = computed(() => (scenario.value ? scenarioLabel(scenario.value) : ''));

  /** The card was edited since: it has no scenario of the name this chat holds. */
  const scenarioGone = computed(
    () =>
      !!card.value?.data &&
      scenario.value !== '' &&
      !card.value.data.scenarios?.some((entry) => entry.name === scenario.value),
  );

  return { values, universeId, scenario, card, cardName, scenarioName, scenarioGone };
}
