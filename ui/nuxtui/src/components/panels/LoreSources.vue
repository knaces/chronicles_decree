<script setup lang="ts">
// The lorebooks of a chat, by where they come from: its own, that of its
// universe, those attached from the library and those of its characters. The
// first column of the Lorebooks dialog; a line shows its entries beside it.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import CreatorsNotes from '@/components/container/CreatorsNotes.vue';
import FieldHelp from '@/components/container/FieldHelp.vue';
import ListPane from '@/components/container/ListPane.vue';
import { CHAT_SOURCE, onText, useLoreRows } from '@/composables/lore-rows';
import type { LoreRow, LoreSource } from '@/composables/lore-rows';
import { useShippedLorebooks } from '@/composables/shipped-lorebooks';
import { icons } from '@/design/icons';
import { creatorsNotes, entityDisplayName, PICKER_FIELDS } from '@/shared/entities';
import { useChatStore, useCollectionsStore } from '@/stores';
import { ALL_ENTRIES, CHANGED_ENTRIES, entryMatchesSource, REMOVED_ENTRIES } from './lore-helpers';
import AskedTwice from './AskedTwice.vue';
import LorebookSwitch from './LorebookSwitch.vue';

const props = defineProps<{ selected: string }>();
const emit = defineEmits<{ select: [id: string] }>();

const chat = useChatStore();
const collections = useCollectionsStore();
const shipped = useShippedLorebooks();
const { rows, sources, attached, saving, attach, detach } = useLoreRows();

interface Line {
  id: string;
  name: string;
  text: string;
  source?: LoreSource;
}
const listed = (id: string): LoreRow[] => rows.value.filter((row) => entryMatchesSource(row, id));
const count = (id: string): string => (listed(id).length > 0 ? onText(listed(id)) : 'No entries');
const line = (source: LoreSource): Line => ({ id: source.id, name: source.name, text: count(source.id), source });
const ofKind = (kind: LoreSource['kind']): Line[] => sources.value.filter((source) => source.kind === kind).map(line);

const groups = computed(() => {
  const characters = ofKind('character');
  const changed = [
    { id: CHANGED_ENTRIES, name: 'Changed for this chat', text: String(listed(CHANGED_ENTRIES).length) },
    { id: REMOVED_ENTRIES, name: 'Removed from this chat', text: String(listed(REMOVED_ENTRIES).length) },
  ].filter(({ id }) => id === props.selected || listed(id).length > 0);
  return [
    { id: 'all', title: '', empty: '', lines: [{ id: ALL_ENTRIES, name: 'All entries', text: count(ALL_ENTRIES) }] as Line[] },
    { id: 'chat', title: 'This chat', empty: '', lines: [line({ id: CHAT_SOURCE, name: 'Lorebook of this chat', kind: 'chat' })] },
    { id: 'universe', title: 'Universe', empty: 'This chat has no universe.', lines: ofKind('universe') },
    { id: 'attached', title: 'Attached', empty: 'None from your library yet.', lines: ofKind('book') },
    ...(characters.length > 0 ? [{ id: 'characters', title: 'Characters', empty: '', lines: characters }] : []),
    ...(changed.length > 0 ? [{ id: 'changes', title: 'Your changes', empty: '', lines: changed as Line[] }] : []),
  ];
});

const choices = computed(() =>
  shipped.withShipped(
    (collections.lorebooks ?? [])
      .filter((book) => !attached.value.includes(book.id))
      .map((book) => ({ value: book.id, label: entityDisplayName(book) || book.id, description: creatorsNotes(book) })),
  ),
);
function onOpen(open: boolean): void {
  if (!open) return;
  void collections.ensureLoaded('lorebooks');
  shipped.load();
}
async function pick(id: unknown): Promise<void> {
  const book = choices.value.flat().find(({ value }) => value === id);
  const taken = book ? await shipped.take(book.value) : '';
  if (book && taken && (await attach(taken, book.label))) emit('select', taken);
}
</script>

<template>
  <ListPane data-lore-sources title="Lorebooks" full-width>
    <template #actions>
      <FieldHelp
        guide="lorebooks#where-can-lore-come-from"
        label="Lorebooks"
        text="Every chat has a lorebook of its own, for facts that only matter in this story. The chat also uses the lorebooks of its universe, of the characters in the party and those you attach from your library. Whatever you change, switch or remove here counts for this chat only. The switch of a line turns the whole lorebook off, with its starred entries."
      />
    </template>
    <template #rows>
      <div class="px-2 pb-2 empty:hidden"><AskedTwice :chat-id="chat.activeChatId ?? ''" /></div>
      <section v-for="group in groups" :key="group.id" :data-lore-source-group="group.id" class="mb-3 min-w-0">
        <h3 v-if="group.title" class="m-0 px-2 pb-1 text-xs font-medium text-muted">{{ group.title }}</h3>
        <p v-if="group.lines.length === 0" class="m-0 px-2 py-1 text-sm text-dimmed">{{ group.empty }}</p>
        <ul class="m-0 flex min-w-0 list-none flex-col p-0">
          <li
            v-for="item in group.lines"
            :key="item.id"
            :data-lorebook-book="item.id"
            class="flex min-w-0 items-center gap-1 rounded-md pe-1"
            :class="item.id === selected ? 'bg-accented' : 'hover:bg-accented/75'"
          >
            <button
              type="button"
              class="touch-target flex min-w-0 flex-1 cursor-pointer flex-col rounded-md px-2 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-primary"
              :aria-current="item.id === selected ? 'true' : undefined"
              :title="item.name"
              :data-lorebooks-select="item.id"
              @click="emit('select', item.id)"
            >
              <span class="line-clamp-2 wrap-anywhere text-sm text-highlighted">{{ item.name }}</span>
              <span class="text-xs text-muted">{{ item.text }}</span>
            </button>
            <LorebookSwitch
              v-if="item.source?.kind === 'chat' || item.source?.kind === 'universe'"
              :id="item.id"
              :name="item.name"
            />
            <UButton
              v-else-if="item.source?.kind === 'book'"
              :data-lorebooks-detach="item.id"
              :icon="icons.close"
              size="xs"
              square
              color="neutral"
              variant="ghost"
              class="touch-target touch-square"
              :disabled="saving !== ''"
              title="Stop using it in this chat; it stays in your library"
              :aria-label="`Stop using ${item.name} in this chat`"
              @click="detach(item.source)"
            />
          </li>
        </ul>
        <USelectMenu
          v-if="group.id === 'attached'"
          :filter-fields="PICKER_FIELDS"
          data-lorebooks-attach
          model-value=""
          :items="choices"
          value-key="value"
          search-input
          :icon="icons.plus"
          placeholder="Attach a lorebook"
          aria-label="Attach a lorebook from your library"
          size="sm"
          variant="ghost"
          class="touch-target max-w-full"
          :ui="{ content: 'min-w-64' }"
          @update:open="onOpen"
          @update:model-value="pick"
        >
          <template #item-description="{ item }"><CreatorsNotes :text="item.description" /></template>
          <template #empty>No other lorebook in your library.</template>
        </USelectMenu>
      </section>
    </template>
  </ListPane>
</template>
