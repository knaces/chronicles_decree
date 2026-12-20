<script setup lang="ts">
// List pane: title + actions/search/filters/rows slots. Owns its internal
// vertical scroll (`rows` region). App code never hand-rolls list scroll.
// Optional `rows` + `row` scoped slot turns the pane into the single
// virtualization owner (@tanstack/vue-virtual): large lists virtualize,
// small lists render a plain accessible list with the same row slot and the
// same minimum row height (`rowHeight`) as virtualized rows. Each row wrapper
// exposes role="listitem" + aria-setsize/aria-posinset; selection and
// filtering stay consumer-owned.
// Padding contract: `p-2` is 8px (`ROWS_PADDING_PX`). The scroll element keeps
// only the horizontal `px-2` gutter; vertical gutters live inside list content
// so the virtualizer owns them (`paddingStart`/`paddingEnd`), and the plain
// list + `rows` slot wrapper carry the same `py-2` gutter.
import { computed, ref, useSlots, watch } from 'vue';
import type { ComponentPublicInstance } from 'vue';
import { measureElement as defaultMeasureElement, useVirtualizer } from '@tanstack/vue-virtual';
import type { Virtualizer } from '@tanstack/vue-virtual';
import type { IconRef } from '@/design/icons';

const props = withDefaults(
  defineProps<{
    title: string;
    icon?: IconRef;
    rows?: readonly unknown[];
    rowHeight?: number;
    overscan?: number;
    virtualizationThreshold?: number;
    /** Optional initial viewport height hint before ResizeObserver measures. */
    virtualViewportHeight?: number;
    /** Change to reset the rows scroll position to the top (e.g. filter change). */
    scrollResetKey?: string | number;
    rowKey?: (item: unknown, index: number) => string | number;
    /** Narrow single-pane mode: stretch the list edge-to-edge (no max clamp). */
    fullWidth?: boolean;
  }>(),
  {
    icon: undefined,
    rows: undefined,
    rowHeight: 48,
    overscan: 5,
    virtualizationThreshold: 50,
    virtualViewportHeight: undefined,
    scrollResetKey: undefined,
    rowKey: undefined,
    fullWidth: false,
  },
);

const slots = useSlots();
if (props.rows !== undefined && !slots.row) {
  throw new Error('ListPane: the rows prop requires the row slot');
}

const rowsEl = ref<HTMLElement | null>(null);

/**
 * Tailwind `p-2` (0.5rem at the 16px root). Virtualizer options take the
 * gutter as numeric paddingStart/paddingEnd; the template keeps matching
 * `px-2`/`py-2` classes on the non-virtualized branches.
 */
const ROWS_PADDING_PX = 8;

const virtualized = computed(
  () => props.rows !== undefined && props.rows.length > props.virtualizationThreshold,
);

/**
 * Dynamic row measurement (200% zoom wraps rows to variable heights). Rows
 * declare `data-index`; TanStack observes each row and updates positions and
 * total size. Layout-less/hidden environments can report 0 (or non-finite)
 * height: never overwrite a positive cached measurement with that report;
 * only fall back to the estimate (`rowHeight`) when no positive measurement
 * exists, and let a later positive measurement replace the fallback.
 */
function measureRow(
  element: Element,
  entry: ResizeObserverEntry | undefined,
  instance: Virtualizer<HTMLElement, Element, string | number>,
): number {
  const measured = defaultMeasureElement(element, entry, instance);
  if (Number.isFinite(measured) && measured > 0) return measured;
  const index = instance.indexFromElement(element);
  if (index >= 0 && index < instance.options.count) {
    const cached = instance.itemSizeCache.get(instance.options.getItemKey(index));
    if (cached !== undefined && Number.isFinite(cached) && cached > 0) return cached;
  }
  return props.rowHeight;
}

function setRowRef(el: Element | ComponentPublicInstance | null): void {
  const node = el instanceof Element ? el : null;
  if (node && !virtualized.value) return;
  virtualizer.value.measureElement(node);
}

const virtualizerOptions = computed(() => {
  const count = props.rows?.length ?? 0;
  const options = {
    count,
    getScrollElement: () => rowsEl.value,
    estimateSize: () => props.rowHeight,
    measureElement: measureRow,
    overscan: props.overscan,
    enabled: virtualized.value,
    paddingStart: ROWS_PADDING_PX,
    paddingEnd: ROWS_PADDING_PX,
    getItemKey: (index: number) =>
      props.rowKey && props.rows ? props.rowKey(props.rows[index], index) : index,
  };
  if (props.virtualViewportHeight !== undefined) {
    return { ...options, initialRect: { width: 0, height: props.virtualViewportHeight } };
  }
  return options;
});

const virtualizer = useVirtualizer(virtualizerOptions);
const virtualItems = computed(() => {
  if (!virtualized.value) return [];
  const count = props.rows?.length ?? 0;
  return virtualizer.value
    .getVirtualItems()
    .filter((item) => item.index >= 0 && item.index < count);
});
const totalVirtualSize = computed(() =>
  virtualized.value ? virtualizer.value.getTotalSize() : 0,
);

function rowKeyFor(item: unknown, index: number): string | number {
  return props.rowKey ? props.rowKey(item, index) : index;
}

watch(
  () => props.scrollResetKey,
  () => {
    const element = rowsEl.value;
    if (element) element.scrollTop = 0;
    if (virtualized.value) virtualizer.value.scrollToOffset(0);
  },
);
</script>

<template>
  <div
    data-list-pane
    :data-list-pane-full-width="fullWidth ? 'true' : undefined"
    class="flex h-full min-h-0 flex-col border-default bg-default"
    :class="fullWidth ? 'w-full min-w-0 max-w-none' : 'w-full min-w-0 max-w-88'"
  >
    <div
      data-list-pane-header
      class="flex min-h-11 shrink-0 items-center gap-2 border-b border-default px-3"
    >
      <div class="flex min-w-0 flex-1 items-center gap-1.5">
        <slot name="leading" />
        <h2 class="truncate text-sm font-semibold text-highlighted">{{ title }}</h2>
      </div>
      <div v-if="$slots.actions" data-list-pane-actions class="flex shrink-0 items-center gap-1">
        <slot name="actions" />
      </div>
    </div>

    <div v-if="$slots.search" data-list-pane-search class="shrink-0 border-b border-default px-3 py-2">
      <slot name="search" />
    </div>

    <div v-if="$slots.filters" data-list-pane-filters class="shrink-0 border-b border-default px-3 py-2">
      <slot name="filters" />
    </div>

    <div
      ref="rowsEl"
      data-list-pane-rows
      class="min-h-0 min-w-0 flex-1 overflow-y-auto px-2"
    >
      <template v-if="rows !== undefined">
        <div
          v-if="virtualized"
          data-list-pane-virtual
          role="list"
          class="relative w-full"
          :style="{ height: `${totalVirtualSize}px` }"
        >
          <div
            v-for="virtualItem in virtualItems"
            :key="String(virtualItem.key)"
            :ref="setRowRef"
            role="listitem"
            data-list-pane-row
            :data-index="virtualItem.index"
            :aria-setsize="String(rows.length)"
            :aria-posinset="String(virtualItem.index + 1)"
            class="absolute left-0 top-0 grid w-full"
            :style="{
              transform: `translateY(${virtualItem.start}px)`,
              minHeight: `${rowHeight}px`,
            }"
          >
            <slot
              name="row"
              :item="rows[virtualItem.index]"
              :index="virtualItem.index"
              :setsize="rows.length"
              :posinset="virtualItem.index + 1"
            />
          </div>
        </div>
        <div v-else data-list-pane-list role="list" class="flex flex-col py-2">
          <div
            v-for="(item, index) in rows"
            :key="rowKeyFor(item, index)"
            role="listitem"
            data-list-pane-row
            :data-index="index"
            :aria-setsize="String(rows.length)"
            :aria-posinset="String(index + 1)"
            class="grid w-full"
            :style="{ minHeight: `${rowHeight}px` }"
          >
            <slot
              name="row"
              :item="item"
              :index="index"
              :setsize="rows.length"
              :posinset="index + 1"
            />
          </div>
        </div>
      </template>
      <div v-else class="py-2">
        <slot name="rows" />
      </div>
    </div>
  </div>
</template>


