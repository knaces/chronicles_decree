<script setup lang="ts">
// Lorebook book metadata editor dialog (library.editor entityKind='lorebook'):
// display name / created date / created by / version / tags over the shared
// drafts store (`lorebook:<id>`), contract-only fields, CAS on
// expected_revision, 409 conflict Reload/Overwrite in the shared FormFooter
// (duplicate-name conflicts map to the name field instead), dirty leave guard
// on close/cancel, shared editor hotkeys (Mod+S saves; Esc stays owned by
// DialogContainer/UModal close -> guarded requestClose so the leave guard runs
// once), saved announcement, and a separated destructive delete with
// blast-radius confirm using the live revision/name. Parent LorebookEditor owns
// entry selection/navigation; this dialog owns only the book draft + delete
// flow.
import { computed, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import FormField from '@/components/container/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import FormFooter from '@/components/container/FormFooter.vue';
import type { FooterAction } from '@/components/container/types';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import { useEditorHotkeys } from '@/composables/use-editor-hotkeys';
import TagListInput from '@/components/library/editors/TagListInput.vue';
import { useCollectionsStore, useDraftsStore, useLibraryStore } from '@/stores';
import type { Book } from '@/contracts/wire.generated';
import {
  adoptBookRecord,
  bookDraftValueFromBook,
  bookEchoFromBook,
  bookNameError,
  buildBookUpdateBody,
} from './lorebook-helpers';
import type { BookDraftValue } from './lorebook-helpers';
import { entityDisplayName, isForeignConflict } from '@/shared/entities';
import { useEditorDraft } from '@/components/library/editors/use-editor-draft';

const props = withDefaults(
  defineProps<{
    open?: boolean;
    book: Book;
    entryCount?: number;
  }>(),
  { open: false, entryCount: 0 },
);

const emit = defineEmits<{
  'update:open': [open: boolean];
  saved: [book: Book];
  deleted: [bookId: string];
}>();

const collections = useCollectionsStore();
const library = useLibraryStore();
const drafts = useDraftsStore();

const bookId = computed(() => props.book.id);
const entity = computed<Book | null>(() => props.book);

const draft = useEditorDraft<BookDraftValue, Book>({
  kind: 'lorebook',
  entityId: bookId,
  entity,
  toValue: bookDraftValueFromBook,
  adopt: adoptBookRecord,
  save: async (value, expectedRevision) => {
    const id = bookId.value;
    const updated = await library.updateLorebook(
      id,
      buildBookUpdateBody(value, expectedRevision),
    );
    if (!updated) {
      const ui = library.error ?? { message: 'Failed to save lorebook', code: 'save_failed' };
      const conflict = library.conflict;
      library.clearError();
      if (conflict && isForeignConflict(conflict.current, id)) {
        throw { message: conflict.message, code: 'duplicate_name' };
      }
      throw ui;
    }
    await collections.refresh('lorebooks');
    emit('saved', updated);
    return bookEchoFromBook(updated);
  },
});

const value = computed<BookDraftValue | null>(() => draft.value.value);

// --- Validation / error state -------------------------------------------------

const nameLocalError = computed(() => (value.value ? bookNameError(value.value) : ''));
const duplicateDraftError = computed(() =>
  draft.error.value?.code === 'duplicate_name' ? draft.error.value : null,
);
const nameFieldError = computed(
  () => nameLocalError.value || duplicateDraftError.value?.message || '',
);
const genericError = computed(() =>
  draft.error.value && draft.error.value.code !== 'duplicate_name'
    ? draft.error.value.message
    : '',
);
const saveDisabled = computed(
  () =>
    Boolean(nameLocalError.value) ||
    duplicateDraftError.value !== null ||
    draft.saving.value ||
    !draft.dirty.value,
);
const conflictMessage = computed(() => {
  const conflict = draft.conflict.value;
  return conflict ? { message: conflict.message, current: conflict.current } : null;
});

const label = computed(
  () =>
    value.value?.name.trim() ||
    entityDisplayName(props.book) ||
    props.book.id,
);
const title = computed(() => `Lorebook: ${label.value || 'lorebook'}`);

function asText(next: unknown): string {
  return next === null || next === undefined ? '' : String(next);
}

function updateDraft(mutator: (prev: BookDraftValue) => BookDraftValue): void {
  draft.clearError();
  draft.update(mutator);
}

function setName(next: unknown): void {
  updateDraft((prev) => ({ ...prev, name: asText(next) }));
}

function setCreatedBy(next: unknown): void {
  updateDraft((prev) => ({ ...prev, created_by: asText(next) }));
}

function setVersion(next: unknown): void {
  updateDraft((prev) => ({ ...prev, version: asText(next) }));
}

function setCreatedDate(next: unknown): void {
  updateDraft((prev) => ({ ...prev, created_date: asText(next).trim() }));
}

function setTags(next: string[]): void {
  updateDraft((prev) => ({ ...prev, tags: [...next] }));
}

// --- Footer actions -----------------------------------------------------------

async function handleSave(): Promise<void> {
  if (saveDisabled.value) return;
  await draft.save();
}

const reloading = ref(false);

async function handleReload(): Promise<void> {
  if (draft.saving.value || reloading.value) return;
  reloading.value = true;
  try {
    const result = await draft.reload();
    if (result.ok) await collections.refresh('lorebooks');
  } finally {
    reloading.value = false;
  }
}

async function handleOverwrite(): Promise<void> {
  if (draft.saving.value) return;
  await draft.overwrite();
}

function closeDraft(): void {
  const key = draft.key.value;
  if (!drafts.drafts[key]) return;
  if (drafts.isDirty(key)) drafts.discard(key);
  drafts.close(key, { discard: true });
}

async function requestClose(): Promise<void> {
  if (deleting.value) return;
  const key = draft.key.value;
  const proceed = await drafts.requestLeave([key]);
  if (!proceed) return;
  closeDraft();
  emit('update:open', false);
}

function onOpen(open: boolean): void {
  if (open) return;
  void requestClose();
}

// --- Editor hotkeys -----------------------------------------------------------
// Shared editor shortcut contract: Mod+S saves when dirty and enabled, bound
// to the dialog body and footer so child confirm/guard modals never reach it.
// Esc is intentionally NOT handled here: DialogContainer/UModal owns dialog
// dismissal (including Esc), emitting update:open(false) -> onOpen ->
// requestClose -> drafts.requestLeave, which is the single leave-guard prompt;
// a second Esc handler here would double-run the guard/cancel path.

const { onKeydown: onEditorKeydown } = useEditorHotkeys({
  ready: () => props.open && value.value !== null,
  dirty: () => draft.dirty.value,
  saving: () => draft.saving.value,
  saveDisabled: () => saveDisabled.value,
  onSave: () => {
    void handleSave();
  },
});

// --- Delete -------------------------------------------------------------------

const deleteMessage = computed(() => {
  const name = label.value || props.book.id;
  const count = props.entryCount;
  const entriesText =
    count > 0 ? ` and its ${count} ${count === 1 ? 'entry' : 'entries'}` : '';
  const cascade = count > 0 ? ' All entries in the book are removed with it. ' : ' ';
  return `Delete lorebook "${name}"${entriesText}?${cascade}This cannot be undone.`;
});

const deletion = useConfirmDelete<void>({
  doneMessage: 'Lorebook deleted',
  fallbackMessage: 'Failed to delete lorebook',
  revision: () => draft.revision.value,
  precondition: () =>
    draft.saving.value ? 'Wait for the current save to finish.' : '',
  run: async (_payload, revision) => {
    const id = bookId.value;
    const ok = await library.deleteLorebook(id, revision);
    if (!ok) {
      return {
        ok: false,
        error: library.error ?? library.conflict ?? 'Failed to delete lorebook',
      };
    }
    return true;
  },
  onSuccess: async () => {
    const id = bookId.value;
    closeDraft();
    await collections.refresh('lorebooks');
    emit('deleted', id);
  },
});
const {
  open: deleteOpen,
  busy: deleting,
  error: deleteError,
  confirmDisabled: deleteDisabled,
  disabledReason: deleteDisabledReason,
  request: requestDeleteOpen,
  cancel: cancelDelete,
  onOpen: onDeleteOpen,
  confirm: confirmDelete,
} = deletion;

function requestDelete(): void {
  if (draft.saving.value || deleting.value) return;
  requestDeleteOpen();
}

const deleteAction = computed<FooterAction>(() => ({
  id: 'delete',
  label: 'Delete lorebook',
  disabled: draft.saving.value || deleting.value,
}));

function onDestructive(id: string): void {
  if (id === 'delete') requestDelete();
}
</script>

<template>
  <DialogContainer
    mode="modal"
    :open="open"
    :title="title"
    :closable="!deleting"
    :dismissible="!deleting"
    @update:open="onOpen"
  >
    <template #body>
      <form
        v-if="value"
        data-lorebook-book-dialog
        :data-lorebook-book-id="book.id"
        class="flex min-w-0 flex-col gap-3 p-3"
        novalidate
        @keydown="onEditorKeydown"
        @submit.prevent="handleSave"
      >
        <UAlert
          v-if="genericError"
          data-lorebook-book-error
          color="error"
          variant="subtle"
          :title="genericError"
          role="alert"
        >
          <template #actions>
            <UButton
              data-lorebook-book-error-retry
              label="Retry"
              size="sm"
              color="error"
              variant="outline"
              :disabled="draft.saving.value || saveDisabled || deleting"
              class="touch-target touch-square"
              @click="handleSave"
            />
          </template>
        </UAlert>

        <UAlert
          v-if="draft.stale.value && !conflictMessage && !genericError"
          data-lorebook-book-stale
          color="warning"
          variant="subtle"
          title="This lorebook changed on the server since it was loaded. Save to check for conflicts."
          role="status"
        />

        <FormField label="Name" help="Shown in lists and when a chat picks its lorebooks." name="name" required>
          <UInput
            data-lorebook-book-name
            :model-value="value.name"
            placeholder="Display name"
            :disabled="draft.saving.value || deleting"
            class="w-full sm:w-96"
            @update:model-value="setName"
          />
        </FormField>
        <p
          v-if="nameFieldError"
          data-lorebook-book-field-error="name"
          class="text-xs text-error"
          role="alert"
        >
          {{ nameFieldError }}
        </p>

        <FormField
          label="Created date"
          name="created_date"
          help="Part of the name used in exports. Empty keeps the current date."
        >
          <UInput
            data-lorebook-book-created-date
            type="date"
            min="2000-01-01"
            max="2099-12-31"
            :model-value="value.created_date"
            :disabled="draft.saving.value || deleting"
            class="w-full sm:w-52"
            @update:model-value="setCreatedDate"
          />
        </FormField>

        <div class="flex flex-wrap gap-3">
          <FormField label="Created by" help="Shown with the card and in exports. Never sent to the AI." name="created_by">
            <UInput
              data-lorebook-book-created-by
              :model-value="value.created_by"
              :disabled="draft.saving.value || deleting"
              class="w-full sm:w-48"
              @update:model-value="setCreatedBy"
            />
          </FormField>
          <FormField label="Version" help="Your own version note, such as 1.2. Never sent to the AI." name="version">
            <UInput
              data-lorebook-book-version
              :model-value="value.version"
              :disabled="draft.saving.value || deleting"
              class="w-full sm:w-36"
              @update:model-value="setVersion"
            />
          </FormField>
        </div>

        <FormField label="Tags" help="Words to find it by in the library. Never sent to the AI." name="tags">
          <TagListInput
            data-lorebook-book-tags
            :model-value="value.tags"
            :disabled="draft.saving.value || deleting"
            aria-label="Lorebook tags"
            @update:model-value="setTags"
          />
        </FormField>
      </form>
    </template>

    <template #footer>
      <FormFooter
        :dirty="draft.dirty.value"
        :saving="draft.saving.value"
        :save-disabled="saveDisabled"
        :conflict="conflictMessage"
        :destructive="deleteAction"
        @save="handleSave"
        @cancel="requestClose"
        @reload="handleReload"
        @overwrite="handleOverwrite"
        @destructive="onDestructive"
        @keydown="onEditorKeydown"
      >
      </FormFooter>
    </template>
  </DialogContainer>

  <ConfirmDialog
    :open="deleteOpen"
    title="Delete lorebook"
    :message="deleteMessage"
    confirm-label="Delete lorebook"
    cancel-label="Cancel"
    :busy="deleting"
    :error="deleteError"
    :confirm-disabled="deleteDisabled"
    :confirm-disabled-reason="deleteDisabledReason"
    destructive
    @update:open="onDeleteOpen"
    @confirm="confirmDelete"
    @cancel="cancelDelete"
  />
</template>
