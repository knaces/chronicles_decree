<script setup lang="ts">
// Embedded lore entry list shared by the Universe lorebook tab, cast row
// entries, and Character extra entries. Each row renders the frozen
// EntryEditor; Save emits the normalized `{key, spec}` merged back into the
// owning draft value (the EditorShell Save persists the whole entity) and
// Cancel remounts the row from the current draft value.
import { computed, ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import EntryEditor from '@/components/panels/EntryEditor.vue';
import { icons } from '@/design/icons';
import { variantDefaults } from '@/composables/entry-form';
import type { EntryEditorOutput, EntryVariant } from '@/composables/entry-form';
import { uniqueName } from './editor-helpers';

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
    dataPrefix: string;
    addLabel?: string;
    emptyText?: string;
  }>(),
  {
    addLabel: 'Add entry',
    emptyText: 'No entries yet.',
  },
);

const emit = defineEmits<{ 'update:modelValue': [entries: EmbeddedLoreEntry[]] }>();

const DEFAULT_DESCRIPTION = 'New entry';

const openStates = ref<boolean[]>([]);
const editorNonces = ref<number[]>([]);

watch(
  () => props.modelValue.length,
  (length) => {
    if (openStates.value.length !== length) {
      const next = openStates.value.slice(0, length);
      while (next.length < length) next.push(false);
      openStates.value = next;
    }
    if (editorNonces.value.length !== length) {
      const next = editorNonces.value.slice(0, length);
      while (next.length < length) next.push(0);
      editorNonces.value = next;
    }
  },
  { immediate: true },
);

const entries = computed(() => props.modelValue);

function preview(entry: EmbeddedLoreEntry): string {
  const spec = entry.spec && typeof entry.spec === 'object' && !Array.isArray(entry.spec)
    ? (entry.spec as Record<string, unknown>)
    : null;
  const description = typeof spec?.description === 'string' ? spec.description.trim() : '';
  return description.length > 0 ? description : 'No description';
}

function isOpen(index: number): boolean {
  return openStates.value[index] === true;
}

function toggle(index: number): void {
  const next = [...openStates.value];
  next[index] = !next[index];
  openStates.value = next;
}

function isFirst(index: number): boolean {
  return index <= 0;
}

function isLast(index: number): boolean {
  return index >= entries.value.length - 1;
}

function nextPosition(): number {
  let max = -1;
  for (const entry of entries.value) {
    const position = Number(entry.position);
    if (Number.isInteger(position) && position > max) max = position;
  }
  return max + 1;
}

function uniqueKey(): string {
  return uniqueName('Entry', entries.value.map((entry) => entry.key));
}

function addEntry(): void {
  const key = uniqueKey();
  const spec = variantDefaults(props.variant, key);
  if (spec.description.trim().length === 0) spec.description = DEFAULT_DESCRIPTION;
  const next = [
    ...entries.value.map((entry) => ({ ...entry })),
    { key, position: nextPosition(), spec },
  ];
  openStates.value = [...openStates.value, true];
  editorNonces.value = [...editorNonces.value, 0];
  emit('update:modelValue', next);
}

function removeEntry(index: number): void {
  if (index < 0 || index >= entries.value.length) return;
  const next = entries.value.filter((_, current) => current !== index).map((entry) => ({ ...entry }));
  openStates.value = openStates.value.filter((_, current) => current !== index);
  editorNonces.value = editorNonces.value.filter((_, current) => current !== index);
  emit('update:modelValue', next);
}

function moveEntry(index: number, direction: 'up' | 'down'): void {
  const target = direction === 'up' ? index - 1 : index + 1;
  if (target < 0 || target >= entries.value.length) return;
  const swapped = entries.value.map((entry) => ({ ...entry }));
  const moved = swapped[index]!;
  swapped[index] = swapped[target]!;
  swapped[target] = moved;
  const next = swapped.map((entry, position) => ({ ...entry, position }));
  const open = [...openStates.value];
  const openMoved = open[index];
  open[index] = open[target];
  open[target] = openMoved;
  openStates.value = open;
  emit('update:modelValue', next);
}

function handleSave(index: number, output: EntryEditorOutput): void {
  const current = entries.value[index];
  if (!current) return;
  const next = entries.value.map((entry) => ({ ...entry }));
  next[index] = {
    ...current,
    key: output.key,
    position: current.position,
    spec: output.spec,
  };
  emit('update:modelValue', next);
}

function handleCancel(index: number): void {
  // EntryEditor keeps local uncommitted typing; remount from the draft value.
  const nextNonces = [...editorNonces.value];
  nextNonces[index] = (nextNonces[index] ?? 0) + 1;
  editorNonces.value = nextNonces;
  const nextOpen = [...openStates.value];
  nextOpen[index] = false;
  openStates.value = nextOpen;
}

function rowKey(index: number): string {
  return `${index}:${editorNonces.value[index] ?? 0}`;
}
</script>

<template>
  <div
    data-embedded-lore-entries
    :data-embedded-lore-prefix="dataPrefix"
    class="flex min-w-0 flex-col gap-3"
  >
    <div class="flex flex-wrap items-center justify-between gap-2">
      <p v-if="entries.length === 0" data-embedded-lore-empty class="text-sm text-muted">
        {{ emptyText }}
      </p>
      <span v-else class="text-xs text-muted">{{ entries.length }} entries</span>
      <UButton
        data-embedded-lore-add
        :data-embedded-lore-add-prefix="dataPrefix"
        :icon="icons.plus"
        :label="addLabel"
        size="sm"
        color="neutral"
        variant="outline"
        @click="addEntry"
       class="min-h-11 min-w-11"/>
    </div>

    <div class="flex min-w-0 flex-col gap-2">
      <div
        v-for="(entry, index) in entries"
        :key="`${entry.key}:${index}`"
        data-embedded-lore-row
        :data-embedded-lore-key="entry.key"
        :data-embedded-lore-prefix="dataPrefix"
        class="flex min-w-0 flex-col gap-2 rounded-md border border-default p-3"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <UButton
            data-embedded-lore-toggle
            :icon="isOpen(index) ? icons.chevronDown : icons.chevronRight"
            :label="`${entry.key || 'Entry'} - ${preview(entry)}`"
            :aria-expanded="isOpen(index)"
            color="neutral"
            variant="ghost"
            size="sm"
            class="min-h-11 min-w-0 flex-1 justify-start text-left"
            @click="toggle(index)"
          />
          <div class="flex shrink-0 items-center gap-1">
            <UButton
              data-embedded-lore-move-up
              :icon="icons.chevronUp"
              :aria-label="`Move entry ${entry.key} up`"
              size="xs"
              color="neutral"
              variant="ghost"
              square
              :disabled="isFirst(index)"
              @click="moveEntry(index, 'up')"
             class="min-h-11 min-w-11"/>
            <UButton
              data-embedded-lore-move-down
              :icon="icons.chevronDown"
              :aria-label="`Move entry ${entry.key} down`"
              size="xs"
              color="neutral"
              variant="ghost"
              square
              :disabled="isLast(index)"
              @click="moveEntry(index, 'down')"
             class="min-h-11 min-w-11"/>
            <UButton
              data-embedded-lore-remove
              :icon="icons.trash"
              :aria-label="`Remove entry ${entry.key}`"
              size="xs"
              color="error"
              variant="ghost"
              square
              @click="removeEntry(index)"
             class="min-h-11 min-w-11"/>
          </div>
        </div>

        <div v-show="isOpen(index)" data-embedded-lore-editor class="min-w-0">
          <EntryEditor
            :key="rowKey(index)"
            :value="{ key: entry.key, spec: entry.spec }"
            :variant="variant"
            @save="handleSave(index, $event)"
            @cancel="handleCancel(index)"
          />
        </div>
      </div>
    </div>
  </div>
</template>
