<script setup lang="ts">
// Promptbook entry editor (`library.editor` entityKind='promptbook'):
// single form (name, placement, scope surfaces, text, tags, created_by,
// version) over the shared drafts store + EditorShell, inline validation
// including duplicate names, duplicate-name conflicts mapped to the name field
// instead of Reload/Overwrite, and delete with revision CAS confirm.
import TokenCount from '@/components/tokens/TokenCount.vue';
import { computed, ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import FormField from '@/components/container/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import TagListInput from './TagListInput.vue';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import EntityEditorShell from './EntityEditorShell.vue';
import { useCollectionsStore, useLibraryStore } from '@/stores';
import type { PromptbookEntry } from '@/contracts/wire.generated';
import type { SurfaceContext } from '@/surfaces/types';
import {
  LONG_TEXT_PROPS,
  PROMPTBOOK_PLACEMENT_ITEMS,
  PROMPT_SCOPE_ITEMS,
  adoptPromptbookEntry,
  buildPromptbookUpdateBody,
  canonicalPromptScope,
  editorEntityId,
  promptbookDraftValueFromEntry,
  promptbookEchoFromEntry,
  promptbookFieldErrors,
} from './editor-helpers';
import { entityDisplayName, isForeignConflict } from '@/shared/entities';
import type { PromptbookDraftValue } from './editor-helpers';
import { useEditorDraft } from './use-editor-draft';

const props = defineProps<{ context?: SurfaceContext }>();

const collections = useCollectionsStore();
const library = useLibraryStore();

const entityId = computed(() => editorEntityId(props.context));
const entity = computed<PromptbookEntry | null>(() => {
  const id = entityId.value;
  if (!id) return null;
  return collections.promptbookEntries.find((entry) => entry.id === id) ?? null;
});
const deleted = ref(false);

watch(
  entityId,
  (id) => {
    deleted.value = false;
    if (id && !collections.loaded.promptbook && !collections.loading.promptbook) {
      void collections.ensureLoaded('promptbook');
    }
  },
  { immediate: true },
);

const draft = useEditorDraft<PromptbookDraftValue, PromptbookEntry>({
  kind: 'promptbook',
  entityId,
  entity,
  toValue: promptbookDraftValueFromEntity,
  adopt: adoptPromptbookEntry,
  save: async (value, expectedRevision) => {
    const id = entityId.value;
    const updated = await library.updatePromptbookEntry(
      id,
      buildPromptbookUpdateBody(value, expectedRevision),
    );
    if (!updated) {
      const ui = library.error ?? {
        message: 'Failed to save promptbook entry',
        code: 'save_failed',
      };
      const conflict = library.conflict;
      library.clearError();
      if (conflict && isForeignConflict(conflict.current, id)) {
        throw { message: conflict.message, code: 'duplicate_name' };
      }
      throw ui;
    }
    return promptbookEchoFromEntry(updated);
  },
});

function promptbookDraftValueFromEntity(entry: PromptbookEntry): PromptbookDraftValue {
  return promptbookDraftValueFromEntry(entry);
}

const value = computed<PromptbookDraftValue | null>(() => draft.value.value);

const loadError = computed(
  () => collections.errors.promptbook?.message ?? 'Failed to load promptbook entries.',
);
const loadState = computed<'ready' | 'loading' | 'error' | 'missing'>(() => {
  if (deleted.value) return 'missing';
  if (!entityId.value) return 'missing';
  if (entity.value && value.value) return 'ready';
  if (collections.errors.promptbook) return 'error';
  if (collections.loading.promptbook || !collections.loaded.promptbook) return 'loading';
  if (entity.value && !value.value) return 'loading';
  return 'missing';
});
const missingText = computed(() =>
  deleted.value
    ? 'Promptbook entry was deleted.'
    : `Promptbook entry "${entityId.value || 'unknown'}" was not found.`,
);

function retryLoad(): void {
  if (deleted.value) return;
  collections.clearError('promptbook');
  void collections.refresh('promptbook');
}

const title = computed(() => {
  const label =
    value.value?.name.trim() ||
    (entity.value ? entityDisplayName(entity.value) : '') ||
    entityId.value;
  return `Promptbook: ${label || 'entry'}`;
});

const localErrors = computed(() =>
  value.value
    ? promptbookFieldErrors(value.value, collections.promptbookEntries, entityId.value)
    : {},
);
const duplicateDraftError = computed(() =>
  draft.error.value?.code === 'duplicate_name' ? draft.error.value : null,
);

function fieldError(field: string): string {
  const local = localErrors.value[field];
  if (local) return local;
  if (field === 'name' && duplicateDraftError.value) return duplicateDraftError.value.message;
  return '';
}

const genericError = computed(() =>
  draft.error.value && draft.error.value.code !== 'duplicate_name'
    ? draft.error.value.message
    : '',
);
const hasFieldErrors = computed(
  () =>
    Object.values(localErrors.value).some((message) => message.length > 0) ||
    duplicateDraftError.value !== null,
);
const saveDisabled = computed(() => hasFieldErrors.value || draft.saving.value);
const conflictMessage = computed(() => {
  const conflict = draft.conflict.value;
  return conflict ? { message: conflict.message, current: conflict.current } : null;
});

function updateDraft(mutator: (prev: PromptbookDraftValue) => PromptbookDraftValue): void {
  draft.clearError();
  draft.update(mutator);
}

function setName(next: unknown): void {
  updateDraft((prev) => ({ ...prev, name: next === null || next === undefined ? '' : String(next) }));
}

function setPlacement(next: unknown): void {
  const placement = String(next) === 'post' ? 'post' : 'instruction';
  updateDraft((prev) => ({ ...prev, placement }));
}

function toggleScope(scope: string, checked: unknown): void {
  const on = checked === true;
  updateDraft((prev) => {
    const existing = prev.scope.includes(scope)
      ? prev.scope.filter((item) => item !== scope)
      : [...prev.scope, scope];
    const nextScope = on ? canonicalPromptScope([...existing, scope]) : canonicalPromptScope(existing);
    return { ...prev, scope: nextScope };
  });
}

function setText(next: unknown): void {
  updateDraft((prev) => ({ ...prev, text: next === null || next === undefined ? '' : String(next) }));
}

function setTags(next: string[]): void {
  updateDraft((prev) => ({ ...prev, tags: [...next] }));
}

function setCreatedBy(next: unknown): void {
  updateDraft((prev) => ({
    ...prev,
    created_by: next === null || next === undefined ? '' : String(next),
  }));
}

function setVersion(next: unknown): void {
  updateDraft((prev) => ({
    ...prev,
    version: next === null || next === undefined ? '' : String(next),
  }));
}

async function handleSave(): Promise<void> {
  if (saveDisabled.value) return;
  await draft.save();
}

async function handleReload(): Promise<void> {
  if (draft.saving.value) return;
  await draft.reload();
}

async function handleOverwrite(): Promise<void> {
  if (draft.saving.value) return;
  await draft.overwrite();
}

async function handleCancel(): Promise<void> {
  await draft.cancel();
}

// --- Delete ---------------------------------------------------------------

const deleteMessage = computed(
  () => `Delete promptbook entry "${value.value?.name.trim() || entityId.value}"? This cannot be undone.`,
);

const deletion = useConfirmDelete<void>({
  doneMessage: 'Promptbook entry deleted',
  fallbackMessage: 'Failed to delete promptbook entry',
  revision: () => draft.revision.value,
  precondition: () =>
    entityId.value ? '' : 'Select a saved record before deleting.',
  run: async (_payload, revision) => {
    const id = entityId.value;
    if (!id) return false;
    const ok = await library.deletePromptbookEntry(id, revision);
    if (!ok) {
      return {
        ok: false,
        error: library.error ?? library.conflict ?? 'Failed to delete promptbook entry',
      };
    }
    return true;
  },
  onSuccess: () => {
    deleted.value = true;
    draft.close({ discard: true });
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
  requestDeleteOpen();
}
</script>

<template>
  <EntityEditorShell
    kind="promptbook"
    :title="title"
    :load-state="loadState"
    :load-error="loadError"
    :missing-text="missingText"
    :missing-deleted="deleted"
    :dirty="draft.dirty.value"
    :saving="draft.saving.value"
    :save-disabled="saveDisabled"
    :stale="draft.stale.value"
    :error="genericError"
    :conflict="conflictMessage"
    :destructive="{ id: 'delete', label: 'Delete promptbook entry' }"
    @save="handleSave"
    @cancel="handleCancel"
    @reload="handleReload"
    @overwrite="handleOverwrite"
    @destructive="requestDelete"
    @retry-load="retryLoad"
  >
    <template #status>
      <div v-if="genericError" class="flex items-center gap-2">
        <UButton
          data-promptbook-error-retry
          label="Retry"
          size="xs"
          color="error"
          variant="outline"
          :disabled="draft.saving.value || saveDisabled"
          @click="handleSave"
         class="touch-target touch-square"/>
      </div>
    </template>

    <template v-slot:default>
      <UCard
        as="form"
        v-if="value"
        data-promptbook-editor
        :data-promptbook-id="entityId"
        class="flex min-w-0 flex-col gap-3"
        :ui="{ body: 'flex min-w-0 flex-col gap-3' }"
        novalidate
        @submit.prevent="handleSave"
      >
        <FormField label="Name" help="Shown in lists. The AI does not read it." name="name" required>
          <UInput
            data-promptbook-name
            :model-value="value.name"
            
            placeholder="Name"
            class="w-full"
            @update:model-value="setName"
          />
        </FormField>
        <p
          v-if="fieldError('name')"
          data-promptbook-field-error="name"
          class="text-xs text-error"
          role="alert"
        >
          {{ fieldError('name') }}
        </p>

        <FormField label="Place in the prompt" help="Start of the prompt suits rules and style; after the messages is where the AI minds it most." name="placement" required>
          <USelect
            data-promptbook-placement
            :items="PROMPTBOOK_PLACEMENT_ITEMS"
            :model-value="value.placement"
            
            aria-label="Placement"
            class="w-full max-w-56"
            @update:model-value="setPlacement"
          />
        </FormField>
        <p
          v-if="fieldError('placement')"
          data-promptbook-field-error="placement"
          class="text-xs text-error"
          role="alert"
        >
          {{ fieldError('placement') }}
        </p>

        <div class="flex min-w-0 flex-col gap-2">
          <span class="text-sm font-medium text-highlighted">Who gets it</span>
          <p class="text-xs text-muted">
            Nothing ticked means every kind of reply.
          </p>
          <div class="flex flex-wrap gap-4">
            <UCheckbox
              v-for="option in PROMPT_SCOPE_ITEMS"
              :key="option.value"
              :data-promptbook-scope="option.value"
              :label="option.label"
              :model-value="value.scope.includes(option.value)"
              
              @update:model-value="toggleScope(option.value, $event)"
            />
          </div>
        </div>

        <FormField label="Text" help="Sent as written to every chat that has this entry turned on." name="text" required>
          <UTextarea
            data-promptbook-text
            :model-value="value.text"
            :rows="10"
            v-bind="LONG_TEXT_PROPS"
            placeholder="Promptbook text"
            class="w-full"
            @update:model-value="setText"
          />
          <TokenCount :text="value.text" />
        </FormField>
        <p
          v-if="fieldError('text')"
          data-promptbook-field-error="text"
          class="text-xs text-error"
          role="alert"
        >
          {{ fieldError('text') }}
        </p>

        <FormField label="Tags" help="Words to find it by in the library. Never sent to the AI." name="tags">
          <TagListInput
            data-promptbook-tags
            :model-value="value.tags"
            
            aria-label="Promptbook tags"
            @update:model-value="setTags"
          />
        </FormField>

        <div class="flex flex-wrap gap-3">
          <FormField label="Created by" help="Shown with the card and in exports. Never sent to the AI." name="created_by">
            <UInput
              data-promptbook-created-by
              :model-value="value.created_by"
              
              class="w-full max-w-48"
              @update:model-value="setCreatedBy"
            />
          </FormField>
          <FormField label="Version" help="Your own version note, such as 1.2. Never sent to the AI." name="version">
            <UInput
              data-promptbook-version
              :model-value="value.version"
              
              class="w-full max-w-36"
              @update:model-value="setVersion"
            />
          </FormField>
        </div>
      </UCard>
    </template>
  </EntityEditorShell>

  <ConfirmDialog
    :open="deleteOpen"
    title="Delete promptbook entry"
    :message="deleteMessage"
    confirm-label="Delete"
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
