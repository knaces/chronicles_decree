<script setup lang="ts">
// Stale/out-of-sync chat banner: visible on out-of-sync/resync-needed,
// resyncing, or stale/offline chat health; states the current sync condition,
// shows the error detail + request id when a failed resync set one, and
// offers Refresh through the chat store. Inline error surface before toasts.
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { icons } from '@/design/icons';
import { useChatStore } from '@/stores';

const chat = useChatStore();

const visible = computed(
  () =>
    Boolean(chat.outOfSync) ||
    Boolean(chat.resyncNeeded) ||
    Boolean(chat.resyncing) ||
    chat.chatHealth === 'stale' ||
    chat.chatHealth === 'offline',
);

const message = computed(() => {
  if (chat.resyncing) return 'Refreshing this chat from the server...';
  if (chat.chatHealth === 'offline') return 'Connection lost. This chat may be out of date.';
  if (chat.resyncNeeded || chat.outOfSync) return 'This chat may be out of sync with the server.';
  return 'This chat may be out of sync.';
});

const errorText = computed(() => {
  if (!chat.outOfSync && !chat.resyncNeeded) return '';
  return chat.error?.message ?? '';
});

const requestId = computed(() => {
  if (!chat.outOfSync && !chat.resyncNeeded) return null;
  return chat.error?.requestId ?? null;
});

function refresh(): void {
  void chat.resyncChat();
}
</script>

<template>
  <div
    v-if="visible"
    data-stale-banner
    role="status"
    aria-live="polite"
    aria-label="Chat sync status"
    class="chat-gutter shrink-0 py-1"
  >
    <UAlert color="warning" variant="subtle" :icon="icons.warning" class="chat-column">
      <template #title>{{ message }}</template>
      <template v-if="errorText" #description>
        <span class="text-meta text-muted">
          {{ errorText }}
          <template v-if="requestId"> (Request ID: {{ requestId }})</template>
        </span>
      </template>
      <template #actions>
        <UButton
          :icon="icons.refreshCw"
          label="Refresh"
          size="xs"
          color="neutral"
          variant="outline"
          :loading="Boolean(chat.resyncing)"
          :disabled="Boolean(chat.resyncing)"
          data-stale-refresh
          @click="refresh"
        />
      </template>
    </UAlert>
  </div>
</template>
