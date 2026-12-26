<script setup lang="ts">
// Secret editor (`connection.editor` entityKind='secret'): write-only value
// (never prefilled/returned/displayed in lists). A stored secret shows a
// masked "key saved" state; the value (and account, which is written with it)
// is asked for only after Replace key. Editable name on create (duplicate
// existing name validation), read-only name on update, Save/Cancel/Reload/Overwrite/Delete via
// EntityEditorShell + shared drafts store, and ConfirmDialog delete with
// inline failure errors in the confirm dialog.
import { computed, ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import FormField from '@/components/container/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import FormSection from '@/components/container/FormSection.vue';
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
const accountHelp =
  'Tells your provider accounts apart, so each keeps its own prompt cache. Keys with the same label, or none, count as one account. Letters and numbers only.';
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

// A stored value is never loaded, so the input appears only on request (or
// while a typed replacement is still unsaved, e.g. after a failed save).
const replaceRequested = ref(false);
const valueTouched = ref(false);
const replacing = computed(
  () => !creating.value && (replaceRequested.value || (value.value?.value ?? '').length > 0),
);
const askValue = computed(() => creating.value || replacing.value);

function resetReplace(): void {
  replaceRequested.value = false;
  valueTouched.value = false;
}

watch(() => target.value?.draftId, resetReplace);

function startReplace(): void {
  replaceRequested.value = true;
}

function keepCurrent(): void {
  resetReplace();
  updateDraft((prev) => ({
    ...prev,
    value: '',
    account: entity.value?.account ?? prev.account,
  }));
}

const issues = computed(() =>
  value.value
    ? validateSecretDraft(value.value, {
        creating: creating.value,
        replacing: replacing.value,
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
  if (field === 'value' && !valueTouched.value) return '';
  // An untouched new form asks for nothing yet.
  if (creating.value && !draft.dirty.value) return '';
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
  valueTouched.value = true;
  updateDraft((prev) => ({ ...prev, value: asText(next) }));
}

async function handleSave(): Promise<void> {
  if (saveDisabled.value) return;
  const result = await draft.save();
  if (result.ok) resetReplace();
}

async function handleReload(): Promise<void> {
  if (draft.saving.value) return;
  await draft.reload();
  resetReplace();
}

async function handleOverwrite(): Promise<void> {
  if (draft.saving.value) return;
  await draft.overwrite();
}

async function handleCancel(): Promise<void> {
  await draft.cancel();
  resetReplace();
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
  doneMessage: 'Secret deleted',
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
          <FormSection
            title="Secret details"
            class="max-w-2xl"
            body-class="flex min-w-0 flex-col gap-3"
          >
            <FormField label="Name" help="Shown where you choose a key. The key itself is never shown again." name="name" required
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
            </FormField>
            <FormField
              label="Account"
              name="account"
              :help="askValue ? accountHelp : `${accountHelp} Replace the key to change it.`"
            >
              <UInput
                data-secret-account
                :model-value="value.account"
                :readonly="!askValue"
                :aria-readonly="!askValue ? 'true' : undefined"
                placeholder="e.g. work"
                class="w-full"
                @update:model-value="setAccount"
              />
            </FormField>

            <FormField
              v-if="askValue"
              label="Secret value"
              group-label="Value"
              name="value"
              required
              help="Write-only: sent once, never shown again."
              :error="fieldError('value') || undefined">
              <div class="flex min-w-0 flex-wrap items-center gap-2">
                <UInput
                  data-secret-value
                  type="password"
                  autocomplete="new-password"
                  :model-value="value.value"
                  :placeholder="creating ? 'Enter secret value' : 'Enter the new value'"
                  class="min-w-0 flex-1 basis-48"
                  @update:model-value="setValue"
                />
                <UButton
                  v-if="replacing"
                  data-secret-keep
                  type="button"
                  label="Keep current key"
                  color="neutral"
                  variant="ghost"
                  class="touch-target"
                  @click="keepCurrent"
                />
              </div>
              <template #error v-if="fieldError('value')">
                <p
                  data-secret-field-error="value"
                  class="m-0 text-xs text-error"
                  role="alert"
                >
                  {{ fieldError('value') }}
                </p>
              </template>
            </FormField>
            <div v-else data-secret-stored class="flex min-w-0 flex-col gap-1">
              <span class="text-sm font-medium text-highlighted">Value</span>
              <div class="flex min-w-0 flex-wrap items-center gap-2">
                <span class="font-mono text-sm text-muted" aria-hidden="true">••••••••••••</span>
                <span class="text-sm text-muted">Key saved</span>
                <UButton
                  data-secret-replace
                  type="button"
                  label="Replace key"
                  color="neutral"
                  variant="outline"
                  size="sm"
                  class="touch-target"
                  @click="startReplace"
                />
              </div>
            </div>
            </FormSection>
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
