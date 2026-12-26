<script setup lang="ts">
// State surface body (chat.state): what the card tracks in this chat, shown
// through the displays the card lists. The person can put the displays in
// another order and open each in its own browser window; such a window is this
// surface with the display named in its context. Every value can be edited in
// place.
import { computed, ref, useId, watch } from 'vue';
import PanelEmpty from '@/components/panels/PanelEmpty.vue';
import StateDisplay from '@/components/panels/StateDisplay.vue';
import { icons } from '@/design/icons';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import UContextMenu from '@nuxt/ui/components/ContextMenu.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import { withValueAt } from '@/components/context/state-view';
import type { StateField, StateSection } from '@/components/context/state-view';
import { useStateDisplays } from '@/composables/state-displays';
import { useDragOrder } from '@/composables/use-drag-order';
import { useChatStore } from '@/stores';
import type { SurfaceContext } from '@/surfaces/types';

const props = defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const chatId = computed(() => props.context?.chatId ?? chat.activeChatId ?? null);
const { sections, reordered, place, resetOrder, isPopped, popOut, focus, dock } = useStateDisplays(
  () => chatId.value,
);
const { draggedId, startDrag, allowDrop, onDragOver, endDrag, drop, dropLine } = useDragOrder(
  () => sections.value.map((section) => section.key),
  place,
);
/** The one display this window is for; the panel shows them all. */
const only = computed(() => props.context?.extra?.display ?? null);
const onlySection = computed(() => sections.value.find((section) => section.key === only.value) ?? null);
const empty = computed(() => (only.value ? onlySection.value === null : sections.value.length === 0));
/** What the person opened or closed; the card decides the rest. */
const toggled = ref<Record<string, boolean>>({});
const contentId = useId();
const saveError = ref<string | null>(null);
/** The reply being written was asked for with the values as they are. */
const locked = computed(() => chat.isGenerating === true);

function load(): void {
  if (chatId.value) void chat.loadExtensions(chatId.value);
}
watch(
  chatId,
  () => {
    toggled.value = {};
    saveError.value = null;
    load();
  },
  { immediate: true },
);

async function save(field: StateField, value: unknown): Promise<void> {
  saveError.value = await chat.setStoredValue(field.record, withValueAt(field.record.value, field.path, value));
}

function isOpen(section: StateSection): boolean {
  return toggled.value[section.key] ?? section.show;
}

function menu(section: StateSection, index: number): DropdownMenuItem[][] {
  const order = sections.value;
  const items: DropdownMenuItem[][] = [
    isPopped(section)
      ? [
          { label: 'Focus its window', icon: icons.popout, onSelect: () => focus(section) },
          { label: 'Dock', icon: icons.panelRightOpen, onSelect: () => dock(section) },
        ]
      : [{ label: 'Pop out', icon: icons.popout, onSelect: () => popOut(section) }],
  ];
  if (order.length > 1) {
    items.push([
      {
        label: 'Move up',
        icon: icons.chevronUp,
        disabled: index === 0,
        onSelect: () => place(section.key, order[index - 1]!.key),
      },
      {
        label: 'Move down',
        icon: icons.chevronDown,
        disabled: index === order.length - 1,
        onSelect: () => place(section.key, order[index + 2]?.key ?? null),
      },
    ]);
  }
  if (reordered.value) {
    items.push([{ label: "Use the card's order", icon: icons.rotateCcw, onSelect: resetOrder }]);
  }
  return items;
}
</script>

<template>
  <div class="flex min-w-0 flex-col gap-4 p-3" data-state-panel>
    <UAlert
      v-if="chat.extensionsError"
      color="error"
      variant="subtle"
      role="alert"
      :title="chat.extensionsError.message"
      :actions="[{ label: 'Retry', color: 'neutral', variant: 'outline', class: 'touch-target', onClick: load }]"
    />
    <UAlert
      v-if="saveError"
      color="error"
      variant="subtle"
      role="alert"
      title="The value was not saved"
      :description="saveError"
      close
      data-state-save-error
      @update:open="saveError = null"
    />
    <USkeleton v-if="empty && chat.extensionsLoading" class="h-16 w-full" aria-label="Loading state" />
    <PanelEmpty
      v-else-if="empty && !chat.extensionsError"
      data-state-empty
      :icon="icons.info"
      :title="only ? 'Nothing here right now' : 'State'"
      :text="
        only
          ? 'The chat has no values for this display at the moment. They show here again once a reply sets them.'
          : 'Nothing is tracked in this chat yet. A card that tracks things, such as health or items, shows them here once a reply changes them.'
      "
    />
    <p v-if="locked && !empty" class="m-0 text-meta text-muted" data-state-locked>
      Values can be edited once the reply is finished.
    </p>

    <StateDisplay v-if="onlySection" :section="onlySection" :disabled="locked" @save="save" />
    <ul v-else-if="!only && !empty" class="m-0 flex min-w-0 list-none flex-col gap-4 p-0" @dragover="allowDrop" @drop.prevent="drop">
      <li
        v-for="(section, index) in sections"
        :key="section.key"
        class="relative min-w-0"
        :class="draggedId === section.key && 'opacity-50'"
        :data-state-section="section.key"
        @dragover="onDragOver($event, index)"
      >
        <div
          v-if="dropLine(section.key)"
          data-state-drop
          class="absolute inset-x-0 h-0.5 rounded-full bg-primary"
          :class="dropLine(section.key) === 'after' ? '-bottom-2' : '-top-2'"
          aria-hidden="true"
        />
        <UContextMenu :items="menu(section, index)">
          <div class="flex min-w-0 items-center gap-1">
            <button
              v-if="sections.length > 1"
              type="button"
              draggable="true"
              tabindex="-1"
              aria-hidden="true"
              data-state-drag
              class="-ms-1 flex shrink-0 cursor-grab items-center self-stretch text-dimmed hover:text-default pointer-coarse:hidden"
              title="Drag to reorder"
              @dragstart="startDrag($event, section.key)"
              @dragend="endDrag"
            >
              <UIcon :name="icons.dragHandle" class="size-4" />
            </button>
            <template v-if="isPopped(section)">
              <div class="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-2 px-1">
                <p class="m-0 flex min-w-0 flex-wrap items-baseline gap-x-2 break-words" data-state-popped>
                  <span class="text-sm font-semibold text-highlighted">{{ section.title }}</span>
                  <span class="text-meta text-muted">Popped out</span>
                </p>
                <span class="flex shrink-0 items-center gap-1">
                  <UButton
                    label="Focus"
                    size="xs"
                    color="neutral"
                    variant="soft"
                    class="touch-target"
                    data-state-focus
                    @click="focus(section)"
                  />
                  <UButton
                    label="Dock"
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    class="touch-target"
                    data-state-dock
                    @click="dock(section)"
                  />
                </span>
              </div>
            </template>
            <template v-else>
              <UButton
                :label="section.title"
                color="neutral"
                variant="ghost"
                size="sm"
                :trailing-icon="icons.chevronDown"
                class="touch-target min-w-0 flex-1 justify-between px-1 text-left text-sm font-semibold"
                :ui="{
                  label: 'whitespace-normal break-words',
                  trailingIcon: isOpen(section) ? 'rotate-180 transition-transform' : 'transition-transform',
                }"
                :aria-expanded="isOpen(section)"
                :aria-controls="`${contentId}-${index}`"
                data-state-toggle
                @click="toggled[section.key] = !isOpen(section)"
              />
              <UTooltip :text="`Pop out ${section.title}`" ignore-non-keyboard-focus>
                <UButton
                  :icon="icons.popout"
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  square
                  class="hit-target shrink-0"
                  :aria-label="`Pop out ${section.title}`"
                  data-state-popout
                  @click="popOut(section)"
                />
              </UTooltip>
            </template>
            <UTooltip :text="`More for ${section.title}`" ignore-non-keyboard-focus>
              <UDropdownMenu :items="menu(section, index)" :content="{ align: 'end' }">
                <UButton
                  :icon="icons.ellipsis"
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  square
                  class="hit-target shrink-0"
                  :aria-label="`More for ${section.title}`"
                  data-state-menu
                />
              </UDropdownMenu>
            </UTooltip>
          </div>
        </UContextMenu>
        <UCollapsible v-if="!isPopped(section)" :id="`${contentId}-${index}`" :open="isOpen(section)" class="min-w-0">
          <template #content>
            <StateDisplay class="pt-2" :section="section" :disabled="locked" @save="save" />
          </template>
        </UCollapsible>
      </li>
    </ul>
  </div>
</template>
