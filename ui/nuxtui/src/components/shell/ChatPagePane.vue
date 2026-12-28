<script setup lang="ts">
// One large dialog over the open chat, which keeps its place, its panels and
// its text: either the app's pages (library, connections, settings, server)
// or, under the chat's name and by itself, the chat's own settings. It closes by
// its own button or Escape; the router asks about unsaved changes.
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { CHAT_SETTINGS_ROUTE } from '@/app/chat-route';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { CHAT_PAGES_TITLE } from '@/app/menus';
import { useChatPanelDrawer } from '@/components/chat/chat-panel-drawer';
import { useChatsStore } from '@/stores';
import ChatPageNav from './ChatPageNav.vue';
import OtherWorkButton from './OtherWorkButton.vue';

const props = defineProps<{ chatId: string; chatPath: string }>();

const router = useRouter();
const chats = useChatsStore();
const { isNarrow } = useChatPanelDrawer();
const ownSettings = computed(() => router.currentRoute.value.name === CHAT_SETTINGS_ROUTE);
const title = computed(() =>
  ownSettings.value ? chats.get(props.chatId)?.name || 'This chat' : CHAT_PAGES_TITLE,
);

function onOpen(open: boolean): void {
  if (!open) void router.push(props.chatPath).catch(() => undefined);
}
</script>

<template>
  <DialogContainer open page :title="title" @update:open="onOpen">
    <template v-if="!ownSettings" #actions>
      <OtherWorkButton :chat-id="props.chatId" />
      <ChatPageNav v-if="!isNarrow" />
    </template>
    <template #body>
      <ChatPageNav v-if="!ownSettings && isNarrow" class="border-b border-default p-1" />
      <div data-chat-page-pane class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <slot />
      </div>
    </template>
  </DialogContainer>
</template>
