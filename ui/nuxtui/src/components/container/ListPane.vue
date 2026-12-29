<script setup lang="ts">
// List pane: title + actions/search/filters/rows slots. Owns its internal
// vertical scroll (`rows` region). App code never hand-rolls list scroll.
// Optional `rows` + `row` scoped slot turns the pane into the single
// virtualization owner (@tanstack/vue-virtual): large lists virtualize,
// small lists render a plain accessible list with the same row slot and the
// same minimum row height (`rowHeight`) as virtualized rows. Each row wrapper
// exposes role="listitem" + aria-setsize/aria-posinset; selection and
// filtering stay consumer-owned.
// `columnWidth` lays the rows out as cards, as many side by side as fit (up to
// four); rows that `spansAll` names take a line of their own. The same list then
// serves as a page of cards and as a narrow rail beside an editor.
// Padding contract: `p-2` is 8px (`ROWS_PADDING_PX`). The scroll element keeps
// only the horizontal `px-2` gutter; vertical gutters live inside list content
// so the virtualizer owns them (`paddingStart`/`paddingEnd`), and the plain
// list + `rows` slot wrapper carry the same `py-2` gutter.
import { computed, nextTick, ref, useSlots, watch } from 'vue';
import { useElementSize } from '@vueuse/core';
import type { ComponentPublicInstance } from 'vue';
import { measureElement as defaultMeasureElement, useVirtualizer } from '@tanstack/vue-virtual';
import type { Virtualizer } from '@tanstack/vue-virtual';
import type { IconRef } from '@/design/icons';
import ScrollPane from './ScrollPane.vue';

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
    /** Least width of a card; unset keeps one row under the other. */
    columnWidth?: number;
    spansAll?: (item: unknown) => boolean;
    /** Key of the open row, kept in view when the layout changes. */
    currentKey?: string | number | null;
    /** The rows draw their own card. */
    frameless?: boolean;
    /** Stretch the list to its host width (splitter or narrow single pane). */
    fullWidth?: boolean;
    /** False where the page already names the list: a phone then keeps the room for rows. */
    narrowTitle?: boolean;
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
    columnWidth: undefined,
    spansAll: undefined,
    currentKey: null,
    frameless: false,
    fullWidth: false,
    narrowTitle: true,
  },
);

const slots = useSlots();
if (props.rows !== undefined && !slots.row) {
  throw new Error('ListPane: the rows prop requires the row slot');
}

const rowsPane = ref<InstanceType<typeof ScrollPane> | null>(null);
const rowsEl = computed(() => rowsPane.value?.element ?? null);

/**
 * Tailwind `p-2` (0.5rem at the 16px root). Virtualizer options take the
 * gutter as numeric paddingStart/paddingEnd; the template keeps matching
 * `px-2`/`py-2` classes on the non-virtualized branches.
 */
const ROWS_PADDING_PX = 8;

const MAX_COLUMNS = 4;
const { width: rowsWidth } = useElementSize(rowsEl);
const columns = computed(() => {
  if (!props.columnWidth || !(rowsWidth.value > 0)) return 1;
  const fit = Math.floor(rowsWidth.value / props.columnWidth);
  return Math.min(MAX_COLUMNS, Math.max(1, fit));
});
const gridStyle = computed(() => ({
  gridTemplateColumns: `repeat(${columns.value}, minmax(0, 1fr))`,
}));
const cardClass = computed(() =>
  columns.value > 1 && !props.frameless ? 'rounded-lg border border-default bg-elevated p-1' : '',
);

/** Row indexes of each line on screen: one row, or a line of cards. */
const lines = computed<number[][]>(() => {
  const out: number[][] = [];
  let open: number[] | null = null;
  (props.rows ?? []).forEach((item, index) => {
    const alone = columns.value === 1 || props.spansAll?.(item) === true;
    if (!alone && open && open.length < columns.value) {
      open.push(index);
      return;
    }
    const line = [index];
    out.push(line);
    open = alone ? null : line;
  });
  return out;
});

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
  const count = lines.value.length;
  const options = {
    count,
    getScrollElement: () => rowsEl.value,
    estimateSize: () => props.rowHeight,
    measureElement: measureRow,
    overscan: props.overscan,
    enabled: virtualized.value,
    paddingStart: ROWS_PADDING_PX,
    paddingEnd: ROWS_PADDING_PX,
    getItemKey: (line: number) => {
      const index = lines.value[line]?.[0] ?? line;
      return props.rowKey && props.rows ? props.rowKey(props.rows[index], index) : index;
    },
  };
  if (props.virtualViewportHeight !== undefined) {
    return { ...options, initialRect: { width: 0, height: props.virtualViewportHeight } };
  }
  return options;
});

const virtualizer = useVirtualizer(virtualizerOptions);
const virtualItems = computed(() => {
  if (!virtualized.value) return [];
  const count = lines.value.length;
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

/** Scroll the row with this key into view. */
async function reveal(key: string | number): Promise<void> {
  const index = props.rows?.findIndex((item, at) => rowKeyFor(item, at) === key) ?? -1;
  if (index < 0) return;
  await nextTick();
  if (virtualized.value) {
    virtualizer.value.scrollToIndex(lines.value.findIndex((line) => line.includes(index)));
  } else {
    rowsEl.value?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' });
  }
}

// Another number of columns puts every row elsewhere; stay at the open one.
watch(columns, () => {
  if (props.currentKey !== null) void reveal(props.currentKey);
});

defineExpose({ columns, reveal });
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
      class="flex min-h-9 shrink-0 items-center gap-2 border-b border-default px-3 py-1 md:min-h-11"
      :class="!narrowTitle && 'max-md:sr-only'"
    >
      <div class="flex min-w-0 flex-1 items-center gap-1.5">
        <slot name="leading" />
        <h2 class="line-clamp-2 wrap-anywhere text-sm font-semibold text-highlighted">{{ title }}</h2>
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

    <ScrollPane
      ref="rowsPane"
      data-list-pane-rows
      class="flex-1 px-2"
    >
      <template v-if="rows !== undefined">
        <div
          v-if="virtualized"
          data-list-pane-virtual
          role="list"
          class="relative w-full"
          :style="{ height: `${totalVirtualSize}px` }"
        >
          <template v-if="columns > 1">
            <div
              v-for="virtualItem in virtualItems"
              :key="String(virtualItem.key)"
              :ref="setRowRef"
              role="presentation"
              :data-index="virtualItem.index"
              class="absolute left-0 top-0 grid w-full gap-2 pb-2"
              :style="{ ...gridStyle, transform: `translateY(${virtualItem.start}px)` }"
            >
              <div
                v-for="index in lines[virtualItem.index]"
                :key="rowKeyFor(rows[index], index)"
                role="listitem"
                data-list-pane-row
                :aria-setsize="String(rows.length)"
                :aria-posinset="String(index + 1)"
                class="grid min-w-0"
                :class="props.spansAll?.(rows[index]) ? 'col-span-full' : cardClass"
                :style="{ minHeight: props.spansAll?.(rows[index]) ? undefined : `${rowHeight}px` }"
              >
                <slot
                  name="row"
                  :item="rows[index]"
                  :index="index"
                  :setsize="rows.length"
                  :posinset="index + 1"
                />
              </div>
            </div>
          </template>
          <template v-else>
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
            :class="frameless && 'pb-2'"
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
          </template>
        </div>
        <div
          v-else
          data-list-pane-list
          role="list"
          class="py-2"
          :class="columns > 1 ? 'grid gap-2' : ['flex flex-col', frameless && 'gap-2']"
          :style="columns > 1 ? gridStyle : undefined"
        >
          <div
            v-for="(item, index) in rows"
            :key="rowKeyFor(item, index)"
            role="listitem"
            data-list-pane-row
            :data-index="index"
            :aria-setsize="String(rows.length)"
            :aria-posinset="String(index + 1)"
            class="grid w-full min-w-0"
            :class="columns > 1 && props.spansAll?.(item) ? 'col-span-full' : cardClass"
            :style="{ minHeight: columns > 1 && props.spansAll?.(item) ? undefined : `${rowHeight}px` }"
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
    </ScrollPane>
  </div>
</template>
