<script setup lang="ts">
// The two edges of the message column: drag one to make the column wider or
// narrower, double-click for the default. They lie over the timeline, so they
// reach over its whole height while the messages scroll, and show on hover.
// Column and gutter are the ones the messages have (design/theme.css).
import { ref } from 'vue';
import { useReadingWidth } from '@/composables/reading-width';

const { width, setPixels } = useReadingWidth();
const root = ref<HTMLElement | null>(null);
const column = ref<HTMLElement | null>(null);
const dragging = ref(false);

const KEY_STEP = 40;
/** Between the pointer and the edge of the column. */
let reach = 0;

const columnWidth = (): number => column.value?.getBoundingClientRect().width ?? 0;

function fromMiddle(clientX: number): number {
  const box = column.value?.getBoundingClientRect();
  return box ? Math.abs(clientX - (box.left + box.width / 2)) : 0;
}

function resizeTo(pixels: number): void {
  if (!root.value) return;
  const { paddingLeft, paddingRight } = getComputedStyle(root.value);
  const available = root.value.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
  setPixels(Math.round(pixels), Math.floor(available));
}

function onDown(event: PointerEvent): void {
  if (event.button !== 0) return;
  event.preventDefault();
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  reach = fromMiddle(event.clientX) - columnWidth() / 2;
  dragging.value = true;
}

function onMove(event: PointerEvent): void {
  if (dragging.value) resizeTo(2 * Math.max(0, fromMiddle(event.clientX) - reach));
}

function onKey(event: KeyboardEvent): void {
  const step = event.key === 'ArrowRight' ? KEY_STEP : event.key === 'ArrowLeft' ? -KEY_STEP : 0;
  if (step === 0) return;
  event.preventDefault();
  resizeTo(columnWidth() + step);
}
</script>

<template>
  <div ref="root" class="chat-gutter pointer-events-none absolute inset-0 z-[5] max-md:hidden">
    <div ref="column" class="chat-column relative h-full">
      <div
        v-for="side in ['left', 'right']"
        :key="side"
        role="separator"
        aria-orientation="vertical"
        :aria-label="`Message width, ${side} edge`"
        title="Drag to change the message width, double-click for the default"
        :tabindex="side === 'right' ? 0 : -1"
        :data-reading-width-handle="side"
        class="group pointer-events-auto absolute inset-y-0 w-(--chat-handle) cursor-col-resize touch-none focus-visible:outline-none"
        :class="side === 'left' ? '-left-(--chat-gutter)' : '-right-(--chat-gutter)'"
        @pointerdown="onDown"
        @pointermove="onMove"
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
