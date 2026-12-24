<script setup lang="ts">
// Secret editor (`connection.editor` entityKind='secret'): write-only value
// (never prefilled/returned/displayed in lists), editable name on create
// (duplicate existing name validation), read-only name on update, prefilled
// account metadata sent explicitly, Save/Cancel/Reload/Overwrite/Delete via
// EntityEditorShell + shared drafts store, and ConfirmDialog delete with
// inline failure errors in the confirm dialog.
import { computed, watch } from 'vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import EntityEditorShell from '@/components/library/editors/EntityEditorShell.vue';
import type { SurfaceContext } from '@/surfaces/types';
import {
  buildSecretPutBody,
  emptySecretDraft,
  secretDraftFromEntity,
  useConnectionsStore,
  useSettingsStore,
  validateSecretDraft,
} from '@/stores';
import type { SecretDraftValue } from '@/stores';
import type { SecretDTO } from '@/contracts/wire.generated';
import {
  adoptSecretDraft,
  normalizeConnectionEditorContext,
  secretEchoFromSecret,
  secretSaveFailure,
  useConnectionDeleteAction,
  useConnectionEditorDraft,
} from './connection-editor-draft';

const props = defineProps<{ context?: SurfaceContext }>();

const settings = useSettingsStore();
const connections = useConnectionsStore();

const target = computed(() => {
  const normalized = normalizeConnectionEditorContext(props.context);
  return normalized && normalized.kind === 'secret' ? normalized : null;
});
const creating = computed(() => target.value?.creating === true);
const entityId = computed(() =>
  target.value && !target.value.creating ? target.value.entityId : '',
);
const entity = computed<SecretDTO | null>(() => {
  const id = entityId.value;
  if (!id) return null;
  return settings.secrets.find((secret) => secret.name === id) ?? null;
});

watch(
  () => target.value?.kind ?? '',
  (kind) => {
    if (kind === 'secret') void settings.loadSecrets();
  },
  { immediate: true },
);

const draft = useConnectionEditorDraft<SecretDraftValue, SecretDTO>({
  kind: 'secret',
  target,
  entity,
  toValue: secretDraftFromEntity,
  emptyValue: emptySecretDraft,
  adopt: adoptSecretDraft,
  load: async () => {
    await settings.loadSecrets(true);
    if (settings.secretsError) throw settings.secretsError;
    const id = entityId.value;
    const fresh = id ? settings.secrets.find((secret) => secret.name === id) : null;
    if (!fresh) throw { message: `Secret "${id || 'unknown'}" was not found.`, code: 'not_found' };
    return secretEchoFromSecret(fresh);
  },
  create: async (value) => {
    const outcome = await settings.putSecret(value.name.trim(), buildSecretPutBody(value));
    if (!outcome.ok) {
      throw secretSaveFailure(outcome.error, target.value?.draftId ?? '');
    }
    return { id: outcome.value.name, echo: secretEchoFromSecret(outcome.value) };
  },
  update: async (id, value) => {
    const outcome = await settings.putSecret(id, buildSecretPutBody(value));
    if (!outcome.ok) throw secretSaveFailure(outcome.error, id);
    return secretEchoFromSecret(outcome.value);
  },
});

const value = computed<SecretDraftValue | null>(() => draft.value.value);

const loadError = computed(() => settings.secretsError?.message ?? 'Failed to load secrets.');
const loadState = computed<'ready' | 'loading' | 'error' | 'missing'>(() => {
  if (!target.value) return 'missing';
  if (value.value) return 'ready';
  if (settings.secretsError) return 'error';
  if (settings.secretsLoading || !settings.secretsLoaded) return 'loading';
  if (creating.value) return 'loading';
  if (entity.value && !value.value) return 'loading';
  return 'missing';
});
const missingText = computed(() =>
  creating.value
    ? 'Secret draft could not be opened.'
    : `Secret "${entityId.value || 'unknown'}" was not found.`,
);

function retryLoad(): void {
  void settings.loadSecrets(true);
}

const title = computed(() => {
  const label =
    value.value?.name.trim() ||
    entity.value?.name ||
    (creating.value ? 'new secret' : entityId.value);
  return `Secret: ${label || 'secret'}`;
});

const issues = computed(() =>
  value.value
    ? validateSecretDraft(value.value, {
        creating: creating.value,
        existingNames: settings.secrets.map((secret) => secret.name),
      })
    : [],
);
const fieldErrors = computed<Record<string, string>>(() => {
  const map: Record<string, string> = {};
  for (const issue of issues.value) {
    if (!(issue.path in map)) map[issue.path] = issue.message;
  }
  return map;
});
const duplicateDraftError = computed(() =>
  draft.error.value?.code === 'duplicate_name' ? draft.error.value : null,
);

function fieldError(field: string): string {
  const duplicate = field === 'name' ? (duplicateDraftError.value?.message ?? '') : '';
  return duplicate || fieldErrors.value[field] || '';
}

const saveDisabled = computed(
  () => issues.value.length > 0 || duplicateDraftError.value !== null || draft.saving.value,
);
const saveLabel = computed(() => (creating.value ? 'Create secret' : 'Save'));
const footerError = computed(() => draft.error.value?.message ?? '');
const conflictMessage = computed(() => {
  const conflict = draft.conflict.value;
  return conflict ? { message: conflict.message, current: conflict.current } : null;
});
const destructive = computed(() =>
  creating.value ? undefined : { id: 'delete', label: 'Delete secret' },
);

function asText(next: unknown): string {
  return next === null || next === undefined ? '' : String(next);
}

function updateDraft(mutator: (prev: SecretDraftValue) => SecretDraftValue): void {
  draft.clearError();
  draft.update(mutator);
}

function setName(next: unknown): void {
  if (!creating.value) return;
  updateDraft((prev) => ({ ...prev, name: asText(next) }));
}

function setAccount(next: unknown): void {
  updateDraft((prev) => ({ ...prev, account: asText(next) }));
}

function setValue(next: unknown): void {
  updateDraft((prev) => ({ ...prev, value: asText(next) }));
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

const deletion = useConnectionDeleteAction({
  entityId,
  revision: draft.revision,
  remove: (id) => settings.deleteSecret(id),
  closeDraft: () => {
    draft.close({ discard: true });
  },
  clearSelection: () => {
    connections.clearSelection();
  },
  fallbackMessage: 'Failed to delete secret',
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

const deleteMessage = computed(() => {
  const label = value.value?.name.trim() || entityId.value || 'secret';
  return `Delete secret "${label}"? This cannot be undone.`;
});
</script>

<template>
  <EntityEditorShell
    kind="secret"
    :title="title"
    :load-state="loadState"
    :load-error="loadError"
    :missing-text="missingText"
    :dirty="draft.dirty.value"
    :saving="draft.saving.value"
    :save-disabled="saveDisabled"
    :save-label="saveLabel"
    :stale="draft.stale.value"
    :error="footerError"
    :conflict="conflictMessage"
    :destructive="destructive"
    @save="handleSave"
    @cancel="handleCancel"
    @reload="handleReload"
    @overwrite="handleOverwrite"
    @destructive="requestDelete"
    @retry-load="retryLoad"
  >
    <template v-slot:default>
      <div
        v-if="value"
        data-secret-editor
        :data-secret-id="entityId"
        class="flex min-w-0 flex-col gap-3"
      >
        <form class="flex min-w-0 flex-col gap-3" novalidate @submit.prevent="handleSave">
          <UCard
            as="section"
            class="min-w-0 shrink-0"
            :ui="{ header: 'px-3 py-2 sm:px-4', body: 'flex min-w-0 flex-col gap-3 p-3 sm:p-4' }"
          >
            <template #header>
              <h3 class="m-0 text-sm font-semibold text-highlighted">Secret details</h3>
            </template>
            <UFormField label="Name" name="name" required
              :error="fieldError('name') || undefined">
              <UInput
                data-secret-name
                :model-value="value.name"
                :readonly="!creating"
                :aria-readonly="!creating ? 'true' : undefined"
                placeholder="Secret name"
                class="w-full"
                @update:model-value="setName"
              />
              <template #error v-if="fieldError('name')">
                <p
                  data-secret-field-error="name"
                  class="m-0 text-xs text-error"
                  role="alert"
                >
                  {{ fieldError('name') }}
                </p>
              </template>
            </UFormField>
            <UFormField
              label="Account"
              name="account"
              help="Optional account metadata sent explicitly with the secret; blank lets the server normalize it."
            >
              <UInput
                data-secret-account
                :model-value="value.account"
                placeholder="Account"
                class="w-full"
                @update:model-value="setAccount"
              />
            </UFormField>

            <UFormField
              label="Secret value"
              name="value"
              required
              help="Write-only: the stored value is never displayed. Enter a new value to create or replace this secret."
              :error="fieldError('value') || undefined">
              <UInput
                data-secret-value
                type="password"
                autocomplete="new-password"
                :model-value="value.value"
                placeholder="Enter secret value"
                class="w-full"
                @update:model-value="setValue"
              />
              <template #error v-if="fieldError('value')">
                <p
                  data-secret-field-error="value"
                  class="m-0 text-xs text-error"
                  role="alert"
                >
                  {{ fieldError('value') }}
                </p>
              </template>
            </UFormField>
            <p data-secret-write-only class="text-xs text-muted">
              Secret values are write-only. They are sent once and never returned by the server or listed here.
            </p>
            </UCard>
        </form>
      </div>
    </template>
  </EntityEditorShell>

  <ConfirmDialog
    :open="deleteOpen"
    title="Delete secret"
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
