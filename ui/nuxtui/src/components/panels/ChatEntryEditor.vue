<script setup lang="ts">
// Editor of one lorebook entry in the open chat, saved as it is changed. One of
// the universe or the library keeps its original, and only this chat's changes
// are saved. What changes elsewhere meanwhile joins what is typed here.
import { computed, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { useOpenInApp } from '@/app/open-in-app';
import AutoSaveBar from '@/components/container/AutoSaveBar.vue';
import EntryEditor from './EntryEditor.vue';
import TagReaders from './TagReaders.vue';
import StarToggle from './StarToggle.vue';
import { entryFormOutput, entryRecordsDirty, validateEntryForm } from '@/composables/entry-form';
import type { EntryEditorOutput, EntryEditorValue } from '@/composables/entry-form';
import { useLoreRows } from '@/composables/lore-rows';
import type { LoreRow } from '@/composables/lore-rows';
import { useAutoSave } from '@/composables/use-auto-save';
import type { AutoSaveResult } from '@/composables/use-auto-save';
import { useDraftBinding } from '@/composables/use-draft-binding';
import { icons } from '@/design/icons';
import type { ChatLorebookEntry } from '@/contracts/wire.generated';
import { mergeEdits } from '@/shared/merge-edits';
import { useChatLoreStore, useChatStore } from '@/stores';
import { cloneValue } from '@/stores/helpers';

const props = defineProps<{ row: LoreRow }>();
/** Nothing is left of the entry. */
const emit = defineEmits<{ close: [] }>();

const chat = useChatStore();
const lore = useChatLoreStore();
const { rowOf, saveChange, reset, libraryPath } = useLoreRows();
const openInApp = useOpenInApp();

/** The entry as it was opened; `current` follows what is stored. */
const opened = props.row;
const current = computed(() => rowOf(opened.ref));
const row = computed(() => current.value ?? opened);
const inherited = !opened.own;

type Entry = EntryEditorOutput & EntryEditorValue;
const output = (value: { key: string; spec: unknown }): Entry => ({ ...entryFormOutput(value, 'lorebook') });
const valid = (value: Entry): boolean => Object.keys(validateEntryForm(value, 'lorebook')).length === 0;

/** Something not right yet waits; it does not hold up the text. */
function savable(value: Entry, stored: Entry): Entry {
  if (valid(value)) return value;
  const text = { key: value.key || stored.key, spec: { ...stored.spec, description: value.spec.description } };
  return valid(text) ? text : stored;
}

const draft = useDraftBinding<Entry, LoreRow & { revision: number }>({
  kind: 'entry_editor_lorebook',
  target: computed(() => ({ draftId: opened.ref, entityId: opened.ref, creating: false })),
  entity: computed(() =>
    current.value ? { ...current.value, revision: current.value.own?.revision ?? chat.settings?.revision ?? 0 } : null,
  ),
  toValue: output,
  equals: (value, stored) => !entryRecordsDirty(value, stored, 'lorebook'),
  auto: { merge: mergeEdits, savable },
  adopt: (stored) => {
    const entry = stored as ChatLorebookEntry | undefined;
    return entry?.revision ? { value: output(entry), revision: entry.revision } : null;
  },
  save: async (value, expectedRevision) => {
    if (inherited) {
      if (!(await saveChange(row.value, value.spec))) throw { message: 'The change could not be stored.', code: 'save_failed' };
      return { value, revision: chat.settings?.revision ?? 0 };
    }
    const entry = current.value?.own;
    if (!entry) throw { message: 'This entry was deleted.', code: 'missing' };
    const { key, spec } = value;
    const { position, character_id } = entry;
    const updated = await lore.updateEntry(entry.id, { expected_revision: expectedRevision, key, position, character_id, spec });
    if (updated) return { value: output(updated), revision: updated.revision };
    const error = lore.error ?? { message: 'The entry could not be saved.', code: 'error' };
    lore.clearError();
    throw error;
  },
});

const pending = computed(() => {
  const [value, stored] = [draft.value.value, draft.baseline.value];
  if (!value || !stored) return '';
  const next = savable(value, stored);
  return entryRecordsDirty(next, stored, 'lorebook') ? JSON.stringify(next) : '';
});

async function save(): Promise<AutoSaveResult> {
  const before = cloneValue(draft.baseline.value!);
  const sent = cloneValue(savable(draft.value.value!, before));
  const result = await draft.save();
  if (!result.ok) return { error: result.error?.message ?? 'The change could not be stored.' };
  if (result.reason === 'clean') return {};
  return { undo: () => draft.setValue((now) => mergeEdits(sent, before, now)) };
}

const form = ref<HTMLElement | null>(null);
const auto = useAutoSave({ pending: () => pending.value, save, root: () => form.value });

async function toOriginal(): Promise<void> {
  // What is typed is part of what the message of Reset can bring back.
  await auto.flush();
  if (!current.value) return;
  auto.forget();
  draft.discard();
  await reset(current.value);
  if (opened.gone) emit('close');
}
</script>

<template>
  <div ref="form" data-chat-entry-editor class="flex min-h-0 min-w-0 flex-1 flex-col">
    <div class="min-h-0 flex-1 overflow-y-auto p-3">
      <div class="flex min-w-0 max-w-3xl flex-col gap-3">
        <div class="flex min-w-0 items-center gap-2">
          <h2 class="m-0 min-w-0 flex-1 line-clamp-2 wrap-anywhere text-sm font-semibold text-highlighted">
            {{ row.key }}
          </h2>
          <StarToggle v-if="current" :row="current" />
        </div>
        <div v-if="inherited" data-chat-entry-inherited class="flex min-w-0 flex-wrap items-center gap-2 rounded-md bg-elevated p-2 text-xs text-muted">
          <p class="m-0 min-w-0 flex-1 basis-48">
            <template v-if="opened.gone">{{ opened.source.name }} no longer has this entry. This chat keeps it as you changed it.</template>
            <template v-else>Changes count <strong class="font-medium text-default">for this chat only</strong>. {{ opened.source.name }} keeps its own version.</template>
          </p>
          <UButton
            v-if="current?.change"
            data-chat-entry-reset
            :icon="icons.rotateCcw"
            label="Reset"
            :title="opened.gone ? 'Drop this chat\'s version; nothing is left of the entry' : `Use it as ${opened.source.name} has it`"
            size="xs"
            color="neutral"
            variant="outline"
            class="touch-target"
            @click="toOriginal"
          />
          <UButton
            v-if="!opened.gone"
            data-chat-entry-library
            label="Edit in library"
            title="Edit the original, for every chat that uses it"
            size="xs"
            color="neutral"
            variant="link"
            class="touch-target"
            @click="openInApp(libraryPath(opened.source))"
          />
        </div>
        <EntryEditor
          v-if="draft.value.value"
          :value="draft.value.value"
          variant="lorebook"
          embedded
          self-saving
          :unnamed="inherited"
          :of-character="opened.character !== undefined"
          @change="draft.setValue({ ...$event })"
        >
          <template #under-text="{ text }"><TagReaders :text="text" :chat-id="chat.activeChatId ?? ''" /></template>
        </EntryEditor>
      </div>
    </div>
    <AutoSaveBar :auto="auto" :waiting="draft.dirty.value && pending === ''" />
  </div>
</template>
