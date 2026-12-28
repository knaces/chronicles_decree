<script setup lang="ts">
// Single aspect-preserving image tile shared by the chat.media panel and the
// timeline media card. Ready images optionally open the lightbox; missing
// bytes show a placeholder with a cache-busting retry; queued/generating show
// a skeleton; error/cancelled render their status text. Bytes stay on the
// server through chat.imageUrl.
import { computed, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import { useImageLoadState } from '@/composables/use-image-load-state';
import { icons } from '@/design/icons';
import { useChatStore, useJobsStore } from '@/stores';
import type { ImageRow } from '@/stores';
import {
  aspectRatio,
  pictureRatio,
  imageAriaLabel,
  imageErrorLabel,
  isImageActive,
  pictureProgress,
  statusLabel,
} from './media-helpers';

const props = withDefaults(
  defineProps<{
    image: ImageRow;
    chatId?: string | null;
    openable?: boolean;
    /** Optional preview height cap (timeline cards keep fixed preview height). */
    maxHeight?: string;
    /** CSS lengths the picture is fitted into: the tile is exactly as large as it. */
    box?: { width: string; height: string };
  }>(),
  { chatId: null, openable: false, maxHeight: '', box: undefined },
);

const emit = defineEmits<{ open: [image: ImageRow] }>();

const chat = useChatStore();
const jobs = useJobsStore();

const resolvedChatId = computed<string | null>(() => props.chatId ?? chat.activeChatId ?? null);
const baseUrl = computed<string | null>(() => chat.imageUrl(props.image, resolvedChatId.value));
const { src, loaded, failed, onLoad, onError, retry: retryLoad } = useImageLoadState({
  imageId: () => props.image.id,
  status: () => props.image.status,
  chatId: () => resolvedChatId.value,
  baseUrl: () => baseUrl.value,
});

const active = computed(() => isImageActive(props.image));
const job = computed(() =>
  active.value ? jobs.jobs.find((one) => one.image_id === props.image.id && one.state === 'running') : undefined,
);
const progress = computed(() => pictureProgress(job.value));
const cancelling = ref(false);
const cancelError = ref('');
async function cancel(): Promise<void> {
  if (!job.value) return;
  cancelling.value = true;
  const result = await jobs.cancelJob(job.value);
  cancelling.value = false;
  cancelError.value = result.ok ? '' : (result.reason ?? result.error?.message ?? 'Cancel failed');
}
const ariaLabel = computed(() => imageAriaLabel(props.image));
const errorLabel = computed(() => imageErrorLabel(props.image));
const frameStyle = computed<Record<string, string>>(() => ({
  aspectRatio: aspectRatio(props.image),
  ...(props.box ? { width: `min(${props.box.width}, calc(${props.box.height} * ${pictureRatio(props.image)}))` } : {}),
  ...(props.maxHeight ? { maxHeight: props.maxHeight } : {}),
}));

function open(): void {
  if (!props.openable || failed.value || !src.value || props.image.status !== 'ready') return;
  emit('open', props.image);
}
</script>

<template>
  <div
    class="@container relative w-full overflow-hidden rounded-md"
    :class="props.box && loaded ? '' : 'border border-default bg-muted'"
    :style="frameStyle"
    :data-image-tile="image.id"
    :data-image-status="image.status"
  >
    <template v-if="image.status === 'ready'">
      <button
        v-if="openable && !failed && src"
        type="button"
        class="absolute inset-0 flex h-full w-full cursor-zoom-in items-center justify-center p-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
        :aria-label="`Open in lightbox: ${ariaLabel}`"
        @click="open"
      >
        <img
          :src="src"
          :alt="ariaLabel"
          loading="lazy"
          draggable="false"
          class="block h-full w-full object-contain"
          :class="loaded ? '' : 'opacity-0'"
          @load="onLoad"
          @error="onError"
        />
        <USkeleton v-if="!loaded" class="absolute inset-0" />
      </button>
      <div v-else-if="!failed && src" class="absolute inset-0 flex items-center justify-center">
        <img
          :src="src"
          :alt="ariaLabel"
          loading="lazy"
          draggable="false"
          class="block h-full w-full object-contain"
          :class="loaded ? '' : 'opacity-0'"
          @load="onLoad"
          @error="onError"
        />
        <USkeleton v-if="!loaded" class="absolute inset-0" />
      </div>
      <div
        v-else
        class="absolute inset-0 flex flex-col items-center justify-center gap-1 p-2 text-center"
        data-image-missing
      >
        <span class="text-meta text-muted">Image unavailable</span>
        <UButton
          :icon="icons.refreshCw"
          label="Retry"
          size="xs"
          color="neutral"
          variant="ghost"
          data-image-retry
          @click="retryLoad"
         class="touch-target touch-square"/>
      </div>
    </template>

    <div
      v-else-if="active"
      class="absolute inset-0 flex flex-col items-center justify-center gap-2 p-2"
      role="status"
      data-image-active
    >
      <USkeleton class="h-12 w-24" />
      <span class="text-meta text-muted">{{ statusLabel(image.status) }}</span>
      <span v-if="progress" data-image-progress class="text-meta text-muted tabular-nums">{{ progress }}</span>
      <UButton
        v-if="job"
        data-image-cancel
        label="Cancel"
        size="xs"
        color="neutral"
        variant="outline"
        :loading="cancelling"
        class="touch-target"
        @click.stop="cancel"
      />
      <span v-if="cancelError" class="text-meta text-error" role="alert">{{ cancelError }}</span>
    </div>

    <div
      v-else-if="image.status === 'error'"
      class="absolute inset-0 flex items-center justify-center p-2"
      role="alert"
      :title="errorLabel"
      data-image-error
    >
      <UAlert color="error" variant="subtle" :title="errorLabel" class="@max-[9rem]:hidden" />
      <UIcon :name="icons.warning" class="size-5 shrink-0 text-error @min-[9rem]:hidden" aria-hidden="true" />
    </div>

    <div
      v-else-if="image.status === 'cancelled'"
      class="absolute inset-0 flex items-center justify-center p-2 text-center"
      role="status"
      data-image-cancelled
    >
      <span class="text-meta text-muted">Image was cancelled.</span>
    </div>

    <div
      v-else
      class="absolute inset-0 flex items-center justify-center p-2 text-center"
      role="status"
    >
      <span class="text-meta text-muted">{{ statusLabel(image.status) }}</span>
    </div>
    <slot />
  </div>
</template>
