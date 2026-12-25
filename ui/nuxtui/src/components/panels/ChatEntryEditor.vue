<script setup lang="ts">
// Editor of one entry of the open chat's lorebooks, shared by notes and
// lorebooks. Opened with an entry it saves over that revision only; without one
// it adds an entry to the book. The draft takes part in the leave guard.
import { ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import EntryEditor from './EntryEditor.vue';
import { useEntryLeaveGuard } from '@/composables/use-entry-leave-guard';
import { variantDefaults } from '@/composables/entry-form';
import type { EntryEditorOutput, EntryEditorValue } from '@/composables/entry-form';
import type { ChatLorebookEntry } from '@/contracts/wire.generated';
import { useChatLoreStore } from '@/stores';
import {
  buildEntryCreateBody,
  buildEntryUpdateBody,
  ENTRY_CONFLICT_MESSAGE,
  findEntry,
  nextEntryPosition,
  sortBookEntries,
} from './lore-helpers';

const props = defineProps<{
  bookId: string;
  entry?: ChatLorebookEntry | null;
  variant: 'lorebook' | 'starred';
}>();
const emit = defineEmits<{ close: [] }>();

const lore = useChatLoreStore();

const entryId = props.entry?.id ?? null;
const value: EntryEditorValue = props.entry
  ? { ...props.entry }
  : { key: '', spec: variantDefaults(props.variant) };
/** Revision the editor opened with; null once its user chose to replace a newer one. */
let revision: number | null = props.entry?.revision ?? null;

const saving = ref(false);
const error = ref<string | null>(null);

const leaveGuard = useEntryLeaveGuard(props.variant, () => emit('close'));
leaveGuard.track(entryId ?? `new:${props.bookId}`, value, save);

async function write(output: EntryEditorOutput): Promise<string | null> {
  if (entryId === null) {
    const position = nextEntryPosition(sortBookEntries(lore.entries, props.bookId));
    const created = await lore.createEntry(props.bookId, buildEntryCreateBody(output, position));
    return created ? null : (lore.error?.message ?? 'The entry could not be added');
  }
  const current = findEntry(lore.entries, props.bookId, entryId);
  if (!current) return 'This entry was deleted';
  const updated = await lore.updateEntry(
    props.bookId,
    entryId,
    buildEntryUpdateBody(current, output, revision ?? current.revision),
  );
  if (updated) return null;
  if (lore.error?.code !== 'conflict') return lore.error?.message ?? 'The entry could not be saved';
  lore.clearError();
  revision = null; // the next save knows about the other change
  return ENTRY_CONFLICT_MESSAGE;
}

/** Rejects when nothing was saved, as the leave guard expects. */
async function save(output: EntryEditorOutput): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  try {
    error.value = await write(output);
  } finally {
    saving.value = false;
  }
  if (error.value) throw { message: error.value, code: 'save_failed' };
  emit('close');
}
</script>

<template>
  <div data-chat-entry-editor class="flex min-w-0 flex-col gap-3">
    <UAlert
      v-if="error"
      data-chat-entry-error
      color="error"
      variant="subtle"
      :title="error"
      role="alert"
    />
    <EntryEditor
      :value="value"
      :variant="variant"
      :saving="saving"
      @save="leaveGuard.save"
      @change="leaveGuard.change"
      @cancel="emit('close')"
    />
  </div>
</template>
