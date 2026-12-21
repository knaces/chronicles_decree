<script setup lang="ts">
// Dockable panel region (left/right) over one tab registry: header title = the
// active tab, tab switcher with per-tab context menu (Move to other side /
// Close) and `+` picker of unplaced surfaces, width-measured overflow into a
// "More tabs" menu, drag-slider resize with min/max clamp (min 14rem),
// click-to-collapse affordance, pop-out emission, and a compact placeholder
// tile while the active tab is popped to a browser window. Header, tabs,
// overflow, move, and actions stay visible while popped so users can switch to
// another (non-popped) tab; only the popped active tab's body is hidden/inert
// (kept mounted so state survives). Width/collapsed/active/popped state is
// owned by the parent through props; the body slot content owns its internal
// scroll (the region never scrolls). The drawer variant renders its visible
// title decoratively because the providing USlideover DialogTitle owns the
// accessible name; the resize separator passes the region id via aria-controls
// plus clamped px value/range from the current width and bounds.
// Header composition: with tabs the title is visually hidden (sr-only heading)
// because the tab switcher names the active surface; tab overflow is computed
// from the measured tab-strip width (not a fixed chrome constant). Below
// PANEL_HEADER_COMPACT_WIDTH the header collapses tab action menus, Add, and
// Pop out into the More tabs menu (stable compact action area) while tab
// switches, Collapse, and the overflow menu stay direct. The panel body region
// also renders a footer target outside the scrolling slot; panel surface bodies
// that own a footer (via the shared footer-target controller) pin it there.
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, useId, watch } from 'vue';
import type { ComponentPublicInstance } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import { provideOverlayDialogFooter } from '@/composables/overlay-dialog-footer';
import { icons } from '@/design/icons';
import ContainerHeader from './ContainerHeader.vue';
import PaneResizeHandle from './PaneResizeHandle.vue';
import {
  PANEL_HEADER_COMPACT_WIDTH,
  PANEL_MORE_BUTTON_WIDTH,
  computeTabOverflow,
} from './panel-tabs';
import { clampDimension } from './resize';
import type { PanelSide, SurfaceTab } from './types';

const props = withDefaults(
  defineProps<{
    side: PanelSide;
    tabs?: SurfaceTab[];
    activeId?: string | null;
    width: number;
    collapsed?: boolean;
    popped?: boolean;
    minWidth?: number;
    maxWidth?: number;
    availableTabs?: SurfaceTab[];
    /** Ephemeral overlay-drawer presentation (fills the vendor slideover, no resize slider). */
    drawer?: boolean;
  }>(),
  {
    tabs: () => [],
    activeId: null,
    collapsed: false,
    popped: false,
    minWidth: 224,
    maxWidth: 640,
    availableTabs: () => [],
    drawer: false,
  },
);

const emit = defineEmits<{
  'update:activeId': [id: string];
  'update:width': [width: number];
  'toggle-collapse': [];
  popout: [];
  focus: [];
  dock: [];
  'add-tab': [id: string];
  'close-tab': [id: string];
  'move-tab': [id: string];
}>();

const NUDGE_STEP = 16;
const uid = useId();
const regionId = `${uid}-panel-region`;

const activeTab = computed(() => props.tabs.find((tab) => tab.id === props.activeId) ?? null);
const title = computed(() => activeTab.value?.label ?? 'Panel');
const displayWidth = computed(() => clampDimension(props.width, props.minWidth, props.maxWidth));
const resizeMin = computed(() => props.minWidth);
const resizeMax = computed(() => Math.max(props.minWidth, props.maxWidth));
const collapseIcon = computed(() =>
  props.side === 'left' ? icons.panelLeftClose : icons.panelRightClose,
);
const bodyHidden = computed(() => props.collapsed || props.popped);

// Footer target outside the scrolling slot: surface bodies pin their footer
// here through the shared footer-target controller.
const panelFooter = provideOverlayDialogFooter();
const panelFooterTarget = panelFooter.target;

// --- Measured tab overflow --------------------------------------------------

const regionRef = ref<HTMLElement | null>(null);
const tabsStripRef = ref<HTMLElement | null>(null);
const moreButtonRef = ref<ComponentPublicInstance | null>(null);
const tabElements = new Map<string, HTMLElement>();
const measuredWidths = reactive<Record<string, number>>({});
const measuredPanelWidth = ref(0);
const measuredTabStripWidth = ref(0);
const measuredMoreWidth = ref(0);

function resolveElement(
  target: Element | ComponentPublicInstance | null | undefined,
): HTMLElement | null {
  if (!target) return null;
  if (target instanceof HTMLElement) return target;
  const element = (target as ComponentPublicInstance).$el;
  return element instanceof HTMLElement ? element : null;
}

function elementWidth(target: Element | ComponentPublicInstance | null | undefined): number {
  const element = resolveElement(target);
  if (!element) return 0;
  const rect = element.getBoundingClientRect();
  return Number.isFinite(rect.width) && rect.width > 0 ? rect.width : 0;
}

function assignTabElement(
  id: string,
  target: Element | ComponentPublicInstance | null,
): void {
  const element = resolveElement(target);
  if (element) tabElements.set(id, element);
  else tabElements.delete(id);
}

function measure(): void {
  const width = elementWidth(regionRef.value);
  measuredPanelWidth.value = width > 0 ? width : displayWidth.value;
  measuredTabStripWidth.value = elementWidth(tabsStripRef.value);
  measuredMoreWidth.value = elementWidth(moreButtonRef.value);
  for (const tab of props.tabs) {
    const tabWidth = elementWidth(tabElements.get(tab.id) ?? null);
    if (tabWidth > 0) measuredWidths[tab.id] = tabWidth;
    else if (!(tab.id in measuredWidths)) measuredWidths[tab.id] = 0;
  }
  const currentIds = new Set(props.tabs.map((tab) => tab.id));
  for (const id of Object.keys(measuredWidths)) {
    if (!currentIds.has(id)) delete measuredWidths[id];
  }
}

const compactChrome = computed(
  () => measuredPanelWidth.value > 0 && measuredPanelWidth.value < PANEL_HEADER_COMPACT_WIDTH,
);
const tabWidths = computed(() => props.tabs.map((tab) => measuredWidths[tab.id] ?? 0));
const visibleCount = computed(() => {
  if (props.tabs.length === 0) return 0;
  const moreWidth =
    measuredMoreWidth.value > 0 ? measuredMoreWidth.value : PANEL_MORE_BUTTON_WIDTH;
  return computeTabOverflow(tabWidths.value, measuredTabStripWidth.value, moreWidth);
});
const visibleTabs = computed(() => props.tabs.slice(0, visibleCount.value));
const overflowTabs = computed(() => props.tabs.slice(visibleCount.value));

const tabContextItems = (tab: SurfaceTab): DropdownMenuItem[] => [
  { label: 'Move to other side', onSelect: () => emit('move-tab', tab.id) },
  { label: 'Close', onSelect: () => emit('close-tab', tab.id) },
];

const moreMenuItems = computed<DropdownMenuItem[]>(() => {
  const listed = compactChrome.value ? props.tabs : overflowTabs.value;
  const items: DropdownMenuItem[] = listed.map((tab) => ({
    label: tab.label,
    icon: tab.icon,
    onSelect: () => emit('update:activeId', tab.id),
    children: tabContextItems(tab),
  }));
  if (compactChrome.value) {
    const actions: DropdownMenuItem[] = props.availableTabs.map((tab) => ({
      label: `Add ${tab.label}`,
      icon: tab.icon,
      onSelect: () => emit('add-tab', tab.id),
    }));
    actions.push({ label: 'Pop out', icon: icons.popout, onSelect: () => emit('popout') });
    if (actions.length > 0) items.push({ type: 'separator' }, ...actions);
  }
  return items;
});

const showMoreMenu = computed(
  () => props.tabs.length > 0 && (overflowTabs.value.length > 0 || compactChrome.value),
);
const showDirectAdd = computed(
  () => props.availableTabs.length > 0 && (!compactChrome.value || props.tabs.length === 0),
);

const addTabMenuItems = computed<DropdownMenuItem[]>(() =>
  props.availableTabs.map((tab) => ({
    label: tab.label,
    icon: tab.icon,
    onSelect: () => emit('add-tab', tab.id),
  })),
);

let resizeObserver: ResizeObserver | null = null;

async function scheduleMeasure(): Promise<void> {
  await nextTick();
  measure();
}

watch(
  () => props.tabs.map((tab) => tab.id).join('|'),
  () => void scheduleMeasure(),
);

watch(
  () => displayWidth.value,
  () => void scheduleMeasure(),
);

watch(compactChrome, () => void scheduleMeasure());

watch(
  () => props.availableTabs.map((tab) => tab.id).join('|'),
  () => void scheduleMeasure(),
);

watch(
  () => props.collapsed,
  () => void scheduleMeasure(),
);

onMounted(() => {
  measure();
  if (typeof ResizeObserver !== 'undefined' && regionRef.value) {
    resizeObserver = new ResizeObserver(() => measure());
    resizeObserver.observe(regionRef.value);
  }
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  resizeObserver = null;
});

// --- Drag / keyboard resize -------------------------------------------------

let dragStartWidth = 0;
let lastEmittedWidth = 0;

function clampForSide(delta: number) {
  const raw = props.side === 'left' ? dragStartWidth + delta : dragStartWidth - delta;
  return clampDimension(Math.round(raw), props.minWidth, props.maxWidth);
}

function onDragStart() {
  dragStartWidth = displayWidth.value;
  lastEmittedWidth = dragStartWidth;
}

function onDragMove(delta: number) {
  const next = clampForSide(delta);
  if (next !== lastEmittedWidth) {
    lastEmittedWidth = next;
    emit('update:width', next);
  }
}

function onNudge(direction: -1 | 1, accept?: () => void) {
  const step = props.side === 'left' ? direction * NUDGE_STEP : -direction * NUDGE_STEP;
  const next = clampDimension(Math.round(displayWidth.value + step), props.minWidth, props.maxWidth);
  if (next === displayWidth.value) return;
  emit('update:width', next);
  accept?.();
}
</script>

<template>
  <aside
    :id="regionId"
    ref="regionRef"
    data-panel-region
    :data-side="side"
    :data-collapsed="collapsed ? 'true' : 'false'"
    :data-popped="popped ? 'true' : 'false'"
    :data-panel-chrome="compactChrome ? 'compact' : 'full'"
    :aria-hidden="collapsed ? 'true' : undefined"
    class="relative flex min-h-0 shrink-0 flex-col border-default"
    :class="[
      drawer ? 'h-full w-full min-w-0 bg-default' : side === 'left' ? 'border-r' : 'border-l',
      drawer ? '' : collapsed ? 'w-0 overflow-hidden' : 'bg-default',
    ]"
    :style="drawer || collapsed ? undefined : { width: `${displayWidth}px` }"
  >
    <ContainerHeader
      v-if="!collapsed"
      variant="panel"
      :title="title"
      :title-decorative="drawer"
      :title-hidden="tabs.length > 0"
      :closable="false"
      :allow-popout="!compactChrome"
      @popout="emit('popout')"
    >
      <template #actions>
        <div class="flex min-w-0 flex-1 items-center gap-1">
          <div
            ref="tabsStripRef"
            data-panel-tabs
            class="flex min-w-0 flex-1 items-center gap-1 overflow-hidden"
          >
            <div
              v-for="tab in visibleTabs"
              :key="tab.id"
              :ref="(el) => assignTabElement(tab.id, el)"
              :data-panel-tab-id="tab.id"
              class="flex shrink-0 items-center gap-0.5"
            >
              <UButton
                :label="tab.label"
                :icon="tab.icon"
                color="neutral"
                :variant="tab.id === activeId ? 'soft' : 'ghost'"
                size="xs"
                class="hit-target min-h-8 shrink-0"
                :aria-pressed="tab.id === activeId ? 'true' : 'false'"
                :aria-current="tab.id === activeId ? 'page' : undefined"
                @click="emit('update:activeId', tab.id)"
              />
              <UDropdownMenu v-if="!compactChrome" :items="tabContextItems(tab)">
                <UButton
                  :icon="icons.ellipsis"
                  color="neutral"
                  variant="ghost"
                  square
                  size="xs"
                  class="hit-target size-8 shrink-0"
                  :aria-label="`Tab actions: ${tab.label}`"
                  data-tab-menu
                />
              </UDropdownMenu>
            </div>

            <UDropdownMenu v-if="showMoreMenu" :items="moreMenuItems">
              <UButton
                ref="moreButtonRef"
                :icon="icons.ellipsis"
                color="neutral"
                variant="ghost"
                square
                class="hit-target size-8 shrink-0"
                aria-label="More tabs"
                data-panel-more
              />
            </UDropdownMenu>
          </div>

          <UDropdownMenu v-if="showDirectAdd" :items="addTabMenuItems">
            <UButton
              :icon="icons.plus"
              color="neutral"
              variant="ghost"
              square
              class="hit-target size-8 shrink-0"
              aria-label="Add panel tab"
              data-panel-add-tab
            />
          </UDropdownMenu>

          <UTooltip :text="drawer ? 'Close panel' : 'Collapse panel'" ignore-non-keyboard-focus>
            <UButton
              :icon="drawer ? icons.close : collapseIcon"
              color="neutral"
              variant="ghost"
              square
              class="hit-target size-8 shrink-0"
              :aria-label="drawer ? 'Close panel' : 'Collapse panel'"
              @click="emit('toggle-collapse')"
            />
          </UTooltip>
        </div>
      </template>
    </ContainerHeader>

    <div
      v-if="!collapsed && popped"
      data-panel-popped
      class="flex w-full flex-1 flex-col items-center justify-center gap-2 p-3 text-center"
    >
      <UIcon v-if="activeTab?.icon" :name="activeTab.icon" aria-hidden="true" class="size-5 text-muted" />
      <span class="truncate text-sm font-medium text-highlighted">{{ title }}</span>
      <span class="text-meta text-muted">Popped out</span>
      <div class="flex flex-wrap items-center gap-1">
        <UButton
          color="neutral"
          variant="soft"
          size="sm"
          label="Focus"
          class="min-h-11"
          data-panel-focus
          @click="emit('focus')"
        />
        <UButton
          color="neutral"
          variant="ghost"
          size="sm"
          label="Dock"
          class="min-h-11"
          data-panel-dock
          @click="emit('dock')"
        />
      </div>
    </div>

    <div
      v-show="!bodyHidden"
      data-panel-body-region
      :hidden="bodyHidden"
      :aria-hidden="bodyHidden ? 'true' : undefined"
      :inert="bodyHidden ? true : undefined"
      class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <slot />
      <div ref="panelFooterTarget" data-panel-footer-target class="shrink-0" />
    </div>

    <PaneResizeHandle
      v-if="!collapsed && !drawer"
      :label="side === 'left' ? 'Resize left panel' : 'Resize right panel'"
      orientation="vertical"
      :controls="regionId"
      :value-now="displayWidth"
      :value-min="resizeMin"
      :value-max="resizeMax"
      class="absolute inset-y-0 z-10 w-3"
      :class="side === 'left' ? '-right-1.5' : '-left-1.5'"
      @start="onDragStart"
      @move="onDragMove"
      @nudge="onNudge"
    />
  </aside>
</template>
