<script setup lang="ts">
// Quick reply editor (`library.editor` entityKind='quick_reply'): server fields
// only (name, shortcut, text, category, tags, created_by, version; no invented
// kind/insert/send/commands fields). Shortcut UX validation mirrors the server
// reservation/normalization rules; duplicate name/shortcut conflicts map to
// inline field errors instead of Reload/Overwrite. List reorder lives in the
// quick-replies collection list pane (complete `{ids}` permutation, no CAS).
import TokenCount from '@/components/tokens/TokenCount.vue';
import { computed, ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import FormField from '@/components/container/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import TagListInput from './TagListInput.vue';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import EntityEditorShell from './EntityEditorShell.vue';
import { useCollectionsStore, useLibraryStore } from '@/stores';
import type { QuickReply } from '@/contracts/wire.generated';
import type { SurfaceContext } from '@/surfaces/types';
import {
  adoptQuickReply,
  buildQuickReplyUpdateBody,
  editorEntityId,
  normalizeQuickReplyShortcut,
  quickReplyDraftValueFromEntry,
  quickReplyEchoFromEntry,
  quickReplyFieldErrors,
} from './editor-helpers';
import { entityDisplayName, isForeignConflict } from '@/shared/entities';
import type { QuickReplyDraftValue } from './editor-helpers';
import { useEditorDraft } from './use-editor-draft';

const props = defineProps<{ context?: SurfaceContext }>();

const collections = useCollectionsStore();
const library = useLibraryStore();

const entityId = computed(() => editorEntityId(props.context));
const entity = computed<QuickReply | null>(() => {
  const id = entityId.value;
  if (!id) return null;
  return collections.quickReplies.find((entry) => entry.id === id) ?? null;
});
const deleted = ref(false);

watch(
  entityId,
  (id) => {
    deleted.value = false;
    if (id && !collections.loaded.quickReplies && !collections.loading.quickReplies) {
      void collections.ensureLoaded('quickReplies');
    }
  },
  { immediate: true },
);

const draft = useEditorDraft<QuickReplyDraftValue, QuickReply>({
  kind: 'quick_reply',
  entityId,
  entity,
  toValue: quickReplyDraftValueFromEntry,
  adopt: adoptQuickReply,
  save: async (value, expectedRevision) => {
    const id = entityId.value;
    const body = buildQuickReplyUpdateBody(value, expectedRevision);
    const updated = await library.updateQuickReply(id, body);
    if (!updated) {
      const ui = library.error ?? {
        message: 'Failed to save quick reply',
        code: 'save_failed',
      };
      const conflict = library.conflict;
      library.clearError();
      if (conflict && isForeignConflict(conflict.current, id)) {
        const currentEntry =
          conflict.current && typeof conflict.current === 'object'
            ? (conflict.current as Partial<QuickReply>)
            : {};
        const otherShortcut =
          typeof currentEntry.shortcut === 'string'
            ? currentEntry.shortcut.toLowerCase()
            : '';
        const submittedShortcut = body.shortcut ?? '';
        const code =
          submittedShortcut.length > 0 && otherShortcut === submittedShortcut
            ? 'duplicate_shortcut'
            : 'duplicate_name';
        throw { message: conflict.message, code };
      }
      throw ui;
    }
    return quickReplyEchoFromEntry(updated);
  },
});

const value = computed<QuickReplyDraftValue | null>(() => draft.value.value);

const loadError = computed(
  () => collections.errors.quickReplies?.message ?? 'Failed to load quick replies.',
);
const loadState = computed<'ready' | 'loading' | 'error' | 'missing'>(() => {
  if (deleted.value) return 'missing';
  if (!entityId.value) return 'missing';
  if (entity.value && value.value) return 'ready';
  if (collections.errors.quickReplies) return 'error';
  if (collections.loading.quickReplies || !collections.loaded.quickReplies) return 'loading';
  if (entity.value && !value.value) return 'loading';
  return 'missing';
});
const missingText = computed(() =>
  deleted.value
    ? 'Quick reply was deleted.'
    : `Quick reply "${entityId.value || 'unknown'}" was not found.`,
);

function retryLoad(): void {
  if (deleted.value) return;
  collections.clearError('quickReplies');
  void collections.refresh('quickReplies');
}

const title = computed(() => {
  const label =
    value.value?.name.trim() ||
    (entity.value ? entityDisplayName(entity.value) : '') ||
    entityId.value;
  return `Quick reply: ${label || 'reply'}`;
});

const localErrors = computed(() =>
  value.value
    ? quickReplyFieldErrors(value.value, collections.quickReplies, entityId.value)
    : {},
);
const fieldDraftError = computed(() => {
  const code = draft.error.value?.code;
  return code === 'duplicate_name' || code === 'duplicate_shortcut'
    ? draft.error.value
    : null;
});

function fieldError(field: 'name' | 'shortcut' | 'text'): string {
  const local = localErrors.value[field];
  if (local) return local;
  if (!fieldDraftError.value) return '';
  if (field === 'shortcut' && fieldDraftError.value.code === 'duplicate_shortcut') {
    return fieldDraftError.value.message;
  }
  if (field === 'name' && fieldDraftError.value.code === 'duplicate_name') {
    return fieldDraftError.value.message;
  }
  return '';
}

const genericError = computed(() =>
  draft.error.value && !fieldDraftError.value ? draft.error.value.message : '',
);
const hasFieldErrors = computed(
  () =>
    Object.values(localErrors.value).some((message) => message.length > 0) ||
    fieldDraftError.value !== null,
);
const saveDisabled = computed(() => hasFieldErrors.value || draft.saving.value);
const conflictMessage = computed(() => {
  const conflict = draft.conflict.value;
  return conflict ? { message: conflict.message, current: conflict.current } : null;
});
const shortcutPreview = computed(() =>
  value.value ? normalizeQuickReplyShortcut(value.value.shortcut) : '',
);

function updateDraft(mutator: (prev: QuickReplyDraftValue) => QuickReplyDraftValue): void {
  draft.clearError();
  draft.update(mutator);
}

function asText(next: unknown): string {
  return next === null || next === undefined ? '' : String(next);
}

function setName(next: unknown): void {
  updateDraft((prev) => ({ ...prev, name: asText(next) }));
}

function setShortcut(next: unknown): void {
  updateDraft((prev) => ({ ...prev, shortcut: asText(next) }));
}

function setText(next: unknown): void {
  updateDraft((prev) => ({ ...prev, text: asText(next) }));
}

function setCategory(next: unknown): void {
  updateDraft((prev) => ({ ...prev, category: asText(next) }));
}

function setTags(next: string[]): void {
  updateDraft((prev) => ({ ...prev, tags: [...next] }));
}

function setCreatedBy(next: unknown): void {
  updateDraft((prev) => ({ ...prev, created_by: asText(next) }));
}

function setVersion(next: unknown): void {
  updateDraft((prev) => ({ ...prev, version: asText(next) }));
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
  () => `Delete quick reply "${value.value?.name.trim() || entityId.value}"? This cannot be undone.`,
);

const deletion = useConfirmDelete<void>({
  doneMessage: 'Quick reply deleted',
  fallbackMessage: 'Failed to delete quick reply',
  revision: () => draft.revision.value,
  precondition: () =>
    entityId.value ? '' : 'Select a saved record before deleting.',
  run: async (_payload, revision) => {
    const id = entityId.value;
    if (!id) return false;
    const ok = await library.deleteQuickReply(id, revision);
    if (!ok) {
      return {
        ok: false,
        error: library.error ?? library.conflict ?? 'Failed to delete quick reply',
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
    kind="quick_reply"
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
    :destructive="{ id: 'delete', label: 'Delete quick reply' }"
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
          data-quickreply-error-retry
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
        data-quickreply-editor
        :data-quickreply-id="entityId"
        class="flex min-w-0 flex-col gap-3"
        :ui="{ body: 'flex min-w-0 flex-col gap-3' }"
        novalidate
        @submit.prevent="handleSave"
      >
        <FormField label="Name" help="Shown on the button in the composer." name="name" required>
          <UInput
            data-quickreply-name
            :model-value="value.name"
            
            placeholder="Name"
            class="w-full"
            @update:model-value="setName"
          />
        </FormField>
        <p
          v-if="fieldError('name')"
          data-quickreply-field-error="name"
          class="text-xs text-error"
          role="alert"
        >
          {{ fieldError('name') }}
        </p>

        <FormField label="Shortcut" help="Type this in the composer to insert the text. Names of built-in commands cannot be used." name="shortcut">
          <UInput
            data-quickreply-shortcut
            :model-value="value.shortcut"
            
            placeholder="/shortcut"
            class="w-full max-w-64"
            @update:model-value="setShortcut"
          />
        </FormField>
        <p v-if="shortcutPreview" class="m-0 text-xs text-muted">
          Saved as <span data-quickreply-shortcut-preview class="font-mono">{{ shortcutPreview }}</span>
        </p>
        <p
          v-if="fieldError('shortcut')"
          data-quickreply-field-error="shortcut"
          class="text-xs text-error"
          role="alert"
        >
          {{ fieldError('shortcut') }}
        </p>

        <FormField label="Text" help="Put into the composer when you pick it. A line that starts with / runs as a command." name="text" required>
          <UTextarea
            data-quickreply-text
            :model-value="value.text"
            :rows="8"
            
            placeholder="Quick reply text"
            class="w-full"
            @update:model-value="setText"
          />
          <TokenCount :text="value.text" />
        </FormField>
        <p
          v-if="fieldError('text')"
          data-quickreply-field-error="text"
          class="text-xs text-error"
          role="alert"
        >
          {{ fieldError('text') }}
        </p>

        <FormField label="Category" help="Groups the replies in the list." name="category">
          <UInput
            data-quickreply-category
            :model-value="value.category"
            
            placeholder="Category"
            class="w-full max-w-64"
            @update:model-value="setCategory"
          />
        </FormField>

        <FormField label="Tags" help="Words to find it by in the library. Never sent to the AI." name="tags">
          <TagListInput
            data-quickreply-tags
            :model-value="value.tags"
            
            aria-label="Quick reply tags"
            @update:model-value="setTags"
          />
        </FormField>

        <div class="flex flex-wrap gap-3">
          <FormField label="Created by" help="Shown with the card and in exports. Never sent to the AI." name="created_by">
            <UInput
              data-quickreply-created-by
              :model-value="value.created_by"
              
              class="w-full max-w-48"
              @update:model-value="setCreatedBy"
            />
          </FormField>
          <FormField label="Version" help="Your own version note, such as 1.2. Never sent to the AI." name="version">
            <UInput
              data-quickreply-version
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
    title="Delete quick reply"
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
