// The size of a list of lorebook entries that no whole lorebook stands for, such
// as those a chat has on; the server sizes whole lorebooks. Undefined until every
// text is counted.
import { computed, ref, watch } from 'vue';
import { ALWAYS_ACTIVE_LABEL, entryDescription, entryReadingLabels } from '@/components/panels/lore-helpers';
import type { LoreEntryText } from '@/components/panels/lore-helpers';
import { normalizeLoreSpec } from '@/composables/entry-form';
import type { BookSize } from '@/contracts/wire.generated';
import { CHAT_CONNECTION_ROLE, useSettingsStore, useTokenCountsStore } from '@/stores';

export function useLoreSize(entries: () => readonly LoreEntryText[]) {
  const settings = useSettingsStore();
  const counts = useTokenCountsStore();
  const connection = computed(() => settings.connectionById(settings.chatConnectionFor(CHAT_CONNECTION_ROLE)));
  const tokens = ref<ReadonlyMap<string, number>>(new Map());
  let counting = 0;
  watch(
    [
      () => [...new Set(entries().map(entryDescription))].sort().join('\u0000'),
      () => [connection.value?.id, connection.value?.model, connection.value?.tokenizer].join('|'),
    ],
    async () => {
      const turn = ++counting;
      try {
        const counted = await Promise.all(
          [...new Set(entries().map(entryDescription))].map(async (text): Promise<[string, number]> => [
            text,
            text.trim() ? (await counts.count(text, connection.value?.id ?? null)).count : 0,
          ]),
        );
        if (turn === counting) tokens.value = new Map(counted);
      } catch {
        if (turn === counting) tokens.value = new Map();
      }
    },
    { immediate: true },
  );

  /** The switch says that an entry is off, so its labels say the rest. */
  const isAlways = (entry: LoreEntryText): boolean =>
    entryReadingLabels({ key: entry.key, spec: { ...(entry.spec as object), enabled: true } }).includes(ALWAYS_ACTIVE_LABEL);

  function sizeOf(list: readonly LoreEntryText[]): BookSize | undefined {
    if (!list.every((entry) => tokens.value.has(entryDescription(entry)))) return undefined;
    const sum = (part: readonly LoreEntryText[]) =>
      part.reduce((total, entry) => total + (tokens.value.get(entryDescription(entry)) ?? 0), 0);
    const always = list.filter(isAlways);
    const ignoring = list.filter((entry) => normalizeLoreSpec(entry.spec, 'lorebook', entry.key).ignore_budget);
    return {
      entries: list.length,
      tokens: sum(list),
      always_entries: always.length,
      always_tokens: sum(always),
      ignore_budget_entries: ignoring.length,
      ignore_budget_tokens: sum(ignoring),
    };
  }

  return { sizeOf, contextSize: computed(() => connection.value?.context_size) };
}
