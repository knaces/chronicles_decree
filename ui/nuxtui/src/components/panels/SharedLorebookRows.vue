<script setup lang="ts">
// The lorebooks a chat uses but does not own, in the Lore panel: the one of its
// universe and those attached from the library. They open to read and to switch
// single entries for this chat; they are edited in the library.
import { computed, ref, watch } from 'vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import type { ToRead } from '@/components/library/ReaderDialog.vue';
import { icons } from '@/design/icons';
import { entityDisplayName } from '@/shared/entities';
import { useChatStore, useCollectionsStore } from '@/stores';
import ChatLoreReader from './ChatLoreReader.vue';
import LorebookSwitch from './LorebookSwitch.vue';

const chat = useChatStore();
const collections = useCollectionsStore();

const universeId = computed(() => {
  const id = chat.settings?.values.universe_id;
  return typeof id === 'string' ? id : '';
});
const attached = computed(() => {
  const refs = chat.settings?.values['lorebook.refs'];
  return Array.isArray(refs) ? refs.filter((id): id is string => typeof id === 'string') : [];
});
watch(
  [universeId, () => attached.value.length],
  ([id, count]) => {
    if (id) void collections.ensureLoaded('universes');
    if (count > 0) void collections.ensureLoaded('lorebooks');
  },
  { immediate: true },
);

interface Row {
  id: string;
  name: string;
  entries: number;
  read: ToRead;
}
const rows = computed<Row[]>(() => {
  const entries = collections.universes.find((card) => card.id === universeId.value)?.data?.lorebook?.length ?? 0;
  return [
    ...(entries > 0
      ? [{ id: 'universe', name: 'Lorebook of the universe', entries, read: { kind: 'universe' as const, id: universeId.value } }]
      : []),
    ...attached.value.flatMap((id) => {
      const book = collections.lorebooks?.find((item) => item.id === id);
      return book
        ? [{ id, name: entityDisplayName(book) || id, entries: book.size?.entries ?? 0, read: { kind: 'lorebook' as const, id } }]
        : [];
    }),
  ];
});
const reading = ref<ToRead | null>(null);
</script>

<template>
  <ul
    v-if="rows.length > 0"
    data-shared-lorebooks
    class="m-0 list-none divide-y divide-default rounded-lg border border-default p-0"
  >
    <li v-for="row in rows" :key="row.id" :data-shared-lorebook="row.id" class="flex min-w-0 items-center pe-2">
      <button
        type="button"
        class="touch-target flex w-full min-w-0 cursor-pointer items-center gap-2 px-2 py-1.5 text-left hover:bg-accented/75 focus-visible:outline-2 focus-visible:outline-primary"
        title="Read it and switch its entries for this chat"
        @click="reading = row.read"
      >
        <UIcon :name="icons.book" class="size-4 shrink-0 text-muted" aria-hidden="true" />
        <span class="min-w-0 flex-1 line-clamp-2 wrap-anywhere text-sm text-highlighted">{{ row.name }}</span>
        <span class="shrink-0 text-xs text-muted">{{ row.entries === 1 ? '1 entry' : `${row.entries} entries` }}</span>
        <UIcon :name="icons.chevronRight" class="size-4 shrink-0 text-dimmed" aria-hidden="true" />
      </button>
      <LorebookSwitch v-if="row.id === 'universe'" id="universe" name="the lorebook of the universe" />
    </li>
  </ul>
  <ChatLoreReader v-model="reading" :chat-id="chat.activeChatId ?? ''" />
</template>
