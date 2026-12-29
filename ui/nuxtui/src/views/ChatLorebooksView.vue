<script setup lang="ts">
// The lorebooks of the open chat (/chat/:id/lorebooks), in a dialog of their own
// over it; `source` and `entry` in the address are what it starts with.
import { computed, ref } from 'vue';
import { useRoute } from 'vue-router';
import ChatLorebooks from '@/components/panels/ChatLorebooks.vue';
import type { SurfaceContext } from '@/surfaces/types';
import ChatOwnPage from './ChatOwnPage.vue';

const route = useRoute();
const context = computed<SurfaceContext>(() => {
  const extra = Object.fromEntries(
    Object.entries({ source: route.query.source, entry: route.query.entry }).filter(([, value]) => typeof value === 'string'),
  ) as Record<string, string>;
  return { surfaceId: 'chat.lorebooks', chatId: String(route.params.id ?? ''), extra };
});
/** What is open now goes along to a window of its own. */
const place = ref<Record<string, string>>({});
</script>

<template>
  <ChatOwnPage
    data-view="chat-lorebooks"
    title="Lorebooks of this chat"
    description="What you change here counts for this chat only."
    :context="{ ...context, extra: place }"
  >
    <ChatLorebooks :key="context.chatId" :context="context" @place="place = $event" />
  </ChatOwnPage>
</template>
