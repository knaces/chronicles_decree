<script setup lang="ts">
// Lore entries kept inside a card or a character sheet: a
// NestedList of EntryEditors. Typing goes straight into the owner's draft; the
// owner's Save and Cancel keep or drop it.
import { computed } from 'vue';
import EntryEditor from '@/components/panels/EntryEditor.vue';
import { variantDefaults } from '@/composables/entry-form';
import type { EntryEditorOutput, EntryVariant } from '@/composables/entry-form';
import { duplicateArrayItem, firstLine, uniqueName } from './editor-helpers';
import NestedList from './NestedList.vue';

export interface EmbeddedLoreEntry {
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
    hint?: string;
    emptyText?: string;
    guided?: boolean;
    landed?: { open: readonly number[]; scrollTo: number } | null;
  }>(),
  { title: 'Entries', hint: '', emptyText: 'No entries yet.', guided: false, landed: null },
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

function addEntry(): void {
  const key = uniqueName('Entry', entries.value.map((entry) => entry.key));
  const spec = variantDefaults(props.variant, key);
  if (spec.description.trim().length === 0) spec.description = 'New entry';
  update([...entries.value, { key, position: 0, spec }]);
}

function moveEntry(index: number, direction: 'up' | 'down'): void {
  const next = [...entries.value];
  const target = direction === 'up' ? index - 1 : index + 1;
  [next[index], next[target]] = [next[target]!, next[index]!];
  update(next);
}

function changeEntry(index: number, { key, spec }: EntryEditorOutput): void {
  update(entries.value.map((entry, at) => (at === index ? { ...entry, key, spec } : entry)));
}
</script>

<template>
  <NestedList
    name="embedded-lore"
    noun="entry"
    :list-key="listKey"
    :title="title"
    :hint="hint"
    :empty="emptyText"
    :items="entries"
    :guided="guided"
    :landed="landed"
    :title-of="(entry) => entry.key || 'Unnamed'"
    :summary-of="(entry) => firstLine(text(entry))"
    :text-of="text"
    @add="addEntry"
    @guided="emit('guided')"
    @move="moveEntry"
    @duplicate="(index) => update(duplicateArrayItem(entries, index, 'key'))"
    @remove="(index) => update(entries.filter((_, at) => at !== index))"
  >
    <template #default="{ item: entry, index }">
      <EntryEditor
        :value="{ key: entry.key, spec: entry.spec }"
        :variant="variant"
        embedded
        @change="changeEntry(index, $event)"
      />
    </template>
  </NestedList>
</template>
