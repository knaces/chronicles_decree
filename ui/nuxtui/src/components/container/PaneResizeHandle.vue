<script setup lang="ts">
// Single pointer-drag / keyboard-nudge separator used by PanelRegion and
// SplitPaneLayout. Consumers position it and turn `move` deltas / `nudge`
// directions into clamped width updates owned by the parent. Keyboard nudges
// hand an acknowledgement callback to the consumer: preventDefault only fires
// when the parent applied the change (no-op at bounds stays unhandled).
// The separator is a focusable ARIA window splitter: it passes the pane id
// reference(s) and a clamped px value/range from the parent. The visual
// thickness belongs to the consumer; the shared hit-slop-separator recipe
// (src/design/theme.css) widens the hit area only (desktop fine pointer
// >=24px total, narrow/coarse pointer >=44px).
import { computed } from 'vue';
import { shortcutBlocked } from '@/shared/keyboard';
import { useDragResize } from './resize';

const props = withDefaults(
  defineProps<{
    label: string;
    orientation?: 'vertical' | 'horizontal';
    /** IDREF list of the pane element(s) this separator resizes. */
    controls: string;
    /** Current controlled pane size in px (clamped into [valueMin, valueMax]). */
    valueNow: number;
    valueMin: number;
    valueMax: number;
  }>(),
  { orientation: 'vertical' },
);

const emit = defineEmits<{
  start: [];
  move: [deltaX: number];
  end: [];
  nudge: [direction: -1 | 1, accept: () => void];
}>();

const { dragging, onPointerDown } = useDragResize({
  onStart: () => emit('start'),
  onMove: (deltaX) => emit('move', deltaX),
  onEnd: () => emit('end'),
});

const normalizedMax = computed(() => Math.max(props.valueMin, props.valueMax));
const clampedNow = computed(() =>
  Math.min(Math.max(props.valueNow, props.valueMin), normalizedMax.value),
);

// Hit-slop is owned by the shared .hit-slop-separator recipe in
// src/design/theme.css; its aria-orientation attribute selects the axis.

function nudgeDirection(event: KeyboardEvent): -1 | 1 | null {
  if (props.orientation === 'horizontal') {
    if (!shortcutBlocked(event, 'ArrowUp')) return -1;
    if (!shortcutBlocked(event, 'ArrowDown')) return 1;
    return null;
  }
  if (!shortcutBlocked(event, 'ArrowLeft')) return -1;
  if (!shortcutBlocked(event, 'ArrowRight')) return 1;
  return null;
}

function onKeydown(event: KeyboardEvent) {
  if (shortcutBlocked(event)) return;
  if (event.target !== event.currentTarget) return;
  const direction = nudgeDirection(event);
  if (direction === null) return;
  let accepted = false;
  emit('nudge', direction, () => {
    accepted = true;
  });
  if (!accepted) return;
  event.preventDefault();
  event.stopPropagation();
}

const draggingAttr = computed(() => (dragging.value ? 'true' : 'false'));
</script>

<template>
  <div
    role="separator"
    :aria-orientation="orientation"
    :aria-label="label"
    :aria-valuenow="clampedNow"
    :aria-valuemin="valueMin"
    :aria-valuemax="normalizedMax"
    :aria-controls="controls"
    tabindex="0"
    data-pane-resize
    :data-dragging="draggingAttr"
    class="touch-none select-none focus-visible:outline-2 focus-visible:outline-primary hit-slop-separator"
    :class="orientation === 'horizontal' ? 'cursor-row-resize' : 'cursor-col-resize'"
    @pointerdown="onPointerDown"
    @keydown="onKeydown"
  />
</template>
