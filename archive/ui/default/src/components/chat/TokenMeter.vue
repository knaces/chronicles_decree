<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useChatStore } from '@/stores';

// Count-only token meter: debounced through the chat store, cached per
// (connection, text), stale-guarded by the store's sequence number. Failure
// shows "-"; there is no fabricated budget denominator.

const props = defineProps<{
  text: string;
  connectionId: string | null;
}>();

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
  const connectionId = props.connectionId;
  if (text.trim().length === 0) {
    pendingKey = null;
    state.value = { kind: 'hidden' };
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
    }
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
  if (state.value.kind === 'count') return 'Estimated token count for the current draft';
  return '';
});
</script>

<template>
  <span
    v-if="state.kind !== 'hidden'"
    class="token-meter u-muted"
    role="status"
    aria-label="Token count"
    :title="tooltip"
    v-tooltip.top="tooltip"
  >
    {{ display }}
  </span>
</template>

<style scoped>
.token-meter {
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  padding: 0 0.25rem;
}
</style>
