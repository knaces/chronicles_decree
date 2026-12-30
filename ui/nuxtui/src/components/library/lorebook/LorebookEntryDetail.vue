<script setup lang="ts">
// Lorebook entry detail host: wraps the frozen EntryEditor (`lorebook`
// variant) with the shared drafts store. Baseline/value are the `{key, spec}`
// pair; save calls `library.updateLorebookEntry` with per-entry
// `expected_revision` CAS; 409 surfaces inline Reload/Overwrite and keeps the
// editor open; Cancel discards the draft and returns to list selection.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import EntryEditor from '@/components/panels/EntryEditor.vue';
import TagReaders from '@/components/panels/TagReaders.vue';
import { useDraftsStore, useLibraryStore } from '@/stores';
import type { DraftState } from '@/stores';
import { provideDraftKey } from '@/composables/use-unfinished-text';
import { entryRecordsDirty } from '@/composables/entry-form';
import type { EntryEditorOutput } from '@/composables/entry-form';
import type { EntryRecord } from '@/contracts/wire.generated';
import {
  adoptEntryRecord,
  draftEchoFromEntry,
  draftValueFromEntry,
  entryDraftKey,
  entryLabel,
} from './lorebook-helpers';
import type { EntryDraftValue } from './lorebook-helpers';

const props = defineProps<{
  bookId: string;
  entry: EntryRecord;
}>();

const emit = defineEmits<{ cancel: [] }>();

const library = useLibraryStore();
const drafts = useDraftsStore();

const key = computed(() => entryDraftKey(props.entry.id));
provideDraftKey(key);
const draftState = computed<DraftState<EntryDraftValue> | undefined>(
  () => drafts.drafts[key.value] as DraftState<EntryDraftValue> | undefined,
);
const draftValue = computed<{ key: string; spec: unknown }>(() => {
  const value = draftState.value?.value ?? draftValueFromEntry(props.entry);
  return { key: value.key, spec: value.spec };
});
const draftDirty = computed(() => drafts.isDirty(key.value));
const draftSaving = computed(() => draftState.value?.saving ?? false);
const draftError = computed(() => draftState.value?.error ?? null);
const draftConflict = computed(() => draftState.value?.conflict ?? null);
const draftStale = computed(() => draftState.value?.stale ?? false);

const reloading = ref(false);
const footerTarget = ref<HTMLElement | null>(null);
const busy = computed(() => draftSaving.value || reloading.value);

function openDraft(entry: EntryRecord): void {
  const bookId = props.bookId;
  if (!bookId || !entry.id) return;
  drafts.open<EntryDraftValue>({
    kind: 'lorebook_entry',
    id: entry.id,
    value: draftValueFromEntry(entry),
    revision: entry.revision,
    save: async (value, expectedRevision) => {
      const updated = await library.updateLorebookEntry(bookId, entry.id, {
        expected_revision: expectedRevision,
        key: value.key,
        spec: value.spec,
      });
      if (!updated) {
        const error = library.error ?? {
          message: 'Failed to save entry',
          code: 'save_failed',
        };
        library.clearError();
        throw error;
      }
      return draftEchoFromEntry(updated);
    },
    adopt: adoptEntryRecord,
    load: async () => {
      const entries = await library.loadLorebookEntries(bookId);
      if (!entries) {
        const error = library.error ?? {
          message: 'Failed to reload entries',
          code: 'reload_failed',
        };
        library.clearError();
        throw error;
      }
      const record = entries.find((candidate) => candidate.id === entry.id);
      if (!record) {
        throw { message: 'Entry no longer exists', code: 'not_found' };
      }
      return draftEchoFromEntry(record);
    },
  });
}

watch(
  () => props.entry,
  (entry) => {
    if (!entry) return;
    const state = drafts.drafts[key.value];
    if (!state) {
      openDraft(entry);
      return;
    }
    // Ignore stale mirror snapshots older than the draft baseline revision.
    if (entry.revision >= state.revision) {
      drafts.external<EntryDraftValue>(key.value, draftValueFromEntry(entry), entry.revision);
    }
  },
  { immediate: true },
);

const baselineValue = computed<{ key: string; spec: unknown }>(() => {
  const value = draftState.value?.baseline ?? draftValueFromEntry(props.entry);
  return { key: value.key, spec: value.spec };
});

// Typing flows into the shared draft so the leave guard sees it.
function handleChange(output: EntryEditorOutput): void {
  const state = draftState.value;
  if (!state) return;
  const next = entryRecordsDirty(output, state.baseline, 'lorebook')
    ? { key: output.key, spec: output.spec }
    : state.baseline;
  drafts.setValue<EntryDraftValue>(key.value, next);
}

async function handleSave(output: EntryEditorOutput): Promise<void> {
  const draftKeyValue = key.value;
  drafts.setValue<EntryDraftValue>(draftKeyValue, { key: output.key, spec: output.spec });
  await drafts.save(draftKeyValue);
}

async function handleOverwrite(): Promise<void> {
  if (busy.value) return;
  const result = await drafts.overwrite(key.value);
  if (result.ok) {
    await library.loadLorebookEntries(props.bookId);
  }
}

async function handleReload(): Promise<void> {
  if (busy.value) return;
  reloading.value = true;
  try {
    const result = await drafts.reload(key.value);
    if (result.ok) {
      await library.loadLorebookEntries(props.bookId);
    }
  } finally {
    reloading.value = false;
  }
}

async function retrySave(): Promise<void> {
  if (busy.value) return;
  await drafts.save(key.value);
}

function handleCancel(): void {
  drafts.discard(key.value);
  drafts.close(key.value, { discard: true });
  emit('cancel');
}

// Leaving via guarded navigation (Save/Discard) leaves the draft clean; remove
// it so closed editors never accumulate stale drafts. Dirty drafts stay until
// the guard resolves them.
onBeforeUnmount(() => {
  const keyValue = key.value;
  if (drafts.drafts[keyValue] && !drafts.isDirty(keyValue)) {
    drafts.close(keyValue);
  }
});
</script>

<template>
  <div
    data-lorebook-entry-detail
    :data-lorebook-entry-id="entry.id"
    class="flex h-full min-h-0 min-w-0 flex-col"
  >
    <div data-lorebook-entry-scroll class="min-h-0 flex-1 overflow-y-auto p-3">
      <div class="flex min-w-0 flex-col gap-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 data-lorebook-entry-title class="min-w-0 truncate text-sm font-semibold text-highlighted">
            Edit entry: {{ entryLabel(entry) }}
          </h3>
          <span
            v-if="draftDirty"
            data-lorebook-entry-unsaved
            class="shrink-0 text-xs text-warning"
            aria-live="polite"
          >
            Unsaved changes
          </span>
        </div>

        <UAlert
          v-if="draftConflict"
          data-lorebook-conflict
          color="warning"
          variant="subtle"
          :title="draftConflict.message"
          role="alert"
        >
          <template #actions>
            <UButton
              data-lorebook-conflict-reload
              label="Reload"
              size="sm"
              color="neutral"
              variant="outline"
              :loading="reloading"
              :disabled="busy"
              @click="handleReload"
             class="touch-target touch-square"/>
            <UButton
              data-lorebook-conflict-overwrite
              label="Overwrite"
              size="sm"
              color="warning"
              variant="outline"
              :loading="draftSaving"
              :disabled="busy"
              @click="handleOverwrite"
             class="touch-target touch-square"/>
          </template>
        </UAlert>

        <UAlert
          v-if="draftError"
          data-lorebook-entry-draft-error
          color="error"
          variant="subtle"
          :title="draftError.message"
          role="alert"
        >
          <template #actions>
            <UButton
              data-lorebook-entry-draft-retry
              label="Retry"
              size="sm"
              color="error"
              variant="outline"
              :disabled="busy"
              @click="retrySave"
             class="touch-target touch-square"/>
          </template>
        </UAlert>

        <UAlert
          v-if="draftStale && !draftConflict && !draftError"
          data-lorebook-entry-stale
          color="warning"
          variant="subtle"
          title="This entry changed on the server since it was loaded. Save to check for conflicts."
          role="status"
        />

        <EntryEditor
          :key="entry.id"
          :value="draftValue"
          :baseline="baselineValue"
          :saving="draftSaving"
          @change="handleChange"
          variant="lorebook"
          :footer-target="footerTarget"
          @save="handleSave"
          @cancel="handleCancel"
        >
          <template #under-text="{ text }"><TagReaders :text="text" /></template>
        </EntryEditor>
      </div>
    </div>
    <div ref="footerTarget" data-lorebook-entry-footer-target class="shrink-0" />
  </div>
</template>
