<script setup lang="ts">
// Advanced lorebook action: walks the book's entries one at a time, each
// compressed, reviewed, and then saved through the ordinary entry update or
// skipped. Closing stops; entries already replaced stay replaced.
import { computed, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import CompressReview from '@/components/panels/CompressReview.vue';
import { entryDescription } from '@/components/panels/lore-helpers';
import { useLibraryStore } from '@/stores';
import type { EntryRecord } from '@/contracts/wire.generated';
import { isRecord } from '@/shared/json';
import { buildEntrySaveBody, entryLabel } from './lorebook-helpers';
import type { EntryEditorOutput } from '@/composables/entry-form';

const props = defineProps<{
  bookId: string;
  entries: EntryRecord[];
}>();

const emit = defineEmits<{ close: [] }>();

const library = useLibraryStore();
const queue = props.entries
  .filter((entry) => entryDescription(entry).trim().length > 0)
  .map((entry) => entry.id);
const index = ref(0);
const replaced = ref(0);
const skipped = ref(0);
const saving = ref(false);
const saveError = ref('');

const current = computed(
  () => props.entries.find((entry) => entry.id === queue[index.value]) ?? null,
);
const done = computed(() => index.value >= queue.length);

function advance(): void {
  saveError.value = '';
  index.value += 1;
}

function skip(): void {
  skipped.value += 1;
  advance();
}

async function replace(entry: EntryRecord, text: string): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  saveError.value = '';
  library.clearError();
  try {
    const spec = { ...(isRecord(entry.spec) ? entry.spec : {}), description: text };
    const updated = await library.updateLorebookEntry(
      props.bookId,
      entry.id,
      buildEntrySaveBody(
        { key: entry.key, spec: spec as unknown as EntryEditorOutput['spec'] },
        entry.revision,
      ),
    );
    if (updated) {
      replaced.value += 1;
      advance();
      return;
    }
    saveError.value =
      library.conflict?.message ?? library.error?.message ?? 'Failed to save entry';
    // A conflict means a newer copy exists: fetch it so the review shows it.
    await library.loadLorebookEntries(props.bookId);
    library.clearError();
  } finally {
    saving.value = false;
  }
}

function onOpen(open: boolean): void {
  if (!open && !saving.value) emit('close');
}
</script>

<template>
  <DialogContainer open title="Compress lorebook entries" :dismissible="false" @update:open="onOpen">
    <template #body>
      <div data-lorebook-compress class="flex min-w-0 flex-col gap-3 p-3">
        <p class="m-0 text-sm text-muted">
          Each entry is compressed, then waits for your review. Nothing changes until you replace
          it.
        </p>
        <p v-if="!done" data-lorebook-compress-progress class="m-0 text-sm font-semibold text-highlighted">
          Entry {{ index + 1 }} of {{ queue.length }}<template v-if="current">: {{ entryLabel(current) }}</template>
        </p>
        <CompressReview
          v-if="current"
          :key="current.id"
          :original="entryDescription(current)"
          apply-label="Replace and save"
          dismiss-label="Skip entry"
          :busy="saving"
          :error="saveError"
          @apply="replace(current, $event)"
          @dismiss="skip"
        />
        <UButton
          v-else-if="!done"
          data-lorebook-compress-gone
          label="This entry was removed. Next"
          class="touch-target self-start"
          @click="skip"
        />
        <p v-else data-lorebook-compress-summary class="m-0 text-sm text-highlighted" role="status">
          <template v-if="queue.length === 0">This lorebook has no entry text to compress.</template>
          <template v-else>Done. Replaced {{ replaced }}, skipped {{ skipped }}.</template>
        </p>
        <UButton
          data-lorebook-compress-close
          type="button"
          :label="done ? 'Close' : 'Stop'"
          color="neutral"
          variant="outline"
          class="touch-target self-start"
          :disabled="saving"
          @click="emit('close')"
        />
      </div>
    </template>
  </DialogContainer>
</template>
