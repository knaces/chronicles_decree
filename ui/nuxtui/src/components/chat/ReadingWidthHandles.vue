<script setup lang="ts">
// The two edges of the message column: drag one to make the column wider or
// narrower, double-click for the default. They lie over the timeline and show
// on hover. The right one stops short of the timeline's scrollbar (up to 15 px)
// when the column leaves no room beside it.
import { ref } from 'vue';
import { useReadingWidth } from '@/composables/reading-width';

const { width, setPixels } = useReadingWidth();
const root = ref<HTMLElement | null>(null);
const dragging = ref(false);

const KEY_STEP = 40;

function resizeTo(clientX: number): void {
  const box = root.value?.getBoundingClientRect();
  if (!box) return;
  setPixels(2 * Math.abs(clientX - (box.left + box.width / 2)), box.width);
}

function onDown(event: PointerEvent): void {
  if (event.button !== 0) return;
  event.preventDefault();
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  dragging.value = true;
}

function onKey(event: KeyboardEvent): void {
  const step = event.key === 'ArrowRight' ? KEY_STEP : event.key === 'ArrowLeft' ? -KEY_STEP : 0;
  const handle = (event.currentTarget as HTMLElement).getBoundingClientRect();
  if (step === 0) return;
  event.preventDefault();
  resizeTo(handle.left + handle.width / 2 + step / 2);
}
</script>

<template>
  <div ref="root" class="@container pointer-events-none absolute inset-y-0 left-3 right-3 z-[5] max-md:hidden md:left-6 md:right-6">
    <div class="chat-column relative h-full">
      <div
        v-for="side in ['left', 'right']"
        :key="side"
        role="separator"
        aria-orientation="vertical"
        :aria-label="`Message width, ${side} edge`"
        title="Drag to change the message width, double-click for the default"
        :tabindex="side === 'right' ? 0 : -1"
        :data-reading-width-handle="side"
        class="group pointer-events-auto absolute inset-y-0 w-3 cursor-col-resize touch-none focus-visible:outline-none"
        :class="side === 'left' ? '-left-7' : 'right-[max(-1.75rem,(100%-100cqw)/2-0.5rem)]'"
        @pointerdown="onDown"
        @pointermove="dragging && resizeTo($event.clientX)"
        @pointerup="dragging = false"
        @pointercancel="dragging = false"
        @dblclick="width = 'default'"
        @keydown="onKey"
      >
        <span
          aria-hidden="true"
          class="mx-auto block h-full w-0.5 rounded-full bg-primary opacity-0 transition-opacity group-hover:opacity-60 group-focus-visible:opacity-100"
          :class="dragging && 'opacity-100!'"
        />
      </div>
    </div>
  </div>
</template>
