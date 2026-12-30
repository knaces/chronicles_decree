<script setup lang="ts">
// Lore entries kept inside a card or a character sheet: a
// NestedList of EntryEditors. Typing goes straight into the owner's draft; the
// owner's Save and Cancel keep or drop it.
import { computed } from 'vue';
import EntryEditor from '@/components/panels/EntryEditor.vue';
import TagReaders from '@/components/panels/TagReaders.vue';
import { variantDefaults } from '@/composables/entry-form';
import type { EntryEditorOutput, EntryVariant } from '@/composables/entry-form';
import { duplicateArrayItem, firstLine, moveArrayItem, uniqueName } from './editor-helpers';
import LoreTrigger from './LoreTrigger.vue';
import NestedList from './NestedList.vue';

export interface EmbeddedLoreEntry {
  id?: string;
  key: string;
  position: number;
  spec: unknown;
  [extra: string]: unknown;
}

const props = withDefaults(
  defineProps<{
    modelValue: readonly EmbeddedLoreEntry[];
    variant: EntryVariant;
    /** Tells lists of one form apart. */
    listKey: string;
    title?: string;
    help?: string;
    emptyText?: string;
    guided?: boolean;
    /** Chats know these entries by id, so a renamed one keeps its first name as id. */
    ids?: boolean;
    /** The entries are about one character, which can keep some to itself. */
    ofCharacter?: boolean;
    /** Rules of the same card, which may read what an entry asks for. */
    cardRegex?: unknown;
    landed?: { open: readonly number[]; scrollTo: number } | null;
  }>(),
  { title: 'Entries', help: '', emptyText: 'No entries yet.', guided: false, ids: false, ofCharacter: false, landed: null },
);
const emit = defineEmits<{ 'update:modelValue': [entries: EmbeddedLoreEntry[]]; guided: [] }>();

const entries = computed(() => props.modelValue);

function text(entry: EmbeddedLoreEntry): string {
  const spec = entry.spec as { description?: unknown } | null;
  return typeof spec?.description === 'string' ? spec.description : '';
}

/** Order on the list is the order of the positions. */
function update(next: readonly EmbeddedLoreEntry[]): void {
  emit('update:modelValue', next.map((entry, position) => ({ ...entry, position })));
}

/** An empty id says that the entry was never saved, so its first name is still open. */
function asNew(entry: EmbeddedLoreEntry): EmbeddedLoreEntry {
  return props.ids ? { ...entry, id: '' } : entry;
}

function duplicate(index: number): void {
  update(duplicateArrayItem(entries.value, index, 'key').map((entry, at) => (at === index + 1 ? asNew(entry) : entry)));
}

function addEntry(): void {
  const key = uniqueName('Entry', entries.value.map((entry) => entry.key));
  const spec = variantDefaults(props.variant);
  if (spec.description.trim().length === 0) spec.description = 'New entry';
  update([...entries.value, asNew({ key, position: 0, spec })]);
}

function changeEntry(index: number, { key, spec }: EntryEditorOutput): void {
  update(
    entries.value.map((entry, at) => {
      if (at !== index) return entry;
      const id = props.ids && key !== entry.key ? { id: entry.id ?? entry.key } : {};
      return { ...entry, ...id, key, spec };
    }),
  );
}
</script>

<template>
  <NestedList
    name="embedded-lore"
    noun="entry"
    :list-key="listKey"
    :title="title"
    :help="help"
    :empty="emptyText"
    :items="entries"
    :guided="guided"
    :landed="landed"
    :title-of="(entry) => entry.key || 'Unnamed'"
    :summary-of="(entry) => firstLine(text(entry))"
    :text-of="text"
    @add="addEntry"
    @guided="emit('guided')"
    @move="(from, to) => update(moveArrayItem(entries, from, to))"
    @duplicate="duplicate"
    @remove="(index) => update(entries.filter((_, at) => at !== index))"
  >
    <template #status="{ item: entry }">
      <LoreTrigger :spec="entry.spec" :variant="variant" />
    </template>
    <template #default="{ item: entry, index }">
      <EntryEditor
        :value="{ key: entry.key, spec: entry.spec }"
        :variant="variant"
        :of-character="ofCharacter"
        embedded
        @change="changeEntry(index, $event)"
      >
        <template #under-text="{ text: shown }"><TagReaders :text="shown" :card-regex="cardRegex ?? null" /></template>
      </EntryEditor>
    </template>
  </NestedList>
</template>
