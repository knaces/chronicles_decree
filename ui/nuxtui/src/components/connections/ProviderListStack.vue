<script setup lang="ts">
// Left stack of the Connections tab: three compact internal-scroll list
// panes (Secrets, APIs, Connections) inside a scroll-safe flex column. Each
// pane keeps a minimum height so its rows region never collapses on short
// viewports; the stack itself scrolls when the column exceeds the corridor.
// Selection/create events bubble to ConnectionsTab (which owns the shared
// leave guard).
import ConnectionsPane from './ConnectionsPane.vue';
import SecretsPane from './SecretsPane.vue';
import ApisPane from './ApisPane.vue';
import type { ConnectionEntityKind } from '@/stores';

const props = withDefaults(defineProps<{ fullWidth?: boolean }>(), { fullWidth: false });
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
    class="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto"
  >
    <div class="flex min-h-56 flex-1 flex-col">
      <SecretsPane
        :full-width="props.fullWidth"
        @select="onSecretSelect"
        @create="onSecretCreate"
      />
    </div>
    <div class="flex min-h-56 flex-1 flex-col border-t border-default">
      <ApisPane :full-width="props.fullWidth" @select="onApiSelect" @create="onApiCreate" />
    </div>
    <div class="flex min-h-72 flex-1 flex-col border-t border-default">
      <ConnectionsPane
        :full-width="props.fullWidth"
        @select="onConnectionSelect"
        @create="onConnectionCreate"
      />
    </div>
  </div>
</template>
