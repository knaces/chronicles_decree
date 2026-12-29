<script setup lang="ts">
// The frame of a page that belongs to the open chat, in a dialog over it: a
// title and the way to a window of its own.
import { useRouter } from 'vue-router';
import UButton from '@nuxt/ui/components/Button.vue';
import UPage from '@nuxt/ui/components/Page.vue';
import UPageHeader from '@nuxt/ui/components/PageHeader.vue';
import { chatPath } from '@/app/chat-route';
import { icons } from '@/design/icons';
import { usePopOut } from '@/surfaces/pop-out';
import type { SurfaceContext } from '@/surfaces/types';

const props = defineProps<{ title: string; description?: string; context: SurfaceContext }>();

const router = useRouter();
const popOut = usePopOut();
async function toWindow(): Promise<void> {
  const { context } = props;
  // Unsaved changes are asked about before the form moves.
  if (await router.push(chatPath(context.chatId ?? ''))) return;
  popOut(context.surfaceId, context);
}
</script>

<template>
  <UPage class="min-h-0 min-w-0 flex-1">
    <UPageHeader :title="title" :description="description" :as="{ title: 'h1' }" class="shrink-0" :ui="{ description: 'mt-0.5 text-sm' }">
      <template #links>
        <UButton
          :icon="icons.popout"
          label="Own window"
          title="Open in its own window"
          color="neutral"
          variant="ghost"
          size="sm"
          class="touch-target"
          :data-chat-page-popout="context.surfaceId"
          @click="toWindow"
        />
      </template>
    </UPageHeader>
    <slot />
  </UPage>
</template>
