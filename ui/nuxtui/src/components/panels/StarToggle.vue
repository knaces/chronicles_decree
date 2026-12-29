<script setup lang="ts">
// The star of a lorebook entry: whether it shows in Starred for quick access. It
// changes nothing about the entry. Taking a star away says where the entry stays.
import { computed, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { useChatToast } from '@/composables/chat-toast';
import { useLoreRows } from '@/composables/lore-rows';
import type { LoreRow } from '@/composables/lore-rows';
import { icons } from '@/design/icons';
import { useChatLoreStore, useUiStateStore } from '@/stores';
import { UI_NAMESPACE_NAMES, makeUiKey } from '@/stores/uistate-core';
import { NORMAL_ENTRY_HINT, isNormalEntry } from './lore-helpers';

const props = defineProps<{
  row: LoreRow;
  /** Offered where the entry is not in sight once its star is gone. */
  show?: () => void;
}>();

const lore = useChatLoreStore();
const { starOf, star, rowOf, makeTransient } = useLoreRows();
const uiState = useUiStateStore();
const chatToast = useChatToast();
const HINT_SEEN = [UI_NAMESPACE_NAMES.surfaces, makeUiKey('starred-normal-entry-hint'), 'ui'] as const;
const note = computed(() => starOf(props.row));
const busy = ref(false);

async function add(row: LoreRow): Promise<void> {
  const chatId = lore.activeChatId;
  if (!(await star(row)) || !isNormalEntry(row) || !uiState.hydrated || uiState.getValue(...HINT_SEEN)) return;
  // Once for the profile and never again. The star stays, and the entry changes
  // only when the user says so.
  void uiState.setValue(...HINT_SEEN, true);
  chatToast(chatId, {
    title: `"${row.key}" is a normal entry`,
    description: NORMAL_ENTRY_HINT,
    duration: 20_000,
    color: 'neutral',
    icon: icons.warning,
    actions: [
      {
        label: 'Switch to transient',
        color: 'neutral',
        variant: 'outline',
        onClick: () => void makeTransient(rowOf(row.ref) ?? row),
      },
    ],
  });
}

async function toggle(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  const { row, show } = props;
  const chatId = lore.activeChatId;
  try {
    const starred = note.value && lore.notes.find(({ id }) => id === note.value?.id);
    if (!starred) return await add(row);
    if (!(await lore.deleteNote(starred)) || !show) return;
    chatToast(chatId, {
      title: `"${row.key}" is no longer starred`,
      description: `It stays in ${row.own ? 'the lorebook of this chat' : row.source.name}.`,
      color: 'neutral',
      icon: icons.star,
      actions: [
        { label: 'Show it', color: 'neutral', variant: 'outline', onClick: show },
        { label: 'Undo', color: 'neutral', variant: 'outline', onClick: () => void star(row) },
      ],
    });
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UButton
    :data-entry-star="props.row.ref"
    :icon="icons.star"
    size="xs"
    square
    :color="note ? 'primary' : 'neutral'"
    :variant="note ? 'soft' : 'ghost'"
    class="touch-target touch-square"
    :aria-pressed="note !== undefined"
    :disabled="busy"
    :title="note ? 'Starred. Click to take the star away; the entry stays' : 'Star it: show it under Starred'"
    :aria-label="`Star of ${props.row.key}`"
    @click="toggle"
  />
</template>
