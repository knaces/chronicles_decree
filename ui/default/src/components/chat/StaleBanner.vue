<script setup lang="ts">
import { computed } from 'vue';
import { Button } from 'openvue';
import { ExclamationTriangleIcon, RefreshIcon } from '@/design';
import { useChatStore } from '@/stores';

const chat = useChatStore();

const visible = computed(
  () =>
    chat.outOfSync ||
    chat.resyncNeeded ||
    chat.resyncing ||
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
    class="stale-banner u-flex u-gap-2"
    role="status"
    aria-live="polite"
    aria-label="Chat sync status"
  >
    <ExclamationTriangleIcon width="16" height="16" aria-hidden="true" class="stale-banner__icon" />
    <div class="u-col u-gap-1 u-grow">
      <span>{{ message }}</span>
      <span v-if="errorText" class="u-muted stale-banner__detail">
        {{ errorText }}
        <template v-if="requestId"> (request {{ requestId }})</template>
      </span>
    </div>
    <Button
      size="small"
      severity="warn"
      outlined
      :loading="chat.resyncing"
      :disabled="chat.resyncing"
      label="Refresh"
      @click="refresh"
    >
      <template #icon>
        <RefreshIcon width="14" height="14" aria-hidden="true" />
      </template>
    </Button>
  </div>
</template>

<style scoped>
.stale-banner {
  align-items: center;
  padding: 0.4rem 0.75rem;
  border-bottom: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  background: var(--p-message-warn-background, rgba(234, 179, 8, 0.12));
  color: var(--p-text-color, inherit);
  font-size: 0.875rem;
}
.stale-banner__icon {
  flex: none;
  color: var(--p-message-warn-color, #a16207);
}
.stale-banner__detail {
  font-size: 0.8rem;
}
</style>
