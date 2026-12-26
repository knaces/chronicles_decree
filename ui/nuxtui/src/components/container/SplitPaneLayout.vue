<script setup lang="ts">
// USplitter owns geometry, resizing and keyboard/pointer interaction. Parents
// own desired fixed-pane widths; the flexible pane gets the remaining space.
// `stacked` is the narrow layout: every pane fills the container, the pane at
// that index is in front, earlier panes are covered (inert and transparent, laid out
// so scroll survives) and later ones hidden. It only restyles the same elements,
// so crossing a breakpoint never remounts or moves pane content.
import { computed, nextTick, onMounted, ref, useId, watch } from 'vue';
import { useElementSize } from '@vueuse/core';
import USplitter from '@nuxt/ui/components/Splitter.vue';
import type { SplitterItem } from '@nuxt/ui/components/Splitter.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { icons } from '@/design/icons';
import type { PaneDescriptor } from './types';

const props = defineProps<{
  panes: PaneDescriptor[];
  widths: number[];
  /** Index of the front pane in the narrow layout; unset shows panes side by side. */
  stacked?: number;
}>();
const emit = defineEmits<{
  resize: [payload: { index: number; widths: number[] }];
  collapse: [payload: { index: number; collapsed: boolean }];
}>();

const uid = useId();
const groupId = `split-${uid}`;
const root = ref<HTMLElement | null>(null);
const splitter = ref<{ panelsRef: { resize: (size: number) => void; collapse: () => void; expand: () => void; isCollapsed: boolean }[] } | null>(null);
const { width: measuredWidth } = useElementSize(root);
const width = computed(() => Number.isFinite(measuredWidth.value) ? Math.max(0, measuredWidth.value) : 0);
const COLLAPSED_WIDTH = 44;
const handleWidth = computed(() => Math.max(0, props.panes.length - 1));
const available = computed(() => Math.max(1, width.value - handleWidth.value));
const items = computed<SplitterItem[]>(() => props.panes.map((pane, index) => ({
  id: `${groupId}-${pane.id}`,
  sizeUnit: pane.flex ? '%' : 'px',
  // USplitter's percentage constraints use the group width, while flex panels
  // divide the available area after handles. Allow the 1px-per-handle budget.
  minSize: pane.flex ? (width.value > 0 ? (pane.minWidth ?? 200) / available.value * 100 : 0) : pane.minWidth ?? 200,
  maxSize: pane.flex ? undefined : pane.maxWidth ?? 640,
  defaultSize: pane.flex ? undefined : pane.collapsed ? COLLAPSED_WIDTH : props.widths[index],
  collapsible: !pane.flex && pane.collapsed !== undefined,
  collapsedSize: COLLAPSED_WIDTH,
  class: 'flex min-h-0 min-w-0 flex-col',
})));

let layout: number[] = [];
let dragIndex: number | null = null;
let keyboardIndex: number | null = null;
let dragChanged = false;
let dragWidth = 0;
let syncing = false;

function fixedPaneForHandle(index: number): number {
  if (props.panes[index] && !props.panes[index]?.flex) return index;
  if (props.panes[index + 1] && !props.panes[index + 1]?.flex) return index + 1;
  return -1;
}

function emitWidths(handleIndex: number): void {
  if (layout.length !== props.panes.length) return;
  // A handle only expresses intent for its adjacent fixed rail. Constraint
  // pressure on the other rail must never overwrite its desired width.
  const paneIndex = fixedPaneForHandle(handleIndex);
  if (paneIndex < 0) return;
  const pane = props.panes[paneIndex]!;
  if (pane.collapsed || (items.value[paneIndex]?.collapsible && layout[paneIndex]! <= COLLAPSED_WIDTH + 0.5)) return;
  const desiredWidth = Math.round(layout[paneIndex]!);
  if (desiredWidth === props.widths[paneIndex]) return;
  const widths = [...props.widths];
  widths[paneIndex] = desiredWidth;
  emit('resize', { index: paneIndex, widths });
}

function onLayout(next: number[]): void {
  layout = next;
  if (syncing) return;
  if (dragIndex !== null) dragChanged = true;
  else if (keyboardIndex !== null) emitWidths(keyboardIndex);
}

function onDragging(index: number, dragging: boolean): void {
  if (dragging) {
    dragIndex = index;
    dragChanged = false;
    dragWidth = width.value;
  } else {
    // A simultaneous container resize is constraint reflow, not width intent.
    const reflowed = dragWidth !== width.value;
    if (dragIndex === index && dragChanged && !reflowed) emitWidths(index);
    dragIndex = null;
    dragChanged = false;
    if (reflowed) syncDesired();
  }
}

function onKeydown(event: KeyboardEvent): void {
  const target = event.target;
  if (!(target instanceof HTMLElement) || target.getAttribute('role') !== 'separator') return;
  const index = props.panes.findIndex((_, i) => target.id === `${groupId}-handle-${i}`);
  if (index < 0) return;
  if (event.altKey || event.ctrlKey || event.metaKey) {
    event.stopPropagation();
    return;
  }
  // Collapse uses the public panel methods: the vendor Enter handler updates
  // its internal layout without emitting a layout event in this version.
  const collapseIndex = items.value[index]?.collapsible ? index
    : items.value[index + 1]?.collapsible ? index + 1
      : -1;
  if (event.key === 'Enter' && collapseIndex >= 0) {
    event.preventDefault();
    emit('collapse', { index: collapseIndex, collapsed: !props.panes[collapseIndex]?.collapsed });
    return;
  }
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  keyboardIndex = index;
}

function onKeydownEnd(event: KeyboardEvent): void {
  // Native keyboard events may drain microtasks between capture and the
  // vendor's target listener. Settle only after its target/bubble work.
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || keyboardIndex === null) return;
  const index = keyboardIndex;
  void nextTick(() => { if (keyboardIndex === index) keyboardIndex = null; });
}

function onCollapse(index: number, collapsed: boolean): void {
  if (syncing || (dragIndex === null && keyboardIndex === null)) return;
  if (dragIndex !== null && dragWidth !== width.value) return;
  if (fixedPaneForHandle(dragIndex ?? keyboardIndex!) !== index) return;
  emit('collapse', { index, collapsed });
}

/** How near a divider a double-click counts as on it (the line is 1px wide). */
const DIVIDER_REACH = 6;

function onDoubleClick(event: MouseEvent): void {
  if (props.stacked !== undefined) return;
  const handle = props.panes.findIndex((_, i) => {
    const box = document.getElementById(`${groupId}-handle-${i}`)?.getBoundingClientRect();
    return box !== undefined && Math.abs(event.clientX - (box.left + box.width / 2)) <= DIVIDER_REACH;
  });
  const index = handle < 0 ? -1 : fixedPaneForHandle(handle);
  if (index < 0 || !items.value[index]?.collapsible) return;
  event.preventDefault();
  window.getSelection()?.removeAllRanges();
  emit('collapse', { index, collapsed: !props.panes[index]?.collapsed });
}

/** The wanted widths, narrowed together where the window cannot hold them all. */
function fittingWidths(): number[] {
  const min = (index: number): number => props.panes[index]?.minWidth ?? 200;
  const wanted = props.panes.map((pane, index) =>
    pane.flex ? min(index) : pane.collapsed ? COLLAPSED_WIDTH : (props.widths[index] ?? min(index)),
  );
  const spare = wanted.map((value, index) =>
    props.panes[index]!.flex || props.panes[index]!.collapsed ? 0 : Math.max(0, value - min(index)),
  );
  const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);
  const over = sum(wanted) - available.value;
  const share = over > 0 && sum(spare) > 0 ? Math.min(1, over / sum(spare)) : 0;
  return wanted.map((value, index) => value - spare[index]! * share);
}

function syncDesired(): void {
  if (layout.length !== props.panes.length || dragIndex !== null || keyboardIndex !== null) return;
  syncing = true;
  try {
    const target = width.value > 0 ? fittingWidths() : [...props.widths];
    // Those that give up room go first, or the others find none.
    const order = props.panes.map((_, index) => index)
      .filter((index) => !props.panes[index]!.flex)
      .sort((a, b) => ((target[a] ?? 0) - (layout[a] ?? 0)) - ((target[b] ?? 0) - (layout[b] ?? 0)));
    for (const index of order) {
      const panel = splitter.value?.panelsRef[index];
      if (!panel) continue;
      if (props.panes[index]!.collapsed) {
        if (!panel.isCollapsed) panel.collapse();
        continue;
      }
      // Never expand(): it takes the width from before, at the cost of the other side.
      const desired = target[index];
      if (desired !== undefined && Math.abs((layout[index] ?? 0) - desired) >= 1) panel.resize(desired);
    }
  } finally {
    syncing = false;
  }
}

function labelHandles(): void {
  // USplitter supplies role/range/controls but exposes no handle attrs slot.
  // Scope the missing name/orientation to this group's public handle ids.
  props.panes.slice(0, -1).forEach((pane, index) => {
    const handle = document.getElementById(`${groupId}-handle-${index}`);
    const fixed = props.panes[fixedPaneForHandle(index)] ?? pane;
    handle?.setAttribute('aria-label', `Resize ${fixed.title ?? fixed.id}`);
    handle?.setAttribute('aria-orientation', 'vertical');
    if (items.value[fixedPaneForHandle(index)]?.collapsible) {
      handle?.setAttribute('title', 'Drag to resize, double-click to hide or show');
    }
  });
}

onMounted(() => { void nextTick(labelHandles); });
watch(() => props.panes, () => { void nextTick(labelHandles); }, { deep: true });
watch([width, () => props.widths, () => props.panes], syncDesired, { deep: true, flush: 'post' });
</script>

<template>
  <div ref="root" data-split-pane-layout @dblclick="onDoubleClick" class="relative flex min-h-0 min-w-0 max-w-full flex-1 overflow-hidden">
    <USplitter
      :id="groupId"
      ref="splitter"
      :items="items"
      :disabled="stacked !== undefined"
      :keyboard-resize-by="width > 0 ? 1600 / width : 2"
      :hit-area-margins="{ fine: 12, coarse: 22 }"
      class="min-h-0 min-w-0 flex-1"
      :ui="{ root: 'min-h-0 min-w-0', handle: ['w-px shrink-0 border-s border-default focus-visible:outline-2 focus-visible:outline-primary', stacked !== undefined && 'hidden'], panel: 'min-h-0 min-w-0' }"
      @layout="onLayout"
      @dragging="onDragging"
      @collapse="onCollapse($event, true)"
      @expand="onCollapse($event, false)"
      @keydown.capture="onKeydown"
      @keydown="onKeydownEnd"
    >
      <template v-for="(pane, index) in panes" :key="pane.id" #[`panel-${index}`]>
        <section
          :data-pane-id="pane.id"
          :data-collapsed="pane.collapsed ? 'true' : 'false'"
          :data-flex="pane.flex ? 'true' : undefined"
          :inert="stacked !== undefined && index < stacked ? true : undefined"
          :aria-hidden="stacked !== undefined && index < stacked ? 'true' : undefined"
          class="min-h-0 min-w-0 flex-1 flex-col"
          :class="[
            stacked !== undefined && index > stacked ? 'hidden' : 'flex',
            stacked !== undefined && 'absolute inset-0',
            stacked !== undefined && index < stacked && 'opacity-0',
          ]"
        >
          <div v-if="pane.collapsed" class="relative flex h-full flex-col items-center justify-start gap-1 pt-1">
            <UButton
              :icon="index === 0 ? icons.panelLeftOpen : icons.panelRightOpen"
              color="neutral"
              variant="ghost"
              square
              class="touch-target touch-square justify-center text-muted"
              :aria-label="`Expand ${pane.title ?? pane.id}`"
              :title="`Expand ${pane.title ?? pane.id}`"
              @click="emit('collapse', { index, collapsed: false })"
            />
            <slot :name="`rail-${index}`" :pane="pane" />
          </div>
          <div v-show="!pane.collapsed" class="flex min-h-0 min-w-0 flex-1 flex-col">
            <slot
              :name="`pane-${index}`"
              :pane="pane"
              :index="index"
              :collapsed="Boolean(pane.collapsed)"
              :collapse="() => emit('collapse', { index, collapsed: true })"
              :expand="() => emit('collapse', { index, collapsed: false })"
            />
          </div>
        </section>
      </template>
    </USplitter>
  </div>
</template>
