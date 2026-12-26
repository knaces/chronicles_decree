<script setup lang="ts">
// `chat.connection` panel body: which connection writes in this chat, and what
// it is. The connection itself is edited on the Connections page.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { chatSettingsPath } from '@/app/chat-route';
import { useOpenInApp } from '@/app/open-in-app';
import ConnectionPicker from '@/components/chat/ConnectionPicker.vue';
import { CONNECTIONS_LIST_PATH } from '@/components/chat/connection-helpers';
import { useChatCard } from '@/composables/chat-card';
import { icons } from '@/design/icons';
import { useChatStore, useConnectionsStore, useSettingsStore } from '@/stores';
import type { SurfaceContext } from '@/surfaces/types';

const props = defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const settings = useSettingsStore();
const connections = useConnectionsStore();
const openInApp = useOpenInApp();
const chatId = computed(() => props.context?.chatId ?? chat.activeChatId ?? '');
const { values } = useChatCard(() => chatId.value);

const connection = computed(() => settings.connectionById(chat.selectedConnectionId));
const facts = computed(() => {
  const now = connection.value;
  if (!now) return [];
  const own = values.value['context.settings.max_tokens'];
  const size = typeof own === 'number' ? own : now.context_size;
  return [
    { label: 'Model', value: now.model || 'None chosen' },
    {
      label: 'Context size',
      value: `${size.toLocaleString('en-US')} tokens${typeof own === 'number' ? ' (set for this chat)' : ''}`,
    },
    ...(now.model_context_window
      ? [{ label: 'The model takes', value: `${now.model_context_window.toLocaleString('en-US')} tokens` }]
      : []),
  ];
});

function edit(): void {
  if (connection.value) connections.select('connection', connection.value.id);
  void openInApp(CONNECTIONS_LIST_PATH);
}
</script>

<template>
  <section data-connection-panel aria-label="Connection" class="flex min-w-0 flex-col gap-4 p-3">
    <ConnectionPicker />
    <dl v-if="facts.length > 0" class="m-0 flex min-w-0 flex-col gap-2 text-sm">
      <div v-for="fact in facts" :key="fact.label" class="min-w-0">
        <dt class="text-meta text-muted">{{ fact.label }}</dt>
        <dd class="m-0 wrap-anywhere text-highlighted">{{ fact.value }}</dd>
      </div>
    </dl>
    <div class="flex min-w-0 flex-wrap gap-2">
      <UButton
        :icon="icons.pencil"
        label="Edit connection"
        size="sm"
        color="neutral"
        variant="outline"
        class="touch-target"
        data-connection-edit
        @click="edit"
      />
      <UButton
        v-if="chatId"
        label="Change the context size"
        size="sm"
        color="neutral"
        variant="ghost"
        class="touch-target"
        data-connection-context-size
        @click="openInApp(chatSettingsPath(chatId))"
      />
    </div>
  </section>
</template>
