<script setup lang="ts">
// Promptbook entry editor (`library.editor` entityKind='promptbook'):
// single form (name, placement, scope surfaces, text, tags, created_by,
// version) over the shared drafts store + EditorShell, inline validation
// including duplicate names, duplicate-name conflicts mapped to the name field
// instead of Reload/Overwrite, and delete with revision CAS confirm.
import TokenCount from '@/components/tokens/TokenCount.vue';
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import FormField from '@/components/container/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import CreatedDateField from './CreatedDateField.vue';
import EntitySource from './EntitySource.vue';
import MetadataSection from './MetadataSection.vue';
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
  promptbookDraftValueFromEntry,
  promptbookEchoFromEntry,
  promptbookFieldErrors,
} from './editor-helpers';
import type { MetadataPatch, PromptbookDraftValue } from './editor-helpers';
import { useLibraryEditor } from './use-library-editor';

const props = defineProps<{ context?: SurfaceContext }>();

const collections = useCollectionsStore();
const library = useLibraryStore();

const {
  entityId,
  entity,
  deleted,
  draft,
  value,
  loadError,
  loadState,
  missingText,
  retryLoad,
  entityLabel,
  conflictMessage,
  updateDraft,
  handleSave,
  handleReload,
  handleOverwrite,
  handleCancel,
  handleSourceReset,
  deleteMessage,
  deleteOpen,
  deleting,
  deleteError,
  deleteDisabled,
  deleteDisabledReason,
  requestDelete,
  cancelDelete,
  onDeleteOpen,
  confirmDelete,
} = useLibraryEditor<PromptbookDraftValue, PromptbookEntry>({
  context: () => props.context,
  kind: 'promptbook',
  collection: 'promptbook',
  list: () => collections.promptbookEntries,
  noun: 'promptbook entry',
  plural: 'promptbook entries',
  toValue: promptbookDraftValueFromEntry,
  adopt: adoptPromptbookEntry,
  echo: promptbookEchoFromEntry,
  save: (id, value, revision) => library.updatePromptbookEntry(id, buildPromptbookUpdateBody(value, revision)),
  remove: (id, revision) => library.deletePromptbookEntry(id, revision),
  saveDisabled: (): boolean => saveDisabled.value,
});

const title = computed(() => `Promptbook: ${entityLabel.value || 'entry'}`);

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
const saveDisabled = computed<boolean>(() => hasFieldErrors.value || draft.saving.value);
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

function setMetadata(patch: MetadataPatch): void {
  updateDraft((prev) => ({ ...prev, ...patch }));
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
        class="flex max-w-4xl min-w-0 flex-col gap-3"
        :ui="{ body: 'flex min-w-0 flex-col gap-3' }"
        novalidate
        @submit.prevent="handleSave"
      >
        <div class="flex min-w-0 flex-wrap items-start gap-x-4 gap-y-3">
          <div class="min-w-0 max-w-md flex-1 basis-64">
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
          </div>
          <CreatedDateField :created-at="entity?.created_at" />
        </div>

        <div class="flex min-w-0 flex-wrap items-start gap-x-8 gap-y-3">
          <div class="w-56 min-w-0">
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
          </div>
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

        <MetadataSection
          owner="promptbook"
          :tags="value.tags"
          :created-by="value.created_by"
          :version="value.version"
          @update="setMetadata"
        >
          <EntitySource
            v-if="entity"
            kind="promptbook"
            noun="promptbook entry"
            :id="entity.id"
            :revision="entity.revision"
            @reset="handleSourceReset"
          />
        </MetadataSection>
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
