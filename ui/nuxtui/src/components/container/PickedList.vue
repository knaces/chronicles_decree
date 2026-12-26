<script setup lang="ts">
// What was picked in a menu above it, in the order it applies: drag to reorder,
// press a name to read it. The menu adds; the cross takes out.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import DragGrip from './DragGrip.vue';
import PeekPopover from './PeekPopover.vue';
import { placeBefore, useDragOrder } from '@/composables/use-drag-order';
import { icons } from '@/design/icons';

export interface PickedItem {
  value: string;
  label: string;
  text?: string;
}

const props = defineProps<{ items: readonly PickedItem[]; label: string; disabled?: boolean }>();
const picked = defineModel<string[]>({ required: true });

const rows = computed(() =>
  picked.value.map((id) => props.items.find((item) => item.value === id) ?? { value: id, label: id }),
);
const order = useDragOrder(
  () => picked.value,
  (id, beforeId) => (picked.value = placeBefore(picked.value, id, beforeId)),
);
</script>

<template>
  <ol v-if="rows.length > 0" data-picked-list :aria-label="props.label" class="mt-2 mb-0 flex list-none flex-col gap-0.5 p-0 text-sm">
    <li v-for="row in rows" :key="row.value" v-bind="order.item(row.value)" class="flex min-w-0 items-center gap-1">
      <DragGrip :id="row.value" :order="order" :label="row.label" :disabled="props.disabled" />
      <div class="min-w-0 flex-1"><PeekPopover :name="row.label" :text="row.text ?? ''" /></div>
      <UButton
        :icon="icons.close"
        :aria-label="`Remove ${row.label}`"
        title="Remove"
        size="xs"
        color="neutral"
        variant="ghost"
        square
        class="hit-target shrink-0"
        :disabled="props.disabled"
        @click="picked = picked.filter((id) => id !== row.value)"
      />
    </li>
  </ol>
</template>
