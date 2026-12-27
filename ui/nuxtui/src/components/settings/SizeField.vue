<script setup lang="ts">
// A size in pixels, or another unit: minus, value, plus, applied with every step. Reset
// shows only while the size differs from the shipped one.
import UButton from '@nuxt/ui/components/Button.vue';
import UInputNumber from '@nuxt/ui/components/InputNumber.vue';
import { icons } from '@/design/icons';
import type { SizeRange } from '@/shared/appearance';

const props = defineProps<{
  label: string;
  range: SizeRange;
  fallback: number;
  unit?: 'px' | '%';
  step?: number;
}>();
const size = defineModel<number>({ required: true });

function set(value: number | null | undefined): void {
  if (typeof value === 'number') size.value = value;
}
</script>

<template>
  <div class="flex items-center gap-1">
    <UInputNumber
      :model-value="size"
      :min="props.range.min"
      :max="props.range.max"
      :step="props.step ?? 1"
      :aria-label="`${props.label} in ${props.unit === '%' ? 'percent' : 'pixels'}`"
      size="sm"
      class="w-26"
      @update:model-value="set"
    />
    <span class="text-xs text-muted" aria-hidden="true">{{ props.unit ?? 'px' }}</span>
    <UButton
      v-if="size !== props.fallback"
      :icon="icons.rotateCcw"
      :aria-label="`Reset ${props.label} to ${props.fallback} ${props.unit ?? 'px'}`"
      :title="`Reset to ${props.fallback} ${props.unit ?? 'px'}`"
      type="button"
      color="neutral"
      variant="ghost"
      size="sm"
      square
      class="touch-target touch-square justify-center"
      data-size-reset
      @click="size = props.fallback"
    />
  </div>
</template>
