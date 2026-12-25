<script setup lang="ts">
// The one token counter for text fields. It counts with the connection chats use
// unless the caller names another, and says which one. With no usable connection
// the number is an estimate, and the tooltip says why.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useDebounceFn } from '@vueuse/core';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import { CHAT_CONNECTION_ROLE, useSettingsStore, useTokenCountsStore } from '@/stores';
import type { TokenCountResult } from '@/stores';

const props = defineProps<{
  text: string;
  /** Omit for the profile's default writing connection. */
  connectionId?: string | null;
  /** Number only, for tight rows that show the connection elsewhere. */
  compact?: boolean;
}>();

const settings = useSettingsStore();
const counts = useTokenCountsStore();

const connection = computed(() => {
  const id =
    props.connectionId === undefined
      ? settings.chatConnectionFor(CHAT_CONNECTION_ROLE)
      : props.connectionId;
  const found = settings.connectionById(id);
  return found && (found.type ?? 'chat') === 'chat' ? found : null;
});

const result = ref<TokenCountResult | null>(null);
const failed = ref(false);
let sequence = 0;

const run = useDebounceFn(async (seq: number) => {
  if (seq !== sequence) return;
  try {
    const next = await counts.count(props.text, connection.value?.id ?? null);
    if (seq !== sequence) return;
    result.value = next;
    failed.value = false;
  } catch {
    if (seq !== sequence) return;
    result.value = null;
    failed.value = true;
  }
}, 300);

const empty = computed(() => props.text.trim().length === 0);

watch(
  // A changed model or tokenizer under the same connection counts again.
  [
    () => props.text,
    () => connection.value?.id,
    () => connection.value?.model,
    () => connection.value?.tokenizer,
  ],
  () => {
    sequence += 1;
    if (empty.value) {
      result.value = null;
      failed.value = false;
      return;
    }
    void run(sequence);
  },
  { immediate: true },
);

onMounted(() => {
  void settings.init();
});
onBeforeUnmount(() => {
  sequence += 1;
});

const state = computed(() => {
  if (failed.value) return 'error';
  return result.value ? 'count' : 'pending';
});
/** Without a connection, or counting characters, the number is a guess. */
const estimate = computed(() => !connection.value || result.value?.encoding === 'rune');

const display = computed(() => {
  if (failed.value) return props.compact ? '-' : 'Token count unavailable';
  const value = result.value ? String(result.value.count) : '...';
  if (props.compact) return `~${value}`;
  const amount = `${estimate.value ? '~' : ''}${value} tokens`;
  if (connection.value) return `${amount} - ${connection.value.name}`;
  return amount;
});

const tooltip = computed(() => {
  if (failed.value) return 'Token count unavailable';
  if (!result.value) return 'Counting tokens...';
  if (!connection.value) return 'An estimate: tokens are counted exactly once a default chat connection is set.';
  return estimate.value
    ? `Estimated by characters for ${connection.value.name}.`
    : `Counted with the tokenizer of ${connection.value.name}.`;
});
</script>

<template>
  <UTooltip v-if="!empty" :text="tooltip">
    <span
      class="text-meta max-w-full break-words tabular-nums text-muted"
      :class="compact ? 'whitespace-nowrap' : 'block'"
      role="status"
      aria-label="Token count"
      data-token-count
      :data-token-state="state"
    >
      {{ display }}
    </span>
  </UTooltip>
</template>
