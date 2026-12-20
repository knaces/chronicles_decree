<script setup lang="ts">
// MediaLightbox.vue: fullscreen image viewer bound to
// the media store (root host) or the pinned popout context. Zoom/pan, variant
// arrows within the variant group, missing/404 retry, status placeholders, and
// Inspect opener. Close comes from the DialogContainer header/overlay dismissal
// (wired through update:open). Global +/-/0/ArrowLeft/ArrowRight/Escape keys
// apply only while this lightbox is the topmost visible dialog and no editable
// field or inspector is in front; prevented keys stop here so the vendor
// overlay does not double-handle Escape.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import WindowDockButton from '@/components/container/WindowDockButton.vue';
import { isEditableTarget, isTopmostDialog, shortcutBlocked } from '@/app/hotkeys';
import { useImageLoadState } from '@/composables/use-image-load-state';
import { useMediaDialogFrame } from '@/composables/use-media-dialog-frame';
import { icons } from '@/design/icons';
import { useChatStore, useMediaStore } from '@/stores';
import type { SurfaceContext } from '@/surfaces/types';
import {
  clampPan,
  clampZoom,
  imageAriaLabel,
  imageErrorLabel,
  nextZoom,
  statusLabel,
  variantGroup,
  wrapIndex,
} from './media-helpers';

const props = defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const media = useMediaStore();

const rootRef = ref<HTMLElement | null>(null);
const resolvedChatId = computed<string>(() => props.context?.chatId ?? chat.activeChatId ?? '');
const storeMatchesChat = computed(() => {
  const target = media.lightbox;
  return target !== null && target.chatId === resolvedChatId.value;
});
const storeManaged = computed(() => storeMatchesChat.value);
const storeImageId = computed(() => (storeMatchesChat.value ? media.lightbox?.imageId ?? '' : ''));
const contextImageId = computed(() => props.context?.extra?.image ?? '');
const localId = ref(contextImageId.value);

const { open, chromeDock, closeSurface: requestClose, onOpenChange } = useMediaDialogFrame({
  storeManaged,
  closeStoreDialog: () => media.closeLightbox(),
});

watch(contextImageId, (id) => {
  if (id) localId.value = id;
});
watch(storeImageId, (id) => {
  if (id) localId.value = id;
});

const currentId = computed(
  () => storeImageId.value || localId.value || contextImageId.value || media.lightbox?.imageId || '',
);

const images = computed(() => chat.images ?? []);
const image = computed(() => {
  const id = currentId.value;
  if (!id) return null;
  return images.value.find((entry) => entry.id === id) ?? null;
});
const group = computed(() => variantGroup(images.value, currentId.value));

const zoom = ref(1);
const panX = ref(0);
const panY = ref(0);
const dragging = ref(false);

let activePointer: number | null = null;
let lastX = 0;
let lastY = 0;

const {
  src: imgSrc,
  loaded,
  failed: loadFailed,
  onLoad,
  onError,
  retry: retryLoad,
} = useImageLoadState({
  imageId: () => currentId.value,
  status: () => image.value?.status ?? '',
  chatId: () => resolvedChatId.value,
  baseUrl: () => (image.value ? chat.imageUrl(image.value, resolvedChatId.value) : null),
});

const canPan = computed(() => zoom.value > 1);
const zoomPercent = computed(() => `${Math.round(zoom.value * 100)}%`);
const imgStyle = computed(() => ({
  transform: `translate(${panX.value}px, ${panY.value}px) scale(${zoom.value})`,
}));

function resetTransform(): void {
  zoom.value = 1;
  panX.value = 0;
  panY.value = 0;
}

watch([currentId, resolvedChatId], () => {
  resetTransform();
  dragging.value = false;
  activePointer = null;
});

function stepImage(delta: -1 | 1): void {
  const current = group.value;
  if (current.count <= 1) return;
  const nextIndex = wrapIndex(current.index + delta, current.count);
  const next = current.images[nextIndex];
  if (!next) return;
  localId.value = next.id;
  if (storeManaged.value && resolvedChatId.value) {
    media.openLightbox(resolvedChatId.value, next.id);
  }
}

function openInspector(): void {
  if (!image.value || !resolvedChatId.value) return;
  media.openInspector(resolvedChatId.value, currentId.value);
}

function applyZoom(next: number): void {
  const clamped = clampZoom(next);
  zoom.value = clamped;
  if (clamped <= 1) {
    panX.value = 0;
    panY.value = 0;
    return;
  }
  const pan = clampPan(panX.value, panY.value, clamped);
  panX.value = pan.x;
  panY.value = pan.y;
}

function zoomBy(delta: number): void {
  applyZoom(nextZoom(zoom.value, delta));
}

function onWheel(event: WheelEvent): void {
  if (!image.value || image.value.status !== 'ready') return;
  zoomBy(event.deltaY < 0 ? 1 : -1);
}

function onPointerDown(event: PointerEvent): void {
  if (!canPan.value || event.button !== 0) return;
  dragging.value = true;
  activePointer = event.pointerId;
  lastX = event.clientX;
  lastY = event.clientY;
  const target = event.currentTarget as HTMLElement | null;
  target?.setPointerCapture?.(event.pointerId);
}

function onPointerMove(event: PointerEvent): void {
  if (!dragging.value || event.pointerId !== activePointer) return;
  const dx = event.clientX - lastX;
  const dy = event.clientY - lastY;
  lastX = event.clientX;
  lastY = event.clientY;
  const clamped = clampPan(panX.value + dx, panY.value + dy, zoom.value);
  panX.value = clamped.x;
  panY.value = clamped.y;
}

function onPointerUp(event: PointerEvent): void {
  if (event.pointerId !== activePointer) return;
  dragging.value = false;
  activePointer = null;
}

function handleKey(event: KeyboardEvent, action: () => void): void {
  event.preventDefault();
  event.stopPropagation();
  action();
}

function onKeydown(event: KeyboardEvent): void {
  if (!open.value) return;
  const inspector = media.inspector;
  if (inspector && inspector.chatId === resolvedChatId.value) return;
  if (!isTopmostDialog(rootRef.value)) return;
  if (isEditableTarget(event.target)) return;
  if (!shortcutBlocked(event, '+') || !shortcutBlocked(event, '=')) {
    handleKey(event, () => zoomBy(1));
    return;
  }
  if (!shortcutBlocked(event, '-') || !shortcutBlocked(event, '_')) {
    handleKey(event, () => zoomBy(-1));
    return;
  }
  if (!shortcutBlocked(event, '0')) {
    handleKey(event, resetTransform);
    return;
  }
  if (!shortcutBlocked(event, 'ArrowLeft')) {
    handleKey(event, () => stepImage(-1));
    return;
  }
  if (!shortcutBlocked(event, 'ArrowRight')) {
    handleKey(event, () => stepImage(1));
    return;
  }
  if (!shortcutBlocked(event, 'Escape')) {
    handleKey(event, requestClose);
    return;
  }
  if (!event.defaultPrevented && (event.key === 'Escape' || event.key === 'Esc')) {
    // Reka's DismissableLayer ignores IME/modifier flags on Escape and would
    // dismiss the dialog; keep those passes from reaching the vendor layer.
    event.stopPropagation();
  }
}

onMounted(() => {
  // Capture phase so topmost/modifier/IME Escape decisions precede the vendor
  // overlay's window-level dismiss listener.
  window.addEventListener('keydown', onKeydown, true);
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown, true);
});
</script>

<template>
  <DialogContainer
    mode="modal"
    :fullscreen="true"
    :open="open"
    title="Image"
    @update:open="onOpenChange"
  >
    <template v-if="chromeDock" #actions>
      <WindowDockButton :dock="chromeDock" />
    </template>
    <template #body>
      <div ref="rootRef" data-media-lightbox class="flex h-full min-h-0 min-w-0 flex-col gap-2 p-3">
        <div class="flex flex-wrap items-center gap-2">
          <template v-if="group.count > 1">
            <UButton
              data-lightbox-prev
              :icon="icons.chevronLeft"
              size="sm"
              color="neutral"
              variant="ghost"
              square
              class="min-h-11 min-w-11"
              aria-label="Previous variant"
              @click="stepImage(-1)"
            />
            <span data-lightbox-count class="text-meta text-muted tabular-nums">
              {{ group.index + 1 }} / {{ group.count }}
            </span>
            <UButton
              data-lightbox-next
              :icon="icons.chevronRight"
              size="sm"
              color="neutral"
              variant="ghost"
              square
              class="min-h-11 min-w-11"
              aria-label="Next variant"
              @click="stepImage(1)"
            />
          </template>

          <span class="grow" />

          <span data-lightbox-zoom-level class="text-meta text-muted tabular-nums">
            {{ zoomPercent }}
          </span>
          <UButton
            data-lightbox-zoom-out
            label="Zoom out"
            aria-label="Zoom out"
            size="sm"
            color="neutral"
            variant="ghost"
            class="min-h-11 min-w-11"
            :disabled="zoom <= 1"
            @click="zoomBy(-1)"
          />
          <UButton
            data-lightbox-zoom-in
            label="Zoom in"
            aria-label="Zoom in"
            size="sm"
            color="neutral"
            variant="ghost"
            class="min-h-11 min-w-11"
            @click="zoomBy(1)"
          />
          <UButton
            data-lightbox-zoom-reset
            label="Reset zoom"
            aria-label="Reset zoom"
            size="sm"
            color="neutral"
            variant="ghost"
            class="min-h-11 min-w-11"
            @click="resetTransform"
          />
          <UButton
            v-if="image && resolvedChatId"
            data-lightbox-inspect
            label="Inspect"
            size="sm"
            color="neutral"
            variant="outline"
            class="min-h-11 min-w-11"
            @click="openInspector"
          />
        </div>

        <div
          class="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-md bg-elevated"
          :class="canPan ? (dragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-default'"
          data-lightbox-stage
          @wheel.prevent="onWheel"
          @pointerdown="onPointerDown"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointercancel="onPointerUp"
        >
          <template v-if="image">
            <template v-if="image.status === 'ready'">
              <div
                v-if="imgSrc && !loadFailed"
                class="flex h-full w-full items-center justify-center"
                data-lightbox-viewer
              >
                <img
                  :src="imgSrc"
                  :alt="imageAriaLabel(image)"
                  draggable="false"
                  data-lightbox-img
                  class="max-h-full max-w-full object-contain transition-transform duration-75 motion-reduce:transition-none"
                  :class="loaded ? '' : 'opacity-0'"
                  :style="imgStyle"
                  @load="onLoad"
                  @error="onError"
                />
                <USkeleton v-if="!loaded" class="absolute h-40 w-40" />
              </div>
              <div
                v-else
                data-lightbox-missing
                class="flex flex-col items-center gap-2 p-4 text-center"
              >
                <p class="text-sm text-muted">Image unavailable</p>
                <UButton
                  data-lightbox-retry
                  :icon="icons.refreshCw"
                  label="Retry"
                  size="sm"
                  color="neutral"
                  variant="outline"
                  class="min-h-11 min-w-11"
                  @click="retryLoad"
                />
              </div>
            </template>

            <div
              v-else-if="image.status === 'queued' || image.status === 'generating'"
              data-lightbox-status
              class="flex flex-col items-center gap-2 p-4"
              role="status"
            >
              <USkeleton class="h-24 w-40" />
              <span class="text-sm text-muted">{{ statusLabel(image.status) }}</span>
            </div>

            <div v-else-if="image.status === 'error'" data-lightbox-error class="p-4" role="alert">
              <UAlert color="error" variant="subtle" :title="imageErrorLabel(image)" />
            </div>

            <div
              v-else-if="image.status === 'cancelled'"
              data-lightbox-cancelled
              class="p-4 text-sm text-muted"
              role="status"
            >
              Image was cancelled.
            </div>

            <div v-else class="p-4 text-sm text-muted" role="status">
              {{ statusLabel(image.status) }}
            </div>
          </template>

          <div
            v-else
            data-lightbox-missing
            class="flex flex-col items-center gap-2 p-4 text-center"
          >
            <p class="text-sm text-muted">Image unavailable</p>
            <p class="text-meta text-muted">This image is no longer available in the loaded chat.</p>
          </div>
        </div>

        <div
          v-if="image"
          data-lightbox-caption
          class="flex min-w-0 flex-wrap items-center gap-2 text-meta text-muted"
        >
          <span>{{ statusLabel(image.status) }} - id {{ image.id }}</span>
          <span v-if="image.width && image.height">{{ image.width }} x {{ image.height }}</span>
          <span class="min-w-0 flex-1 truncate" data-lightbox-prompt>
            {{ image.prompt || 'No prompt' }}
          </span>
        </div>
      </div>
    </template>
  </DialogContainer>
</template>
