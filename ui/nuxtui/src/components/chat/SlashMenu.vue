<script setup lang="ts">
// Shared slash-command + quick-reply palette. Rendered through a controlled
// vendor popover anchored to either the composer textarea (caret menu) or the
// commands trigger button; selection/active index are owned by ChatComposer so
// the caret menu keeps textarea focus and textarea-driven keyboard navigation.
// Items are vendor buttons; no hand-rolled listbox/listbox roles.
import { computed, ref, watchPostEffect } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import UPopover from '@nuxt/ui/components/Popover.vue';
import { shortcutBlocked } from '@/app/hotkeys';
import { icons } from '@/design/icons';
import type { SlashMenuItem } from './commands';

const props = withDefaults(
  defineProps<{
    open: boolean;
    items: SlashMenuItem[];
    activeIndex?: number;
    listId?: string;
    label?: string;
    reference?: Element | null;
    side?: 'top' | 'bottom' | 'left' | 'right';
    align?: 'start' | 'center' | 'end';
    autoFocus?: boolean;
  }>(),
  {
    activeIndex: 0,
    listId: undefined,
    label: 'Commands and quick replies',
    reference: null,
    side: 'top',
    align: 'start',
    autoFocus: false,
  },
);

const emit = defineEmits<{
  select: [item: SlashMenuItem];
  hover: [index: number];
  'update:open': [open: boolean];
}>();

const visible = computed(() => props.open && props.items.length > 0);
const activeId = computed(() => props.items[props.activeIndex]?.id ?? null);
const menu = ref<HTMLElement>();
watchPostEffect(() => {
  if (!visible.value || !activeId.value) return;
  menu.value?.querySelector<HTMLElement>('[aria-current="true"]')
    ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
});

const content = computed(() => ({
  side: props.side,
  align: props.align,
  sideOffset: 4,
  collisionPadding: 8,
  onOpenAutoFocus: props.autoFocus
    ? undefined
    : (event: Event) => {
        // Keep focus in the composer textarea while the caret menu is open.
        event.preventDefault();
      },
}));

function onOpen(open: boolean): void {
  emit('update:open', open);
}

function onEscape(): void {
  emit('update:open', false);
}

function onContentKeydown(event: KeyboardEvent): void {
  if (!visible.value) return;
  if (shortcutBlocked(event, 'Escape')) {
    // Reka's popover DismissableLayer ignores IME/modifier Escape flags; keep
    // those passes from dismissing the menu while leaving unrelated keys alone.
    if (!event.defaultPrevented && (event.key === 'Escape' || event.key === 'Esc')) {
      event.stopPropagation();
    }
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  onEscape();
}

function select(item: SlashMenuItem): void {
  emit('select', item);
}

function hover(index: number): void {
  emit('hover', index);
}
</script>

<template>
  <UPopover
    :open="visible"
    :reference="props.reference ?? undefined"
    :content="content"
    :ui="{ content: 'flex max-h-(--reka-popover-content-available-height)' }"
    @update:open="onOpen"
  >
    <template #content>
      <div
        ref="menu"
        :id="props.listId"
        class="flex min-h-0 overflow-y-auto overscroll-contain w-72 max-w-[min(22rem,80vw)] flex-col gap-0.5 p-1"
        data-slash-menu
        :data-slash-menu-active="activeId ?? undefined"
        role="group"
        :aria-label="props.label"
        @mousedown.prevent
        @keydown="onContentKeydown"
      >
        <span v-if="!autoFocus" class="sr-only" role="status" aria-atomic="true">
          {{ items[activeIndex]?.label }}, {{ activeIndex + 1 }} of {{ items.length }}
        </span>
        <UButton
          v-for="(item, index) in props.items"
          :key="item.id"
          type="button"
          :color="index === props.activeIndex ? 'primary' : 'neutral'"
          :variant="index === props.activeIndex ? 'soft' : 'ghost'"
          size="sm"
          class="w-full shrink-0 justify-start whitespace-normal text-left touch-target"
          :aria-label="`${item.label}, ${item.kind === 'command' ? 'command' : 'quick reply'}: ${item.detail}`"
          :aria-current="index === props.activeIndex ? 'true' : undefined"
          :data-slash-item="item.id"
          @mouseenter="hover(index)"
          @click="select(item)"
        >
          <span class="flex min-w-0 flex-1 flex-col items-start gap-0.5 py-0.5 text-left">
            <span class="flex min-w-0 items-center gap-1.5">
              <UIcon
                :name="item.kind === 'command' ? icons.command : icons.messageSquare"
                class="size-3.5 shrink-0 text-muted"
                aria-hidden="true"
              />
              <span class="truncate font-mono text-sm font-medium text-highlighted">{{ item.label }}</span>
              <span class="text-meta uppercase tracking-wide text-muted">
                {{ item.kind === 'command' ? 'command' : 'quick reply' }}
              </span>
              <UIcon
                v-if="index === props.activeIndex"
                :name="icons.check"
                class="ms-auto size-3.5 shrink-0 text-primary"
                aria-hidden="true"
              />
            </span>
            <span class="w-full truncate text-meta text-muted">{{ item.detail }}</span>
          </span>
        </UButton>
      </div>
    </template>
  </UPopover>
</template>
