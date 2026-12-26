<script setup lang="ts">
// The handle that moves an item of a list: drag it, press Up or Down on it, or
// press it for a menu that does the same without dragging. A list of one has none.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue';
import type { DragOrder, OrderStep } from '@/composables/use-drag-order';
import { icons } from '@/design/icons';

const props = defineProps<{
  order: DragOrder;
  id: string;
  /** What is moved, in words: "scenario 2". */
  label: string;
  disabled?: boolean;
}>();

const STEPS: Array<{ step: OrderStep; label: string; icon: string }> = [
  { step: 'up', label: 'Move up', icon: icons.chevronUp },
  { step: 'down', label: 'Move down', icon: icons.chevronDown },
  { step: 'first', label: 'Move to the top', icon: icons.chevronsUp },
  { step: 'last', label: 'Move to the end', icon: icons.chevronsDown },
];
const items = computed<DropdownMenuItem[]>(() =>
  STEPS.map(({ step, ...item }) => ({
    ...item,
    disabled: !props.order.canMove(props.id, step),
    onSelect: () => void props.order.move(props.id, step),
  })),
);

/** Before the menu, which would open on Down. */
function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  event.stopPropagation();
  if (!props.disabled) void props.order.move(props.id, event.key === 'ArrowUp' ? 'up' : 'down');
}
</script>

<template>
  <span v-if="props.order.ids().length > 1" class="flex shrink-0" @keydown.capture="onKeydown">
    <UDropdownMenu :items="items" :disabled="props.disabled" :content="{ align: 'start' }">
      <UButton
        data-drag-grip
        :icon="icons.dragHandle"
        size="xs"
        color="neutral"
        variant="ghost"
        square
        class="hit-target cursor-grab touch-none text-muted"
        :aria-label="`Move ${props.label}`"
        title="Drag to move, or press for more"
        :disabled="props.disabled"
        @click.stop
        @pointerdown="props.order.start($event, props.id)"
      />
    </UDropdownMenu>
  </span>
</template>
