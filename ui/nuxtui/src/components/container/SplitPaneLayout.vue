<script setup lang="ts">
// 1-3 pane split layout with drag sliders and per-pane collapse. Parent owns
// widths[] and collapsed flags via props; sliders emit resize (widths array)
// and collapse ({ index, collapsed }). Pane slots own their internal scroll.
// Each pane section gets a unique id; each separator's ARIA controls points at
// the two adjacent pane ids and its clamped px value/range derives from the
// adjacent widths and pane bounds. A pane flagged `flex` is min-width-only and
// grows to fill remaining space (no max clamp); normal panes stay px-clamped.
// Pane widths/min-widths clamp against the parent width so a too-narrow parent
// clips inside the layout instead of producing page-level horizontal overflow.
import { computed, useId } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { icons } from '@/design/icons';
import PaneResizeHandle from './PaneResizeHandle.vue';
import { clampDimension } from './resize';
import type { PaneDescriptor } from './types';

const props = defineProps<{
  panes: PaneDescriptor[];
  widths: number[];
}>();

const emit = defineEmits<{
  resize: [payload: { index: number; widths: number[] }];
  collapse: [payload: { index: number; collapsed: boolean }];
}>();

const DEFAULT_MIN_WIDTH = 200;
const DEFAULT_MAX_WIDTH = 640;
const NUDGE_STEP = 16;
const uid = useId();

if (props.panes.length < 1 || props.panes.length > 3) {
  throw new Error(`SplitPaneLayout supports 1-3 panes; received ${props.panes.length}`);
}
if (props.widths.length !== props.panes.length) {
  throw new Error(
    `SplitPaneLayout widths (${props.widths.length}) must align with panes (${props.panes.length})`,
  );
}

function paneElementId(index: number): string {
  const paneId = (props.panes[index]?.id ?? String(index)).replace(/\s+/g, '-');
  return `${uid}-pane-${index}-${paneId}`;
}

function paneWidth(index: number): number {
  const width = props.widths[index];
  return typeof width === 'number' && Number.isFinite(width) ? width : 0;
}

function separatorValues(index: number): { now: number; min: number; max: number } {
  const total = paneWidth(index) + paneWidth(index + 1);
  const minLeft = minWidthOf(index);
  const maxLeft = maxWidthOf(index);
  const minRight = minWidthOf(index + 1);
  const maxRight = maxWidthOf(index + 1);
  const lower = Number.isFinite(maxRight) ? Math.max(minLeft, total - maxRight) : minLeft;
  const upperRaw = Number.isFinite(maxLeft) ? Math.min(maxLeft, total - minRight) : total - minRight;
  const min = Math.round(lower);
  const max = Math.round(Number.isFinite(upperRaw) ? Math.max(lower, upperRaw) : lower);
  const now = Math.round(clampDimension(paneWidth(index), min, max));
  return { now, min, max };
}

function isFlexPane(index: number): boolean {
  return props.panes[index]?.flex === true;
}

function minWidthOf(index: number) {
  return props.panes[index]?.minWidth ?? DEFAULT_MIN_WIDTH;
}

function maxWidthOf(index: number) {
  if (isFlexPane(index)) return Number.POSITIVE_INFINITY;
  return props.panes[index]?.maxWidth ?? DEFAULT_MAX_WIDTH;
}

function paneStyle(index: number): Record<string, string> | undefined {
  const pane = props.panes[index];
  if (!pane || pane.collapsed) return undefined;
  if (isFlexPane(index)) return { minWidth: `min(${minWidthOf(index)}px, 100%)` };
  return { width: `${props.widths[index]}px`, maxWidth: '100%' };
}

let dragIndex = -1;
let dragStartWidths: number[] = [];

function applyBoundaryDelta(index: number, startWidths: number[], delta: number) {
  const startLeft = startWidths[index]!;
  const startRight = startWidths[index + 1]!;
  const minLeft = minWidthOf(index);
  const maxLeft = maxWidthOf(index);
  const minRight = minWidthOf(index + 1);
  const maxRight = maxWidthOf(index + 1);

  const left = clampDimension(startLeft + delta, minLeft, maxLeft);
  const applied = left - startLeft;
  const right = clampDimension(startRight - applied, minRight, maxRight);
  const appliedRight = startRight - right;
  // If the right pane hit its bound, give the remaining delta back to the left.
  const finalLeft = clampDimension(startLeft + appliedRight, minLeft, maxLeft);

  const next = [...startWidths];
  next[index] = Math.round(finalLeft);
  next[index + 1] = Math.round(right);
  return next;
}

function onDragStart(index: number) {
  dragIndex = index;
  dragStartWidths = [...props.widths];
}

function onDragMove(index: number, delta: number) {
  if (dragIndex !== index) return;
  emit('resize', { index, widths: applyBoundaryDelta(index, dragStartWidths, delta) });
}

function onDragEnd() {
  dragIndex = -1;
}

function onNudge(index: number, direction: -1 | 1, accept?: () => void) {
  const current = props.widths;
  const next = applyBoundaryDelta(index, [...current], direction * NUDGE_STEP);
  if (next[index] === current[index] && next[index + 1] === current[index + 1]) return;
  emit('resize', { index, widths: next });
  accept?.();
}
</script>

<template>
  <div data-split-pane-layout class="flex min-h-0 min-w-0 max-w-full flex-1 overflow-hidden">
    <template v-for="(pane, index) in panes" :key="pane.id">
      <section
        :id="paneElementId(index)"
        :data-pane-id="pane.id"
        :data-collapsed="pane.collapsed ? 'true' : 'false'"
        :data-flex="pane.flex ? 'true' : undefined"
        class="flex min-h-0 min-w-0 max-w-full flex-col border-default"
        :class="pane.collapsed ? 'w-11 shrink-0' : pane.flex ? 'flex-1' : 'shrink-0'"
        :style="paneStyle(index)"
      >
        <template v-if="pane.collapsed">
          <div class="flex h-full flex-col items-center justify-start pt-1">
            <UButton
              :icon="icons.chevronRight"
              color="neutral"
              variant="ghost"
              square
              class="min-h-11 min-w-11"
              :aria-label="`Expand ${pane.title ?? pane.id}`"
              @click="emit('collapse', { index, collapsed: false })"
            />
          </div>
        </template>
        <slot
          v-else
          :name="`pane-${index}`"
          :pane="pane"
          :index="index"
          :collapsed="false"
          :collapse="() => emit('collapse', { index, collapsed: true })"
          :expand="() => emit('collapse', { index, collapsed: false })"
        />
      </section>

      <PaneResizeHandle
        v-if="index < panes.length - 1 && !pane.collapsed && !panes[index + 1]?.collapsed"
        :label="`Resize pane ${index + 1}`"
        orientation="vertical"
        :controls="`${paneElementId(index)} ${paneElementId(index + 1)}`"
        :value-now="separatorValues(index).now"
        :value-min="separatorValues(index).min"
        :value-max="separatorValues(index).max"
        class="relative w-1.5 shrink-0 border-s border-default"
        @start="onDragStart(index)"
        @move="(delta) => onDragMove(index, delta)"
        @end="onDragEnd"
        @nudge="(direction, accept) => onNudge(index, direction, accept)"
      />
    </template>
  </div>
</template>
