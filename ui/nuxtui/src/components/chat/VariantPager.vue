<script setup lang="ts">
// The one control for flipping through versions: replies, greetings, and the
// greetings of a chat that is about to start. `more` offers a new version where
// the last one ends; extra actions go in the slot.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { icons } from '@/design/icons';

const props = defineProps<{
  index: number;
  total: number;
  /** What is flipped through, such as "variant" or "greeting". */
  noun: string;
  busy?: boolean;
  more?: boolean;
}>();
const emit = defineEmits<{ step: [delta: -1 | 1] }>();

const atEnd = computed(() => props.index >= props.total - 1);
const nextLabel = computed(() =>
  props.more && atEnd.value ? `Write a new ${props.noun}` : `Next ${props.noun}`,
);
</script>

<template>
  <div
    class="flex flex-wrap items-center gap-1 text-muted max-md:gap-3"
    role="group"
    :aria-label="`${props.noun.charAt(0).toUpperCase()}${props.noun.slice(1)}s`"
    data-variant-pager
  >
    <UButton
      :icon="icons.chevronLeft"
      size="xs"
      color="neutral"
      variant="ghost"
      square
      class="hit-target size-7 justify-center"
      :aria-label="`Previous ${props.noun}`"
      :title="`Previous ${props.noun}`"
      data-focus-field="variant-prev"
      :disabled="props.index <= 0 || props.busy"
      @click="emit('step', -1)"
    />
    <span class="text-meta tabular-nums">{{ props.index + 1 }} / {{ props.total }}</span>
    <UButton
      :icon="icons.chevronRight"
      size="xs"
      color="neutral"
      variant="ghost"
      square
      class="hit-target size-7 justify-center"
      :aria-label="nextLabel"
      :title="nextLabel"
      data-focus-field="variant-next"
      :disabled="(atEnd && !props.more) || props.busy"
      @click="emit('step', 1)"
    />
    <slot />
  </div>
</template>
