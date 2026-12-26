<script setup lang="ts">
// Tags in use as chips to press: a list keeps what carries every picked one.
import { computed, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UToggleGroup from '@nuxt/ui/components/ToggleGroup.vue';

const props = withDefaults(
  defineProps<{
    tags: readonly string[];
    /** Tags shown before "All tags" is pressed; picked ones always show. */
    folded?: number;
  }>(),
  { folded: 12 },
);
const picked = defineModel<string[]>({ required: true });

const open = ref(false);
// A picked tag that nothing carries any more must stay to be unpicked.
const all = computed(() => [
  ...props.tags,
  ...picked.value.filter((tag) => !props.tags.includes(tag)),
]);
const folds = computed(() => all.value.length > props.folded + 1);
const items = computed(() =>
  all.value
    .filter((tag, i) => !folds.value || open.value || i < props.folded || picked.value.includes(tag))
    .map((tag) => ({ label: tag, value: tag, 'data-filter-tag': tag })),
);
</script>

<template>
  <div v-if="all.length > 0" data-tag-filter class="flex min-w-0 flex-wrap items-center gap-1">
    <UToggleGroup
      v-model="picked"
      type="multiple"
      :items="items"
      aria-label="Filter by tags"
      size="xs"
      variant="outline"
      active-variant="solid"
      class="flex min-w-0 flex-wrap"
      :ui="{ item: 'touch-target max-w-full', label: 'whitespace-normal wrap-anywhere text-clip' }"
    />
    <UButton
      v-if="folds"
      data-tag-filter-toggle
      :label="open ? 'Fewer tags' : `All ${all.length} tags`"
      :aria-expanded="open"
      size="xs"
      color="neutral"
      variant="link"
      class="touch-target"
      @click="open = !open"
    />
  </div>
</template>
