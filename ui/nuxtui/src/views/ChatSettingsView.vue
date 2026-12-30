<script setup lang="ts">
// Settings of the open chat (/chat/:id/settings), in a dialog of their own over it.
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import UPageBody from '@nuxt/ui/components/PageBody.vue';
import ChatSettingsDialog from '@/components/settings/ChatSettingsDialog.vue';
import { provideOverlayDialogFooter } from '@/composables/overlay-dialog-footer';
import { useWantedField } from '@/composables/wanted-field';
import ChatOwnPage from './ChatOwnPage.vue';

const route = useRoute();
useWantedField();
const context = computed(() => ({
  surfaceId: 'chat.settings',
  chatId: String(route.params.id ?? ''),
  ...(typeof route.query.tab === 'string' && { tab: route.query.tab }),
}));
const { target: footerTarget } = provideOverlayDialogFooter();
</script>

<template>
  <ChatOwnPage data-view="chat-settings" title="Chat settings" :context="context">
    <UPageBody class="min-h-0 min-w-0 flex-1 overflow-y-auto p-3 sm:p-4">
      <ChatSettingsDialog :key="context.chatId" :context="context" />
    </UPageBody>
    <div ref="footerTarget" class="shrink-0" />
  </ChatOwnPage>
</template>
