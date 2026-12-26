<script setup lang="ts">
// One picture of the chat viewer: the zoomable image once it is there, else
// what became of it (waiting, failed, missing bytes with Retry).
import { ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import ZoomStage from './ZoomStage.vue';
import { useImageLoadState } from '@/composables/use-image-load-state';
import { icons } from '@/design/icons';
import { useChatStore } from '@/stores';
import type { ImageRow } from '@/stores';
import { imageAriaLabel, imageErrorLabel, statusLabel } from './media-helpers';

const props = defineProps<{ image: ImageRow; chatId: string; active: boolean }>();
const scale = defineModel<number>('scale', { default: 1 });

const chat = useChatStore();
const stage = ref<InstanceType<typeof ZoomStage> | null>(null);
defineExpose({
  zoomIn: () => stage.value?.zoomIn(),
  zoomOut: () => stage.value?.zoomOut(),
  reset: () => stage.value?.reset(),
});

const { src, loaded, failed, onLoad, onError, retry } = useImageLoadState({
  imageId: () => props.image.id,
  status: () => props.image.status,
  chatId: () => props.chatId,
  baseUrl: () => chat.imageUrl(props.image, props.chatId),
});
</script>

<template>
  <div class="flex h-full min-h-0 w-full items-center justify-center">
    <template v-if="props.image.status === 'ready'">
      <ZoomStage
        v-if="src && !failed"
        ref="stage"
        v-model:scale="scale"
        :reset-key="`${props.chatId}:${props.image.id}:${props.active}`"
        :data-lightbox-viewer="props.active ? '' : undefined"
      >
        <img
          :src="src"
          :alt="imageAriaLabel(props.image)"
          draggable="false"
          :data-lightbox-img="props.active ? '' : undefined"
          class="max-h-full max-w-full object-contain"
          :class="loaded ? '' : 'opacity-0'"
          @load="onLoad"
          @error="onError"
        />
        <USkeleton v-if="!loaded" class="absolute h-40 w-40" />
      </ZoomStage>
      <div v-else data-lightbox-missing class="flex flex-col items-center gap-2 p-4 text-center">
        <p class="text-sm text-muted">Image unavailable</p>
        <UButton
          data-lightbox-retry
          :icon="icons.refreshCw"
          label="Retry"
          size="sm"
          color="neutral"
          variant="outline"
          class="touch-target touch-square"
          @click="retry"
        />
      </div>
    </template>

    <div
      v-else-if="props.image.status === 'queued' || props.image.status === 'generating'"
      data-lightbox-status
      class="flex flex-col items-center gap-2 p-4"
      role="status"
    >
      <USkeleton class="h-24 w-40" />
      <span class="text-sm text-muted">{{ statusLabel(props.image.status) }}</span>
    </div>

    <div v-else-if="props.image.status === 'error'" data-lightbox-error class="p-4" role="alert">
      <UAlert color="error" variant="subtle" :title="imageErrorLabel(props.image)" />
    </div>

    <div
      v-else-if="props.image.status === 'cancelled'"
      data-lightbox-cancelled
      class="p-4 text-sm text-muted"
      role="status"
    >
      Image was cancelled.
    </div>

    <div v-else class="p-4 text-sm text-muted" role="status">
      {{ statusLabel(props.image.status) }}
    </div>
  </div>
</template>
