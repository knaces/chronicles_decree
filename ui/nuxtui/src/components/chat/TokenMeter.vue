<script setup lang="ts">
// Count-only composer token meter: debounced through the chat store, cached per
// (connection, text), stale-guarded by the store sequence. Failure shows "-";
// there is no fabricated context-budget denominator.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import { useChatStore } from '@/stores';

const props = withDefaults(
  defineProps<{
    text: string;
    connectionId?: string | null;
  }>(),
  { connectionId: null },
);

const chat = useChatStore();

type MeterState =
  | { kind: 'hidden' }
  | { kind: 'pending' }
  | { kind: 'count'; value: number }
  | { kind: 'error' };

const state = ref<MeterState>({ kind: 'hidden' });
const cache = new Map<string, number>();
let pendingKey: string | null = null;

function keyFor(text: string, connectionId: string | null): string {
  return `${connectionId ?? ''}\u0000${text}`;
}

function update(): void {
  const text = props.text;
  const connectionId = props.connectionId ?? null;
  if (text.trim().length === 0) {
    const hadPending = pendingKey !== null;
    pendingKey = null;
    state.value = { kind: 'hidden' };
    if (
      hadPending ||
      chat.tokenCounting ||
      typeof chat.tokenCount === 'number' ||
      chat.tokenError
    ) {
      chat.clearTokenMeter();
    }
    return;
  }
  const key = keyFor(text, connectionId);
  const cached = cache.get(key);
  if (cached !== undefined) {
    pendingKey = null;
    state.value = { kind: 'count', value: cached };
    return;
  }
  pendingKey = key;
  state.value = { kind: 'pending' };
  // The store debounces and stale-guards the count; the watcher below records it.
  chat.countTokens(text, connectionId);
}

watch(
  () => [props.text, props.connectionId] as const,
  () => {
    update();
  },
  { immediate: true },
);

watch(
  () => [chat.tokenCounting, chat.tokenCount, chat.tokenError] as const,
  () => {
    if (chat.tokenCounting) return;
    const key = pendingKey;
    if (!key) return;
    if (chat.tokenError) {
      state.value = { kind: 'error' };
      pendingKey = null;
      return;
    }
    if (typeof chat.tokenCount === 'number') {
      cache.set(key, chat.tokenCount);
      state.value = { kind: 'count', value: chat.tokenCount };
      pendingKey = null;
      return;
    }
    // The store was reset (chat switch/clear) while waiting; restart the count
    // for the current draft so the meter never hangs in pending.
    state.value = { kind: 'pending' };
    chat.countTokens(props.text, props.connectionId ?? null);
  },
);

watch(
  () => chat.activeChatId,
  () => {
    pendingKey = null;
    state.value = { kind: 'hidden' };
    update();
  },
);

const display = computed(() => {
  switch (state.value.kind) {
    case 'pending':
      return '~...';
    case 'count':
      return `~${state.value.value}`;
    case 'error':
      return '-';
    default:
      return '';
  }
});

const tooltip = computed(() => {
  if (state.value.kind === 'error') return 'Token count unavailable';
  if (state.value.kind === 'pending') return 'Counting tokens...';
  if (state.value.kind === 'count') {
    return 'Estimated token count for the current draft (no context budget total is shown).';
  }
  return '';
});

onBeforeUnmount(() => {
  pendingKey = null;
  chat.clearTokenMeter();
});
</script>

<template>
  <UTooltip v-if="state.kind !== 'hidden'" :text="tooltip">
    <span
      class="text-meta whitespace-nowrap tabular-nums text-muted"
      role="status"
      aria-label="Token count"
      data-token-meter
      :data-token-state="state.kind"
    >
      {{ display }}
    </span>
  </UTooltip>
</template>
