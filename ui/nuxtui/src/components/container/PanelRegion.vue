<script setup lang="ts">
// Content and tab assignment for a dockable panel. The workspace owns its width and resize behavior.
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useResizeObserver } from '@vueuse/core';
import UButton from '@nuxt/ui/components/Button.vue';
import UContextMenu from '@nuxt/ui/components/ContextMenu.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import USeparator from '@nuxt/ui/components/Separator.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import { provideOverlayDialogFooter } from '@/composables/overlay-dialog-footer';
import { icons } from '@/design/icons';
import ContainerHeader from './ContainerHeader.vue';
import { draggedTab, endTabDrag, startTabDrag, tabLabelsFit, tabsFit } from './panel-tabs';
import type { PanelSide, PanelTabChoice, SurfaceTab } from './types';

const props = withDefaults(
  defineProps<{
    side: PanelSide;
    tabs?: SurfaceTab[];
    activeId?: string | null;
    collapsed?: boolean;
    popped?: boolean;
    /** Every tab this side can show, for the + menu. */
    choices?: PanelTabChoice[];
    /** New chats start with a layout the user kept. */
    ownDefault?: boolean;
    /** Ephemeral overlay-drawer presentation (fills the vendor slideover, no resize slider). */
    drawer?: boolean;
  }>(),
  {
    tabs: () => [],
    activeId: null,
    collapsed: false,
    popped: false,
    choices: () => [],
    ownDefault: false,
    drawer: false,
  },
);

const emit = defineEmits<{
  'update:activeId': [id: string];
  'toggle-collapse': [];
  popout: [id: string];
  'reset-layout': [];
  'keep-layout': [];
  'forget-layout': [];
  focus: [];
  dock: [];
  'add-tab': [id: string];
  'close-tab': [id: string];
  /** Show the tab as a window over the chat. */
  'float-tab': [id: string];
  /** Close every tab here and leave the side open. */
  'close-all': [];
  'move-tab': [id: string];
  /** A dragged tab was dropped here, in front of `before` (null: at the end). */
  'drop-tab': [id: string, before: string | null];
}>();


const activeTab = computed(() => props.tabs.find((tab) => tab.id === props.activeId) ?? null);
const title = computed(() => activeTab.value?.label ?? (props.side === 'left' ? 'Left panel' : 'Right panel'));
const collapseIcon = computed(() =>
  props.side === 'left' ? icons.panelLeftClose : icons.panelRightClose,
);
const bodyHidden = computed(() => props.collapsed || props.popped);

// Footer target outside the scrolling slot: surface bodies pin their footer
// here through the shared footer-target controller.
const panelFooter = provideOverlayDialogFooter();
const panelFooterTarget = panelFooter.target;

// --- Tab strip --------------------------------------------------------------
// The header is the same at every width: only the strip adapts. When the
// labels do not fit, the other tabs show as icons with a tooltip; then the
// close button goes (the menu beside the tabs has it too), and the strip
// scrolls if even that is too much.

const strip = ref<HTMLElement | null>(null);
/** Unused room between the tabs and the actions. */
const spacer = ref<HTMLElement | null>(null);
/** Last width of each tab with its label, without the close button; an icon-only tab keeps its old one. */
const labelWidths = new Map<string, number>();
const showLabels = ref(true);
const showClose = ref(true);
let closeWidth = 0;

function fitTabs(): void {
  const root = strip.value;
  if (!root) return;
  const width = (element: Element | null) => element?.getBoundingClientRect().width ?? 0;
  for (const element of root.querySelectorAll<HTMLElement>('[data-panel-tab-id]')) {
    if (element.dataset.labelled !== 'true') continue;
    labelWidths.set(
      element.dataset.panelTabId ?? '',
      width(element) - width(element.querySelector('[data-tab-close]')),
    );
  }
  const room = width(root) + width(spacer.value);
  closeWidth = width(root.querySelector('[data-tab-close]')) || closeWidth;
  const labels = tabLabelsFit(props.tabs.map((tab) => labelWidths.get(tab.id) ?? 0), room - closeWidth);
  if (labels !== showLabels.value) {
    showLabels.value = labels;
    showClose.value = true;
    // The strip can stay as wide as before, which no observer reports.
    void nextTick(fitTabs);
    return;
  }
  const shown = [...root.querySelectorAll('[data-panel-tab-id]')].map(width);
  showClose.value = room <= 0 || tabsFit(shown, room - (showClose.value ? 0 : closeWidth));
}

function labelShown(tab: SurfaceTab): boolean {
  return showLabels.value || tab.id === props.activeId || !tab.icon;
}

function showActiveTab(): void {
  strip.value
    ?.querySelector('[aria-current="page"]')
    ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}

onMounted(fitTabs);
useResizeObserver([strip, spacer], fitTabs);
watch(
  () => [props.activeId, ...props.tabs.map((tab) => tab.id)].join('|'),
  async () => {
    // A new tab is measured with its label once, then the strip settles.
    if (props.tabs.some((tab) => !labelWidths.has(tab.id))) showLabels.value = true;
    await nextTick();
    fitTabs();
    await nextTick();
    showActiveTab();
  },
);

// --- Menus ------------------------------------------------------------------

const otherSide = computed(() => (props.side === 'left' ? 'right' : 'left'));

const addTabItems = computed<DropdownMenuItem[][]>(() => [
  props.choices.map((tab) => {
    const here = props.tabs.some((open) => open.id === tab.id);
    return {
      label: tab.label,
      icon: tab.icon,
      ...(here
        ? { description: 'Open here' }
        : tab.elsewhere
          ? { description: `Moves here from ${tab.elsewhere === 'window' ? 'its window' : `the ${otherSide.value}`}` }
          : {}),
      onSelect: () => emit('add-tab', tab.id),
    };
  }),
  [
    { label: 'Close all tabs here', icon: icons.close, disabled: props.tabs.length === 0, onSelect: () => emit('close-all') },
    { label: 'Use this layout for new chats', icon: icons.check, onSelect: () => emit('keep-layout') },
    { label: 'Reset to default', icon: icons.rotateCcw, onSelect: () => emit('reset-layout') },
    ...(props.ownDefault
      ? [{ label: 'Forget my default layout', icon: icons.trash, onSelect: () => emit('forget-layout') }]
      : []),
  ],
]);

function tabItems(tab: SurfaceTab): DropdownMenuItem[] {
  const at = props.tabs.findIndex((other) => other.id === tab.id);
  return [
    {
      label: 'Move left',
      icon: icons.chevronLeft,
      disabled: at <= 0,
      onSelect: () => emit('drop-tab', tab.id, props.tabs[at - 1]?.id ?? null),
    },
    {
      label: 'Move right',
      icon: icons.chevronRight,
      disabled: at >= props.tabs.length - 1,
      onSelect: () => emit('drop-tab', tab.id, props.tabs[at + 2]?.id ?? null),
    },
    {
      label: 'Move to other side',
      icon: props.side === 'left' ? icons.panelRightOpen : icons.panelLeftOpen,
      onSelect: () => emit('move-tab', tab.id),
    },
    // Disabled, not left out: a window can close while the menu is open, and the entries must stay put.
    ...(props.drawer
      ? []
      : [
          {
            label: 'Float over the chat',
            icon: icons.float,
            disabled: props.popped && tab.id === props.activeId,
            onSelect: () => emit('float-tab', tab.id),
          },
        ]),
    { label: 'Pop out', icon: icons.popout, onSelect: () => emit('popout', tab.id) },
    { label: 'Close', icon: icons.close, onSelect: () => emit('close-tab', tab.id) },
  ];
}

/** What an empty side offers: the tabs that are not open anywhere. */
const unopened = computed(() => props.choices.filter((tab) => !tab.elsewhere));

// --- Drag and drop ----------------------------------------------------------

/** Tab a drop goes in front of; null is the end, undefined is no drop here. */
const dropBefore = ref<string | null | undefined>(undefined);
const bodyDropActive = ref(false);
/** The body takes a tab from the other side; tabs of this side drop on the strip. */
const bodyTakesDrop = computed(
  () => draggedTab.value !== null && !props.tabs.some((tab) => tab.id === draggedTab.value),
);

function onStripDragOver(event: DragEvent): void {
  if (draggedTab.value === null) return;
  event.preventDefault();
  const under = [...(strip.value?.querySelectorAll<HTMLElement>('[data-panel-tab-id]') ?? [])].find(
    (element) => {
      const box = element.getBoundingClientRect();
      return event.clientX < box.left + box.width / 2;
    },
  );
  dropBefore.value = under?.dataset.panelTabId ?? null;
}

function dropTab(before: string | null): void {
  const id = draggedTab.value;
  dropBefore.value = undefined;
  bodyDropActive.value = false;
  if (id !== null && id !== before) emit('drop-tab', id, before);
}

defineExpose({ footerTarget: panelFooterTarget });
</script>

<template>
  <aside
    data-panel-region
    :data-side="side"
    :data-collapsed="collapsed ? 'true' : 'false'"
    :data-popped="popped ? 'true' : 'false'"
    :aria-hidden="collapsed ? 'true' : undefined"
    class="@container relative flex min-h-0 min-w-0 flex-1 flex-col border-default"
    :class="[
      drawer ? 'h-full w-full min-w-0 bg-default' : side === 'left' ? 'border-r' : 'border-l',
      drawer ? '' : collapsed ? 'overflow-hidden' : 'bg-default',
    ]"
  >
    <ContainerHeader
      v-if="!collapsed"
      variant="panel"
      :title="title"
      :title-decorative="drawer"
      title-hidden
      :closable="false"
      :allow-popout="false"
    >
      <template #actions>
        <div class="flex min-w-0 flex-1 items-center gap-1">
          <!-- An opening drawer focuses this button; a tooltip there would take the first Escape. -->
          <UTooltip text="Collapse panel" :disabled="drawer" ignore-non-keyboard-focus>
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
          <USeparator orientation="vertical" class="h-5" />

          <div
            ref="strip"
            data-panel-tabs
            class="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]"
            @dragover="onStripDragOver"
            @dragleave="dropBefore = undefined"
            @drop.prevent="dropTab(dropBefore ?? null)"
          >
            <UContextMenu v-for="tab in tabs" :key="tab.id" :items="tabItems(tab)">
              <div
                class="flex shrink-0 items-center rounded-md"
                :class="[
                  tab.id === activeId ? 'bg-elevated' : 'hover:bg-elevated/50',
                  draggedTab === tab.id && 'opacity-50',
                  dropBefore === tab.id && 'shadow-[-3px_0_0_var(--ui-primary)]',
                ]"
                :draggable="!drawer"
                :data-panel-tab-id="tab.id"
                :data-labelled="labelShown(tab) ? 'true' : 'false'"
                @dragstart="startTabDrag($event, tab.id)"
                @dragend="endTabDrag"
              >
                <UTooltip :text="tab.label" :disabled="labelShown(tab)">
                  <UButton
                    :label="labelShown(tab) ? tab.label : undefined"
                    :icon="tab.icon"
                    :color="tab.id === activeId ? 'primary' : 'neutral'"
                    variant="link"
                    size="xs"
                    class="hit-target min-h-8 shrink-0"
                    :aria-label="tab.label"
                    :aria-pressed="tab.id === activeId ? 'true' : 'false'"
                    :aria-current="tab.id === activeId ? 'page' : undefined"
                    @click="emit('update:activeId', tab.id)"
                  />
                </UTooltip>
                <UButton
                  v-if="tab.id === activeId && showClose"
                  :icon="icons.close"
                  color="neutral"
                  variant="ghost"
                  square
                  size="xs"
                  class="hit-target shrink-0"
                  :aria-label="`Close ${tab.label}`"
                  :title="`Close ${tab.label}`"
                  data-tab-close
                  @click="emit('close-tab', tab.id)"
                />
              </div>
            </UContextMenu>
            <span
              v-if="dropBefore === null"
              aria-hidden="true"
              class="h-6 w-[3px] shrink-0 rounded-full bg-primary"
              data-drop-end
            />
          </div>

          <UDropdownMenu :items="addTabItems" :content="{ align: 'end' }">
            <UButton
              :icon="icons.plus"
              color="neutral"
              variant="ghost"
              square
              class="hit-target size-8 shrink-0"
              aria-label="Add a tab"
              title="Add a tab"
              data-panel-add-tab
            />
          </UDropdownMenu>

          <span ref="spacer" class="min-w-0 flex-1" aria-hidden="true" />

          <template v-if="activeTab">
            <!-- Where the tabs need the room, it is in the menu beside it only. -->
            <UTooltip :text="`Pop out ${activeTab.label}`" ignore-non-keyboard-focus>
              <UButton
                :icon="icons.popout"
                color="neutral"
                variant="ghost"
                square
                class="hit-target size-8 shrink-0 @max-md:hidden"
                :aria-label="`Pop out ${activeTab.label}`"
                data-panel-popout
                @click="emit('popout', activeTab.id)"
              />
            </UTooltip>
            <UTooltip :text="`More for ${activeTab.label}`" ignore-non-keyboard-focus>
              <UDropdownMenu :items="tabItems(activeTab)" :content="{ align: 'end' }">
                <UButton
                  :icon="icons.ellipsis"
                  color="neutral"
                  variant="ghost"
                  square
                  class="hit-target size-8 shrink-0"
                  :aria-label="`More for ${activeTab.label}`"
                  :title="`More for ${activeTab.label}`"
                  data-tab-menu
                />
              </UDropdownMenu>
            </UTooltip>
          </template>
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
          class="touch-target"
          data-panel-focus
          @click="emit('focus')"
        />
        <UButton
          color="neutral"
          variant="ghost"
          size="sm"
          label="Dock"
          class="touch-target"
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
      class="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <div
        v-if="bodyTakesDrop"
        data-panel-drop
        class="absolute inset-2 z-20 flex items-center justify-center rounded-lg border-2 border-dashed border-primary text-sm font-medium text-highlighted"
        :class="bodyDropActive ? 'bg-primary/20' : 'bg-default/80'"
        @dragover.prevent="bodyDropActive = true"
        @dragleave="bodyDropActive = false"
        @drop.prevent="dropTab(null)"
      >
        Drop the tab here
      </div>
      <div v-if="tabs.length === 0" data-panel-empty class="flex flex-col gap-3 overflow-y-auto p-4">
        <p class="m-0 text-sm text-muted">Nothing is open on this side. Pick what to show here, or drag a tab over.</p>
        <div class="flex flex-wrap gap-2">
          <UButton
            v-for="tab in unopened"
            :key="tab.id"
            :label="tab.label"
            :icon="tab.icon"
            color="neutral"
            variant="soft"
            size="sm"
            :data-panel-empty-add="tab.id"
            @click="emit('add-tab', tab.id)"
          />
        </div>
      </div>
      <slot />
      <div ref="panelFooterTarget" data-panel-footer-target class="shrink-0" />
    </div>

  </aside>
</template>
