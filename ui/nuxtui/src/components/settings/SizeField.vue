<script setup lang="ts">
// A text size in pixels: minus, value, plus, applied with every step. Reset
// shows only while the size differs from the shipped one.
import UButton from '@nuxt/ui/components/Button.vue';
import UInputNumber from '@nuxt/ui/components/InputNumber.vue';
import { icons } from '@/design/icons';
import type { SizeRange } from '@/shared/appearance';

const props = defineProps<{
  label: string;
  range: SizeRange;
  fallback: number;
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
      :aria-label="`${props.label} in pixels`"
      size="sm"
      class="w-26"
      @update:model-value="set"
    />
    <span class="text-xs text-muted" aria-hidden="true">px</span>
    <UButton
      v-if="size !== props.fallback"
      :icon="icons.rotateCcw"
      :aria-label="`Reset ${props.label} to ${props.fallback} px`"
      :title="`Reset to ${props.fallback} px`"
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
