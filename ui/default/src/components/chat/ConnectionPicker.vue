<script setup lang="ts">
import { computed } from 'vue';
import { RouterLink } from 'vue-router';
import { Select, useToast } from 'openvue';
import { useChatStore, useSettingsStore } from '@/stores';
import { chatConnections } from '@/components/collections/collection-helpers';
import {
  connectionDeepLink,
  quickSwitchOptions,
  resolveChatConnection,
} from '@/components/settings/connection-helpers';

// Shared chat connection quick switch (composer + context strip): shows
// name/model/context, inherits the profile Normal chat role default
// (`chat.connection_id`), locks while a text job is active, treats a change as
// the live chat override (new cache identity, no silent substitute), and links
// to the full connection editor/roles on missing or invalid configuration.

const props = withDefaults(defineProps<{ compact?: boolean }>(), { compact: false });

const chat = useChatStore();
const settings = useSettingsStore();
const toast = useToast();

const chatConnectionList = computed(() => chatConnections(settings.connections));
const profileDefaultConnection = computed(() => {
  const id = settings.defaultConnectionForRole('chat.connection_id');
  return id ? settings.connectionById(id) ?? null : null;
});
const resolution = computed(() =>
  resolveChatConnection({
    overrideId: chat.connectionOverrideId,
    profileDefaultId: chat.normalChatDefaultConnectionId,
    connections: settings.connections,
    settingsLoaded: settings.loaded,
    textJobActive: (chat.textJobs ?? []).some(
      (job) => job.state === 'queued' || job.state === 'running',
    ),
  }),
);
const options = computed(() =>
  quickSwitchOptions(chatConnectionList.value, profileDefaultConnection.value),
);
const modelValue = computed(() => chat.connectionOverrideId ?? '');
const effectiveLink = computed(() => connectionDeepLink(resolution.value.effectiveId));
const rolesLink = '/settings/roles';

async function onSelect(value: string | null | undefined): Promise<void> {
  if (resolution.value.locked) return;
  const next = (value ?? '').trim();
  if (next === modelValue.value) return;
  const ok = await chat.setConnection(next.length > 0 ? next : null);
  if (!ok) {
    toast.add({
      severity: 'error',
      summary: 'Could not change connection',
      detail: chat.error?.message ?? 'Unknown error',
      life: 4000,
    });
  }
}

function onWarningKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
}
</script>

<template>
  <div class="connection-picker u-col u-gap-1" :class="{ 'connection-picker--compact': compact }">
    <div class="u-flex u-gap-1" style="align-items: center; min-width: 0">
      <Select
        :model-value="modelValue"
        :options="options"
        option-label="label"
        option-value="value"
        placeholder="Connection"
        size="small"
        :disabled="resolution.locked"
        :aria-label="compact ? 'Chat connection quick switch' : 'Chat connection'"
        v-tooltip.top="resolution.lockReason ?? 'Chat connection quick switch (saved as chat override)'"
        style="min-width: 9rem"
        @update:model-value="onSelect"
      />
      <RouterLink
        :to="resolution.effectiveId ? effectiveLink : rolesLink"
        class="connection-picker__link u-muted"
        :aria-label="resolution.effectiveId ? 'Open connection editor' : 'Open Connection roles'"
        v-tooltip.top="resolution.effectiveId ? 'Open connection editor' : 'Open Connection roles'"
      >
        {{ resolution.effectiveId ? 'Edit' : 'Roles' }}
      </RouterLink>
    </div>
    <div
      v-if="resolution.locked"
      class="u-muted connection-picker__lock"
      role="status"
    >
      {{ resolution.lockReason }}
    </div>
    <div
      v-if="resolution.warning"
      class="connection-picker__warning"
      role="alert"
      @keydown="onWarningKeydown"
    >
      <span>{{ resolution.warning }}</span>
      <RouterLink
        v-if="resolution.validity === 'missing'"
        :to="rolesLink"
        class="connection-picker__link"
      >
        Configure Normal chat role
      </RouterLink>
      <RouterLink
        v-else
        :to="effectiveLink"
        class="connection-picker__link"
      >
        Open connection editor
      </RouterLink>
    </div>
  </div>
</template>

<style scoped>
.connection-picker {
  min-width: 0;
}
.connection-picker--compact {
  max-width: 24rem;
}
.connection-picker__link {
  font-size: 0.76rem;
  white-space: nowrap;
}
.connection-picker__lock {
  font-size: 0.72rem;
}
.connection-picker__warning {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  align-items: center;
  padding: 0.25rem 0.4rem;
  border-radius: 6px;
  border: 1px solid var(--p-message-warn-border-color, rgba(180, 130, 20, 0.45));
  background: var(--p-message-warn-background, rgba(180, 130, 20, 0.12));
  font-size: 0.76rem;
}
</style>
