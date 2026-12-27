<script setup lang="ts">
// The lorebook of the chat's universe in the Lore panel: on or off for this
// chat. Its entries are edited in the library.
import { computed, watch } from 'vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import { icons } from '@/design/icons';
import { useChatStore, useCollectionsStore } from '@/stores';
import LorebookSwitch from './LorebookSwitch.vue';

const chat = useChatStore();
const collections = useCollectionsStore();

const universeId = computed(() => {
  const id = chat.settings?.values.universe_id;
  return typeof id === 'string' ? id : '';
});
watch(
  universeId,
  (id) => {
    if (id) void collections.ensureLoaded('universes');
  },
  { immediate: true },
);
const count = computed(
  () => collections.universes.find((card) => card.id === universeId.value)?.data?.lorebook?.length ?? 0,
);
</script>

<template>
  <div
    v-if="count > 0"
    data-universe-lorebook
    class="flex min-w-0 items-center gap-2 rounded-lg border border-default px-2 py-1.5"
  >
    <UIcon :name="icons.book" class="size-4 shrink-0 text-muted" aria-hidden="true" />
    <span class="min-w-0 flex-1 line-clamp-2 wrap-anywhere text-sm text-highlighted">Lorebook of the universe</span>
    <span class="shrink-0 text-xs text-muted">{{ count === 1 ? '1 entry' : `${count} entries` }}</span>
    <LorebookSwitch id="universe" name="the lorebook of the universe" />
  </div>
</template>
