<script setup lang="ts">
// `chat.lore` Lorebook: the one lorebook every chat has, also while it is empty,
// and beside it those the chat takes from its universe and from the library. Each
// line opens its entries in place of the panel's sections (ChatLorebookView).
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import CreatorsNotes from '@/components/container/CreatorsNotes.vue';
import FieldHelp from '@/components/container/FieldHelp.vue';
import { CHAT_SOURCE, onText, UNIVERSE_SOURCE, useLoreRows } from '@/composables/lore-rows';
import { icons } from '@/design/icons';
import { creatorsNotes, entityDisplayName, PICKER_FIELDS } from '@/shared/entities';
import { useChatLoreStore, useCollectionsStore } from '@/stores';
import { bookSizeText } from './lore-helpers';
import LorebookSwitch from './LorebookSwitch.vue';

withDefaults(defineProps<{ locked?: boolean }>(), { locked: false });
const emit = defineEmits<{ open: [filter: string]; add: [] }>();

const lore = useChatLoreStore();
const collections = useCollectionsStore();
const { rows, sources, attached, saving, attach, detach } = useLoreRows();

const ownText = computed(() =>
  lore.size ? bookSizeText(lore.size.entries, lore.size.tokens) : bookSizeText(lore.entries.length, 0).split(',')[0]!,
);
const lines = computed(() => [
  { id: CHAT_SOURCE, name: 'Lorebook of this chat', from: '', text: ownText.value },
  ...sources.value.map((source) => ({
    ...source,
    from: source.id === UNIVERSE_SOURCE ? 'From the universe' : 'From your library',
    text: onText(rows.value.filter((row) => row.source.id === source.id)),
  })),
]);

const choices = computed(() =>
  (collections.lorebooks ?? [])
    .filter((book) => !attached.value.includes(book.id))
    .map((book) => ({ value: book.id, label: entityDisplayName(book) || book.id, description: creatorsNotes(book) })),
);
function pick(id: unknown): void {
  const book = choices.value.find(({ value }) => value === id);
  if (book) void attach(book.value, book.label);
}
</script>

<template>
  <section data-lorebooks-section class="flex min-w-0 flex-col gap-2" aria-labelledby="lore-books-heading">
    <div class="flex min-h-7 items-center gap-1.5">
      <h2 id="lore-books-heading" class="m-0 text-sm font-semibold text-highlighted">Lorebook</h2>
      <FieldHelp
        label="Lorebook"
        text="Every chat has a lorebook of its own, for facts that only matter in this story. The chat also uses the lorebook of its universe and those you attach from your library. Whatever you change, switch or remove here counts for this chat only. The switch of a line turns the whole lorebook off, with its starred entries."
      />
      <UButton
        data-lorebooks-new-entry
        :icon="icons.plus"
        label="Add entry"
        size="xs"
        color="neutral"
        variant="outline"
        class="touch-target ms-auto"
        :disabled="locked"
        @click="emit('add')"
      />
    </div>
    <ul data-lorebooks-books class="m-0 list-none divide-y divide-default rounded-lg border border-default p-0">
      <li v-for="line in lines" :key="line.id" :data-lorebook-book="line.id" class="flex min-w-0 items-center gap-1 pe-2">
        <button
          type="button"
          class="touch-target flex w-full min-w-0 cursor-pointer items-center gap-2 px-2 py-1.5 text-left hover:bg-accented/75 focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60"
          :disabled="locked"
          :title="locked ? 'Finish editing the starred entry first' : line.name"
          :data-lorebooks-select="line.id"
          @click="emit('open', line.id)"
        >
          <UIcon :name="line.id === UNIVERSE_SOURCE ? icons.globe : icons.book" class="size-4 shrink-0 text-muted" aria-hidden="true" />
          <span class="flex min-w-0 flex-1 flex-col">
            <span class="line-clamp-2 wrap-anywhere text-sm text-highlighted">{{ line.name }}</span>
            <span v-if="line.from" class="text-xs text-muted">{{ line.from }}</span>
          </span>
          <span class="shrink-0 text-xs text-muted">{{ line.text }}</span>
          <UIcon :name="icons.chevronRight" class="size-4 shrink-0 text-dimmed" aria-hidden="true" />
        </button>
        <LorebookSwitch v-if="!line.from || line.id === UNIVERSE_SOURCE" :id="line.id" :name="line.name" />
        <UButton
          v-else
          :data-lorebooks-detach="line.id"
          :icon="icons.close"
          size="xs"
          square
          color="neutral"
          variant="ghost"
          class="touch-target touch-square"
          :disabled="saving !== ''"
          title="Stop using it in this chat; it stays in your library"
          :aria-label="`Stop using ${line.name} in this chat`"
          @click="detach(line)"
        />
      </li>
    </ul>
    <USelectMenu
      :filter-fields="PICKER_FIELDS"
      data-lorebooks-attach
      :model-value="undefined"
      :items="choices"
      value-key="value"
      search-input
      :icon="icons.plus"
      placeholder="Attach a lorebook from your library"
      aria-label="Attach a lorebook from your library"
      size="sm"
      variant="ghost"
      class="self-start"
      :disabled="saving !== ''"
      :ui="{ content: 'min-w-64' }"
      @update:open="$event && void collections.ensureLoaded('lorebooks')"
      @update:model-value="pick"
    >
      <template #item-description="{ item }"><CreatorsNotes :text="item.description" /></template>
      <template #empty>No other lorebook in your library.</template>
    </USelectMenu>
  </section>
</template>
