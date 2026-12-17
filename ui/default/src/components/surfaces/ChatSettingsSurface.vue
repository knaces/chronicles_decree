<script setup lang="ts">
import { onMounted } from 'vue';
import { Message } from 'openvue';
import ChatSettingsEditor from '@/components/settings/ChatSettingsEditor.vue';
import type { SurfaceContext } from '@/surfaces';
import { useSurfaceChat } from './useSurfaceChat';

// Chat settings surface: flat host for the chat-scoped settings editor
// (General/Party/Images/History/Regex/Compression tabs, one draft + Save).
// The popout surface is a passive peer; the editor's popout-ability guard is
// disabled here because this surface is already the popped-out host.

const props = defineProps<{ context?: SurfaceContext }>();

const { resolvedChatId, activeMatches, ensureChat } = useSurfaceChat(props.context);

onMounted(() => {
  void ensureChat();
});
</script>

<template>
  <div class="chat-settings-surface u-col u-gap-2 u-grow u-scroll-y" style="padding: 0.55rem">
    <Message v-if="!resolvedChatId" severity="info" :closable="false">
      Open a chat to edit its settings.
    </Message>
    <Message v-else-if="!activeMatches" severity="info" :closable="false">
      This view is pinned to chat {{ resolvedChatId }}, which is not the active chat in this
      window. Open that chat to edit its settings.
    </Message>
    <ChatSettingsEditor
      v-else
      :chat-id="resolvedChatId"
      :can-popout="false"
    />
  </div>
</template>
