<script setup lang="ts">
// Settings of the open chat (/chat/:id/settings), in a dialog of their own over it.
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import UButton from '@nuxt/ui/components/Button.vue';
import UPage from '@nuxt/ui/components/Page.vue';
import UPageBody from '@nuxt/ui/components/PageBody.vue';
import UPageHeader from '@nuxt/ui/components/PageHeader.vue';
import { chatPath } from '@/app/chat-route';
import ChatSettingsDialog from '@/components/settings/ChatSettingsDialog.vue';
import { provideOverlayDialogFooter } from '@/composables/overlay-dialog-footer';
import { icons } from '@/design/icons';
import { usePopOut } from '@/surfaces/pop-out';
import { useRouter } from 'vue-router';

const route = useRoute();
const router = useRouter();
const chatId = computed(() => String(route.params.id ?? ''));
const context = computed(() => ({
  surfaceId: 'chat.settings',
  chatId: chatId.value,
  ...(typeof route.query.tab === 'string' && { tab: route.query.tab }),
}));
const { target: footerTarget } = provideOverlayDialogFooter();

const popOut = usePopOut();
async function toWindow(): Promise<void> {
  // Unsaved changes are asked about before the form moves.
  if (await router.push(chatPath(chatId.value))) return;
  popOut('chat.settings', context.value);
}
</script>

<template>
  <UPage data-view="chat-settings" class="min-h-0 min-w-0 flex-1">
    <UPageHeader title="Chat settings" :as="{ title: 'h1' }" class="shrink-0">
      <template #links>
        <UButton
          :icon="icons.popout"
          label="Own window"
          title="Open in its own window"
          color="neutral"
          variant="ghost"
          size="sm"
          class="touch-target"
          data-chat-settings-popout
          @click="toWindow"
        />
      </template>
    </UPageHeader>
    <UPageBody class="min-h-0 min-w-0 flex-1 overflow-y-auto p-3 sm:p-4">
      <ChatSettingsDialog :key="chatId" :context="context" />
    </UPageBody>
    <div ref="footerTarget" class="shrink-0" />
  </UPage>
</template>
