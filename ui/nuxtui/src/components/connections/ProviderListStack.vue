<script setup lang="ts">
// The three provider list panes (Connections, APIs, Secrets). `columns` lays
// them side by side for the wide overview; otherwise they stack in a
// scroll-safe column, each keeping a minimum height so its rows never collapse
// on short viewports. Selection/create events bubble to ConnectionsTab (which
// owns the shared leave guard).
import ConnectionsPane from './ConnectionsPane.vue';
import SecretsPane from './SecretsPane.vue';
import ApisPane from './ApisPane.vue';
import type { ConnectionEntityKind } from '@/stores';

const props = withDefaults(defineProps<{ fullWidth?: boolean; columns?: boolean }>(), {
  fullWidth: false,
  columns: false,
});
const emit = defineEmits<{
  select: [kind: ConnectionEntityKind, id: string];
  create: [kind: ConnectionEntityKind];
}>();

function onSecretSelect(id: string): void {
  emit('select', 'secret', id);
}
function onSecretCreate(): void {
  emit('create', 'secret');
}
function onApiSelect(id: string): void {
  emit('select', 'api', id);
}
function onApiCreate(): void {
  emit('create', 'api');
}
function onConnectionSelect(id: string): void {
  emit('select', 'connection', id);
}
function onConnectionCreate(): void {
  emit('create', 'connection');
}
</script>

<template>
  <div
    data-connections-list-stack
    :data-connections-list-columns="props.columns ? 'true' : 'false'"
    class="flex min-h-0 min-w-0 flex-1"
    :class="props.columns ? 'flex-row divide-x divide-default' : 'flex-col divide-y divide-default overflow-y-auto'"
  >
    <div class="flex min-w-0 flex-1 flex-col" :class="props.columns ? 'min-h-0' : 'min-h-72 max-md:min-h-112'">
      <ConnectionsPane
        :full-width="props.fullWidth"
        @select="onConnectionSelect"
        @create="onConnectionCreate"
      />
    </div>
    <div class="flex min-w-0 flex-1 flex-col" :class="props.columns ? 'min-h-0' : 'min-h-56 max-md:min-h-80'">
      <ApisPane :full-width="props.fullWidth" @select="onApiSelect" @create="onApiCreate" />
    </div>
    <div class="flex min-w-0 flex-1 flex-col" :class="props.columns ? 'min-h-0' : 'min-h-56 max-md:min-h-80'">
      <SecretsPane
        :full-width="props.fullWidth"
        @select="onSecretSelect"
        @create="onSecretCreate"
      />
    </div>
  </div>
</template>
