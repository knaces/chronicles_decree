<script setup lang="ts">
// Tags in use as one menu with search: a list keeps what carries every picked one.
import { computed, ref } from 'vue';
import { useMediaQuery } from '@vueuse/core';
import UButton from '@nuxt/ui/components/Button.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';

const props = defineProps<{ tags: readonly string[] }>();
const picked = defineModel<string[]>({ required: true });

const open = ref(false);
// On a phone the keyboard would cover the list before anyone wants to type.
const touch = useMediaQuery('(pointer: coarse)');
// Picked tags come first, as they were when the menu opened, so none moves away under a finger.
const first = ref<string[]>([]);
const items = computed(() => [
  ...first.value,
  ...props.tags.filter((tag) => !first.value.includes(tag)),
]);
// Picked elsewhere, or carried by nothing any more: it must stay to be unpicked.
const all = computed(() => [
  ...items.value,
  ...picked.value.filter((tag) => !items.value.includes(tag)),
]);
const label = computed(() => {
  if (picked.value.length === 0) return 'Tags';
  return picked.value.length === 1 ? picked.value[0] : `${picked.value.length} tags`;
});

function onOpen(now: boolean): void {
  if (now) first.value = [...picked.value];
}
</script>

<template>
  <USelectMenu
    v-if="tags.length > 0 || picked.length > 0"
    v-model="picked"
    v-model:open="open"
    data-tag-filter
    multiple
    clear
    :items="all"
    :search-input="{ placeholder: `Search ${all.length} tags`, autofocus: !touch }"
    :reset-search-term-on-select="false"
    :highlight="picked.length > 0"
    aria-label="Filter by tags"
    :title="picked.length > 0 ? `Shown: what has all of ${picked.join(', ')}` : 'Show only what has the tags you pick'"
    class="touch-target min-w-0 max-w-56 flex-1 basis-32"
    :ui="{ content: 'min-w-56 max-h-[min(26rem,var(--reka-combobox-content-available-height))]', trailingClear: 'hit-target' }"
    @update:open="onOpen"
  >
    <span class="truncate" :class="picked.length === 0 && 'text-muted'" data-tag-filter-label>{{ label }}</span>
    <template #content-bottom>
      <div class="flex shrink-0 items-center justify-between gap-2 border-t border-default p-1">
        <UButton
          data-tag-filter-clear
          label="Clear"
          size="sm"
          color="neutral"
          variant="ghost"
          class="touch-target"
          :disabled="picked.length === 0"
          @click="picked = []"
        />
        <UButton
          data-tag-filter-done
          label="Done"
          size="sm"
          color="neutral"
          variant="soft"
          class="touch-target"
          @click="open = false"
        />
      </div>
    </template>
  </USelectMenu>
</template>
