<script setup lang="ts">
// Zoom and pan for one picture: wheel, pinch and drag, never past its edges.
// @panzoom/panzoom does the gestures and the geometry; this only gives it an
// element that fills the frame, so that "contain" reaches every edge.
// `resetKey` names the picture, so another one starts unzoomed.
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Panzoom from '@panzoom/panzoom';
import type { PanzoomEventDetail, PanzoomObject } from '@panzoom/panzoom';

const MAX_SCALE = 8;
/** One press or wheel notch zooms by a quarter (Panzoom steps are exponents). */
const STEP = Math.log(1.25);

const props = defineProps<{ resetKey: string }>();
const scale = defineModel<number>('scale', { default: 1 });

const layer = ref<HTMLElement | null>(null);
let panzoom: PanzoomObject | null = null;

// Not animated: Panzoom measures the element, which would be mid-way.
const zoomIn = () => void panzoom?.zoomIn({ animate: false, step: STEP });
const zoomOut = () => void panzoom?.zoomOut({ animate: false, step: STEP });
const reset = () => void panzoom?.reset({ animate: false });

function onWheel(event: WheelEvent): void {
  // Panzoom takes a third of the step per wheel event.
  panzoom?.zoomWithWheel(event, { step: STEP * 3 });
}

/** Only the main button pans: a context menu would swallow the release. */
function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0) event.stopPropagation();
}

function onChange(event: Event): void {
  const next = (event as CustomEvent<PanzoomEventDetail>).detail.scale;
  scale.value = Math.round(next * 1000) / 1000;
}

onMounted(() => {
  if (!layer.value) return;
  layer.value.addEventListener('panzoomchange', onChange);
  panzoom = Panzoom(layer.value, {
    contain: 'outside',
    minScale: 1,
    maxScale: MAX_SCALE,
    panOnlyWhenZoomed: true,
    pinchAndPan: true,
    // Only pinching uses this step: 80px apart doubles the size.
    step: 1,
    cursor: 'inherit',
    // Unzoomed there is nothing to pan, and a drag may flip to the next picture.
    handleStartEvent: (event: Event) => {
      if (scale.value <= 1) return;
      event.preventDefault();
      event.stopPropagation();
    },
  });
});
onBeforeUnmount(() => {
  layer.value?.removeEventListener('panzoomchange', onChange);
  panzoom?.destroy();
  panzoom = null;
  scale.value = 1;
});
watch(() => props.resetKey, reset);

defineExpose({ zoomIn, zoomOut, reset });
</script>

<template>
  <div
    data-zoom-stage
    class="h-full w-full overflow-hidden"
    :class="scale > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'"
    @wheel="onWheel"
    @pointerdown.capture="onPointerDown"
  >
    <div ref="layer" data-zoom-layer class="flex h-full w-full items-center justify-center">
      <slot />
    </div>
  </div>
</template>
