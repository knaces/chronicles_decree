<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Button, Dialog, Message, ProgressSpinner, Skeleton } from 'openvue';
import {
  AngleLeftIcon,
  AngleRightIcon,
  SearchMinusIcon,
  SearchPlusIcon,
  TimesIcon,
} from '@/design';
import { useChatStore, useMediaStore } from '@/stores';
import type { SurfaceContext } from '@/surfaces';
import {
  ZOOM_STEP,
  clampZoom,
  imageAltText,
  imageStatusLabel,
  wrapIndex,
} from './media-helpers';

// Fullscreen media lightbox (own Dialog bound to the media store). Keyboard:
// +/- zoom, 0 reset, ArrowLeft/Right previous/next; Escape is left to the
// Dialog's topmost close behavior. Pointer drag pans while zoomed; wheel zooms.

defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const media = useMediaStore();

const current = computed(() => media.lightbox.images[media.lightbox.index] ?? null);
const total = computed(() => media.lightbox.images.length);
const currentUrl = computed<string | null>(() =>
  current.value ? media.imageUrl(current.value, chat.activeChatId) : null,
);

const retryNonce = ref(0);
const imgLoaded = ref(false);
const imgFailed = ref(false);
const displayUrl = computed<string | null>(() => {
  const base = currentUrl.value;
  if (!base) return null;
  if (retryNonce.value <= 0) return base;
  const join = base.includes('?') ? '&' : '?';
  return `${base}${join}retry=${retryNonce.value}`;
});

watch(
  () => `${media.lightbox.open}:${media.lightbox.index}:${current.value?.id ?? ''}`,
  () => {
    imgLoaded.value = false;
    imgFailed.value = false;
    retryNonce.value = 0;
  },
);

const imgStyle = computed(() => ({
  transform: `translate(${media.lightbox.panX}px, ${media.lightbox.panY}px) scale(${media.lightbox.zoom})`,
}));
const zoomLabel = computed(() => `${Math.round(media.lightbox.zoom * 100)}%`);
const canPan = computed(() => media.lightbox.zoom > 1);

function onVisible(visible: boolean): void {
  if (!visible) media.closeLightbox();
}

function onImgLoad(): void {
  imgLoaded.value = true;
  imgFailed.value = false;
}

function onImgError(): void {
  imgLoaded.value = false;
  imgFailed.value = true;
}

function retryLoad(): void {
  imgFailed.value = false;
  imgLoaded.value = false;
  retryNonce.value += 1;
}

function stepImage(delta: -1 | 1): void {
  if (total.value <= 1) return;
  media.setIndex(wrapIndex(media.lightbox.index + delta, total.value));
}

function zoomBy(factor: number): void {
  media.setZoom(clampZoom(media.lightbox.zoom * factor));
}

function onWheel(event: WheelEvent): void {
  if (!media.lightbox.open) return;
  const factor = event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
  zoomBy(factor);
}

function openInspector(): void {
  const image = current.value;
  if (!image) return;
  media.openInspector(image, chat.activeChatId);
}

// Pointer pan while zoomed.
const dragging = ref(false);
let activePointer: number | null = null;
let lastX = 0;
let lastY = 0;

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
  media.pan(dx, dy);
}

function onPointerUp(event: PointerEvent): void {
  if (event.pointerId !== activePointer) return;
  dragging.value = false;
  activePointer = null;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function onKeydown(event: KeyboardEvent): void {
  if (!media.lightbox.open) return;
  if (media.inspector.open) return;
  if (isTypingTarget(event.target)) return;
  // Escape closes the topmost Dialog layer; leave it to the Dialog component.
  if (event.key === '+' || event.key === '=') {
    event.preventDefault();
    zoomBy(ZOOM_STEP);
  } else if (event.key === '-' || event.key === '_') {
    event.preventDefault();
    zoomBy(1 / ZOOM_STEP);
  } else if (event.key === '0') {
    event.preventDefault();
    media.resetTransform();
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    stepImage(-1);
  } else if (event.key === 'ArrowRight') {
    event.preventDefault();
    stepImage(1);
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown);
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown);
});

// Deduped live-region announcement for image changes.
const announcement = ref('');
watch(
  () => `${media.lightbox.open}:${media.lightbox.index}:${current.value?.id ?? ''}`,
  () => {
    if (!media.lightbox.open || !current.value) {
      announcement.value = '';
      return;
    }
    announcement.value = `Image ${media.lightbox.index + 1} of ${total.value}: ${imageAltText(current.value)}`;
  },
);
</script>

<template>
  <Dialog
    :visible="media.lightbox.open"
    :modal="true"
    :show-header="false"
    :closable="false"
    :close-on-escape="!media.inspector.open"
    :dismissable-mask="true"
    :block-scroll="true"
    :draggable="false"
    :maximizable="false"
    :style="{ width: '100vw', height: '100vh', maxHeight: '100vh', margin: 0 }"
    :content-style="{
      width: '100vw',
      height: '100vh',
      maxHeight: '100vh',
      padding: 0,
      borderRadius: 0,
      border: 'none',
      background: 'var(--p-surface-900, #111)',
      color: 'var(--p-surface-0, #fff)',
    }"
    @update:visible="onVisible"
  >
    <div class="media-lightbox u-col" role="region" aria-label="Media lightbox">
      <div class="u-sr-only" role="status" aria-live="polite">{{ announcement }}</div>

      <header class="media-lightbox-bar u-flex u-gap-2" style="align-items: center">
        <span class="media-lightbox-count" aria-hidden="true">
          {{ total > 0 ? media.lightbox.index + 1 : 0 }} / {{ total }}
        </span>
        <span class="media-lightbox-caption u-truncate u-grow">
          {{ current ? imageAltText(current) : 'No image' }}
        </span>
        <span class="media-lightbox-zoom" aria-label="Zoom level">{{ zoomLabel }}</span>
        <Button
          size="small"
          text
          rounded
          :aria-label="`Zoom out (${zoomLabel})`"
          title="Zoom out (-)"
          :disabled="media.lightbox.zoom <= 1"
          @click="zoomBy(1 / ZOOM_STEP)"
        >
          <SearchMinusIcon />
        </Button>
        <Button
          size="small"
          text
          rounded
          :aria-label="`Zoom in (${zoomLabel})`"
          title="Zoom in (+)"
          @click="zoomBy(ZOOM_STEP)"
        >
          <SearchPlusIcon />
        </Button>
        <Button
          label="1:1"
          size="small"
          text
          aria-label="Reset zoom (0)"
          title="Reset zoom (0)"
          @click="media.resetTransform()"
        />
        <Button
          v-if="total > 1"
          size="small"
          text
          rounded
          aria-label="Previous image"
          title="Previous image (Left arrow)"
          @click="stepImage(-1)"
        >
          <AngleLeftIcon />
        </Button>
        <Button
          v-if="total > 1"
          size="small"
          text
          rounded
          aria-label="Next image"
          title="Next image (Right arrow)"
          @click="stepImage(1)"
        >
          <AngleRightIcon />
        </Button>
        <Button
          v-if="current"
          label="Inspect"
          size="small"
          text
          @click="openInspector"
        />
        <Button size="small" text rounded aria-label="Close lightbox" title="Close (Esc)" @click="media.closeLightbox()">
          <TimesIcon />
        </Button>
      </header>

      <div
        class="media-lightbox-stage u-grow"
        :class="{ 'media-lightbox-stage--panning': canPan && !dragging, 'media-lightbox-stage--dragging': dragging }"
        @wheel.prevent="onWheel"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      >
        <div v-if="!current" class="media-lightbox-placeholder u-col" role="status">
          <span>No image selected.</span>
        </div>

        <template v-else-if="current.status === 'ready'">
          <div v-if="displayUrl && !imgFailed" class="media-lightbox-image-wrap">
            <img
              :src="displayUrl"
              :alt="imageAltText(current)"
              class="media-lightbox-img"
              :class="{ 'media-lightbox-img--loading': !imgLoaded }"
              :style="imgStyle"
              draggable="false"
              @load="onImgLoad"
              @error="onImgError"
            />
            <Skeleton
              v-if="!imgLoaded"
              class="media-lightbox-skeleton"
              width="60%"
              height="60%"
              border-radius="8px"
            />
          </div>
          <div v-else class="media-lightbox-placeholder u-col">
            <Message severity="error" :closable="false" role="alert">
              <div class="u-col u-gap-2" style="align-items: center">
                <span>Image unavailable (missing or failed to load).</span>
                <div class="u-flex u-gap-2">
                  <Button label="Retry load" size="small" @click="retryLoad" />
                  <Button label="Inspect" size="small" text @click="openInspector" />
                </div>
              </div>
            </Message>
          </div>
        </template>

        <div
          v-else-if="current.status === 'queued' || current.status === 'generating'"
          class="media-lightbox-placeholder u-col"
          role="status"
        >
          <ProgressSpinner
            v-if="current.status === 'generating'"
            style="width: 2.5rem; height: 2.5rem"
            stroke-width="3"
          />
          <Skeleton v-else width="40%" height="1rem" />
          <span>{{ imageStatusLabel(current.status) }}...</span>
        </div>

        <div v-else-if="current.status === 'error'" class="media-lightbox-placeholder u-col">
          <Message severity="error" :closable="false" role="alert">
            <div class="u-col u-gap-2" style="align-items: center">
              <span>{{ current.error ?? 'Image generation failed' }}</span>
              <div class="u-flex u-gap-2">
                <Button label="Inspect" size="small" @click="openInspector" />
              </div>
            </div>
          </Message>
        </div>

        <div v-else class="media-lightbox-placeholder u-col">
          <span>Image cancelled</span>
          <div class="u-flex u-gap-2">
            <Button label="Inspect" size="small" @click="openInspector" />
          </div>
        </div>
      </div>

      <footer
        v-if="current"
        class="media-lightbox-footer u-flex u-gap-2"
        style="align-items: center; flex-wrap: wrap"
      >
        <span class="u-muted" style="font-size: 0.75rem">
          {{ imageStatusLabel(current.status) }} - id {{ current.id }}
        </span>
        <span v-if="current.width && current.height" class="u-muted" style="font-size: 0.75rem">
          {{ current.width }} x {{ current.height }}
        </span>
        <span v-if="current.provider || current.model" class="u-muted" style="font-size: 0.75rem">
          {{ current.provider ?? '' }}{{ current.provider && current.model ? ' / ' : '' }}{{ current.model ?? '' }}
        </span>
      </footer>
    </div>
  </Dialog>
</template>

<style scoped>
.media-lightbox {
  width: 100%;
  height: 100%;
  min-height: 0;
  color: #fff;
}
.media-lightbox-bar {
  padding: 0.4rem 0.6rem;
  border-bottom: 1px solid rgba(255, 255, 255, 0.15);
  flex: none;
  flex-wrap: wrap;
}
.media-lightbox-count {
  font-size: 0.8rem;
  opacity: 0.85;
}
.media-lightbox-caption {
  font-size: 0.8rem;
  opacity: 0.85;
}
.media-lightbox-zoom {
  font-size: 0.75rem;
  opacity: 0.75;
}
.media-lightbox-stage {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  touch-action: none;
  user-select: none;
}
.media-lightbox-stage--panning {
  cursor: grab;
}
.media-lightbox-stage--dragging {
  cursor: grabbing;
}
.media-lightbox-image-wrap {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}
.media-lightbox-img {
  max-width: 92%;
  max-height: 92%;
  object-fit: contain;
  transform-origin: center center;
  will-change: transform;
  transition: transform 0.08s linear;
  pointer-events: none;
}
.media-lightbox-img--loading {
  opacity: 0;
}
.media-lightbox-skeleton {
  position: absolute;
}
.media-lightbox-placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.6rem;
  padding: 1rem;
  text-align: center;
  max-width: 32rem;
}
.media-lightbox-footer {
  padding: 0.35rem 0.6rem;
  border-top: 1px solid rgba(255, 255, 255, 0.15);
  flex: none;
}
@media (prefers-reduced-motion: reduce) {
  .media-lightbox-img {
    transition: none;
  }
}
</style>
