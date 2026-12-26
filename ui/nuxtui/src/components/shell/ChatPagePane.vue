<script setup lang="ts">
// The app's pages (the chat's settings, library, connections, activity,
// settings) in one large dialog over the open chat, which keeps its place, its
// panels and its text. It closes by its own button or Escape; the router asks
// about unsaved changes.
import { useRouter } from 'vue-router';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { CHAT_PAGES_TITLE } from '@/app/menus';
import { useChatPanelDrawer } from '@/components/chat/chat-panel-drawer';
import ChatPageNav from './ChatPageNav.vue';

const props = defineProps<{ chatId: string; chatPath: string }>();

const router = useRouter();
const { isNarrow } = useChatPanelDrawer();

function onOpen(open: boolean): void {
  if (!open) void router.push(props.chatPath).catch(() => undefined);
}
</script>

<template>
  <DialogContainer open page :title="CHAT_PAGES_TITLE" @update:open="onOpen">
    <template v-if="!isNarrow" #actions><ChatPageNav :chat-id="chatId" /></template>
    <template #body>
      <ChatPageNav v-if="isNarrow" :chat-id="chatId" class="border-b border-default p-1" />
      <div data-chat-page-pane class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <slot />
      </div>
    </template>
  </DialogContainer>
</template>
