<script setup lang="ts">
// Tags in use as one menu with search: a list keeps what carries every picked one.
// A group of tags is one entry under its name.
// The user chooses in TagMenuDialog which tags it offers.
import { computed, ref, watch } from 'vue';
import { useMediaQuery } from '@vueuse/core';
import UButton from '@nuxt/ui/components/Button.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import { menuTag, tagKey, tagOffered } from '@/shared/tag-menu';
import { useUiStateStore } from '@/stores';
import type { TagCount } from './library-helpers';
import TagMenuDialog from './TagMenuDialog.vue';

const props = defineProps<{ tags: readonly TagCount[] }>();
const model = defineModel<string[]>({ required: true });

const uiState = useUiStateStore();
const menu = computed(() => uiState.prefs.tagMenu);
const counts = computed(() => new Map(props.tags.map(({ tag, count }) => [tag, count])));
const offered = computed(() => [...counts.value.keys()].filter((tag) => tagOffered(menu.value, tag)));
// A tag picked before it joined a group stands for that group now.
const picked = computed({
  get: () => [...new Set(model.value.map((tag) => menuTag(menu.value, tag)))],
  set: (tags) => (model.value = tags),
});
// A group that is undone or renamed is picked no longer: nothing would carry its old name.
watch(
  () => menu.value.groups,
  (now, before) => {
    const gone = before.filter(({ name }) => !now.some((group) => group.name === name) && !counts.value.has(name));
    if (gone.some(({ name }) => model.value.includes(name))) {
      model.value = model.value.filter((tag) => !gone.some(({ name }) => name === tag));
    }
  },
);
const choosing = ref(false);

const open = ref(false);
// On a phone the keyboard would cover the list before anyone wants to type.
const touch = useMediaQuery('(pointer: coarse)');
// Picked tags come first, as they were when the menu opened, so none moves away under a finger.
const first = ref<string[]>([]);
const items = computed(() => [
  ...first.value,
  ...offered.value.filter((tag) => !first.value.includes(tag)),
]);
// Picked elsewhere, or carried by nothing any more: it must stay to be unpicked.
const all = computed(() => [
  ...items.value,
  ...picked.value.filter((tag) => !items.value.includes(tag)),
].map((tag) => ({
  label: tag,
  value: tag,
  count: counts.value.get(tag) ?? 0,
  // Search finds a group by its tags too.
  covers: menu.value.groups.find(({ name }) => tagKey(name) === tagKey(tag))?.tags.join(', ') ?? '',
})));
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
    value-key="value"
    :filter-fields="['label', 'covers']"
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
    <template #item-trailing="{ item }">
      <span data-tag-filter-count class="text-xs text-muted tabular-nums">{{ item.count }}</span>
    </template>
    <template #empty="{ searchTerm }">{{ searchTerm ? 'No tag matches.' : 'No tags chosen for this menu.' }}</template>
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
          data-tag-filter-choose
          label="Choose tags..."
          title="Choose which tags this menu offers"
          size="sm"
          color="neutral"
          variant="ghost"
          class="touch-target"
          @click="open = false; choosing = true"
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
  <TagMenuDialog v-model:open="choosing" />
</template>
