<script setup lang="ts">
// Quick reply editor (`library.editor` entityKind='quick_reply'): server fields
// only (name, shortcut, text, category, scope, tags, created_by, version; no invented
// kind/insert/send/commands fields). Shortcut UX validation mirrors the server
// reservation/normalization rules; duplicate name/shortcut conflicts map to
// inline field errors instead of Reload/Overwrite. List reorder lives in the
// quick-replies collection list pane (complete `{ids}` permutation, no CAS).
import TokenCount from '@/components/tokens/TokenCount.vue';
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import FormField from '@/components/container/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import CreatedDateField from './CreatedDateField.vue';
import MetadataSection from './MetadataSection.vue';
import EntityEditorShell from './EntityEditorShell.vue';
import { EVERYONE, SCOPE_STYLE_ITEMS, scopeOf, scopeStyle } from '@/shared/instruction-scope';
import { useCollectionsStore, useLibraryStore } from '@/stores';
import type { QuickReply } from '@/contracts/wire.generated';
import type { SurfaceContext } from '@/surfaces/types';
import {
  adoptQuickReply,
  buildQuickReplyUpdateBody,
  normalizeQuickReplyShortcut,
  quickReplyDraftValueFromEntry,
  quickReplyEchoFromEntry,
  quickReplyFieldErrors,
} from './editor-helpers';
import type { MetadataPatch, QuickReplyDraftValue } from './editor-helpers';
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
} = useLibraryEditor<QuickReplyDraftValue, QuickReply>({
  context: () => props.context,
  kind: 'quick_reply',
  collection: 'quickReplies',
  list: () => collections.quickReplies,
  noun: 'quick reply',
  plural: 'quick replies',
  toValue: quickReplyDraftValueFromEntry,
  adopt: adoptQuickReply,
  echo: quickReplyEchoFromEntry,
  save: (id, value, revision) => library.updateQuickReply(id, buildQuickReplyUpdateBody(value, revision)),
  duplicateCode: (current, value) => {
    const shortcut = normalizeQuickReplyShortcut(value.shortcut);
    const other = (current as Partial<QuickReply>).shortcut?.toLowerCase();
    return shortcut && other === shortcut ? 'duplicate_shortcut' : 'duplicate_name';
  },
  remove: (id, revision) => library.deleteQuickReply(id, revision),
  saveDisabled: (): boolean => saveDisabled.value,
});

const title = computed(() => `Quick reply: ${entityLabel.value || 'reply'}`);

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
const saveDisabled = computed<boolean>(() => hasFieldErrors.value || draft.saving.value);
const shortcutPreview = computed(() =>
  value.value ? normalizeQuickReplyShortcut(value.value.shortcut) : '',
);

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

function setStyle(next: unknown): void {
  updateDraft((prev) => ({ ...prev, scope: scopeOf(EVERYONE, asText(next)) }));
}

function setMetadata(patch: MetadataPatch): void {
  updateDraft((prev) => ({ ...prev, ...patch }));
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
        class="flex max-w-4xl min-w-0 flex-col gap-3"
        :ui="{ body: 'flex min-w-0 flex-col gap-3' }"
        novalidate
        @submit.prevent="handleSave"
      >
        <div class="flex min-w-0 flex-wrap items-start gap-x-4 gap-y-3">
          <div class="min-w-0 max-w-md flex-1 basis-64">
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
          </div>
          <CreatedDateField :created-at="entity?.created_at" />
        </div>

        <div class="flex min-w-0 flex-wrap items-start gap-x-4 gap-y-3">
          <div class="w-64 min-w-0">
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
          </div>
          <FormField label="Category" help="Groups the replies in the list." name="category">
            <UInput
              data-quickreply-category
              :model-value="value.category"
            
              placeholder="Category"
              class="w-full max-w-64"
              @update:model-value="setCategory"
            />
          </FormField>
          <FormField label="Chat style" help="Offered only in chats of this style." name="scope_style" class="w-44 max-w-full">
            <USelect
              data-quickreply-style
              :items="SCOPE_STYLE_ITEMS"
              :model-value="scopeStyle(value.scope)"
              class="w-full"
              @update:model-value="setStyle"
            />
          </FormField>
        </div>

        <FormField label="Text" help="Follows what is already typed in the message box, and is sent with it unless Settings says to only insert. A text that starts with / runs as a command by itself." name="text" required>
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

        <MetadataSection
          owner="quickreply"
          :tags="value.tags"
          :created-by="value.created_by"
          :version="value.version"
          @update="setMetadata"
        />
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
