<script setup lang="ts">
// Connection editor (`connection.editor` entityKind='connection'): API binding,
// type, model, tokenizer, context/concurrency limits, chat/image options,
// scroll/party/provider-routing/extra-header JSON objects, read-only
// `cache_identity`, derived effective concurrency = min(API max, connection
// max), and read-only assigned role-default summary. Full-payload create/update,
// footer Test action (secondary slot, disabled with visible reason while
// creating/dirty/saving), and ConfirmDialog delete with inline failure errors.
import { computed, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import ObjectJsonField from '@/components/library/editors/ObjectJsonField.vue';
import EntityEditorShell from '@/components/library/editors/EntityEditorShell.vue';
import type { SurfaceContext } from '@/surfaces/types';
import {
  CONNECTION_SCROLL_CACHE_BILLING_MODES,
  CONNECTION_SCROLL_CACHE_KEEPALIVE_MODES,
  apiDisplayName,
  assignedRoleLabels,
  buildConnectionCreateBody,
  buildConnectionUpdateBody,
  connectionDraftFromEntity,
  connectionScrollCacheValue,
  effectiveConcurrency,
  emptyConnectionDraft,
  setConnectionScrollCacheValue,
  useConnectionsStore,
  useSettingsStore,
  validateConnectionDraft,
} from '@/stores';
import type { ConnectionDraftValue } from '@/stores';
import type { ConnectionDTO } from '@/contracts/wire.generated';
import {
  adoptConnectionDraft,
  connectionEchoFromConnection,
  connectionSaveFailure,
  normalizeConnectionEditorContext,
  useConnectionDeleteAction,
  useConnectionEditorDraft,
  useConnectionNumberField,
  useConnectionTestAction,
  useObjectJsonValidation,
} from './connection-editor-draft';

const props = defineProps<{ context?: SurfaceContext }>();

const settings = useSettingsStore();
const connections = useConnectionsStore();

type ConnectionJsonField =
  | 'options'
  | 'scroll'
  | 'party'
  | 'provider_config'
  | 'extra_headers';

const target = computed(() => {
  const normalized = normalizeConnectionEditorContext(props.context);
  return normalized && normalized.kind === 'connection' ? normalized : null;
});
const creating = computed(() => target.value?.creating === true);
const entityId = computed(() =>
  target.value && !target.value.creating ? target.value.entityId : '',
);
const entity = computed<ConnectionDTO | null>(() => {
  const id = entityId.value;
  if (!id) return null;
  return settings.connectionById(id) ?? null;
});

watch(
  () => target.value?.kind ?? '',
  (kind) => {
    if (kind === 'connection') {
      void settings.ensureLoaded();
      void settings.loadApis();
    }
  },
  { immediate: true },
);

const draft = useConnectionEditorDraft<ConnectionDraftValue, ConnectionDTO>({
  kind: 'connection',
  target,
  entity,
  toValue: connectionDraftFromEntity,
  emptyValue: emptyConnectionDraft,
  adopt: adoptConnectionDraft,
  load: async () => {
    await Promise.all([settings.refresh(), settings.loadApis(true)]);
    if (settings.error) throw settings.error;
    if (settings.apisError) throw settings.apisError;
    const id = entityId.value;
    const fresh = id ? settings.connectionById(id) : undefined;
    if (!fresh) {
      throw { message: `Connection "${id || 'unknown'}" was not found.`, code: 'not_found' };
    }
    return connectionEchoFromConnection(fresh);
  },
  create: async (value) => {
    const outcome = await settings.createConnection(buildConnectionCreateBody(value));
    if (!outcome.ok) {
      throw connectionSaveFailure(outcome.error, target.value?.draftId ?? '');
    }
    return { id: outcome.value.id, echo: connectionEchoFromConnection(outcome.value) };
  },
  update: async (id, value, expectedRevision) => {
    const outcome = await settings.updateConnection(
      id,
      buildConnectionUpdateBody(value, expectedRevision),
    );
    if (!outcome.ok) throw connectionSaveFailure(outcome.error, id);
    return connectionEchoFromConnection(outcome.value);
  },
});

const value = computed<ConnectionDraftValue | null>(() => draft.value.value);

const loadError = computed(
  () => settings.error?.message ?? settings.apisError?.message ?? 'Failed to load connections.',
);
const loadState = computed<'ready' | 'loading' | 'error' | 'missing'>(() => {
  if (!target.value) return 'missing';
  if (value.value) return 'ready';
  if (settings.error || settings.apisError) return 'error';
  if (!settings.loaded || !settings.apisLoaded) return 'loading';
  if (settings.loading || settings.apisLoading) return 'loading';
  if (creating.value) return 'loading';
  if (entity.value && !value.value) return 'loading';
  return 'missing';
});
const missingText = computed(() =>
  creating.value
    ? 'Connection draft could not be opened.'
    : `Connection "${entityId.value || 'unknown'}" was not found.`,
);

function retryLoad(): void {
  void settings.refresh();
  void settings.loadApis(true);
}

const title = computed(() => {
  const label =
    value.value?.name.trim() ||
    entity.value?.name.trim() ||
    (creating.value ? 'new connection' : entityId.value);
  return `Connection: ${label || 'connection'}`;
});

// --- Fields -----------------------------------------------------------------

const contextSizeField = useConnectionNumberField({
  value: () => value.value?.context_size ?? null,
  set: (next) => {
    if (!value.value) return;
    draft.clearError();
    draft.update((prev) => ({ ...prev, context_size: next }));
  },
});
const maxConcurrencyField = useConnectionNumberField({
  value: () => value.value?.max_concurrency ?? null,
  set: (next) => {
    if (!value.value) return;
    draft.clearError();
    draft.update((prev) => ({ ...prev, max_concurrency: next }));
  },
});

const jsonValidation = useObjectJsonValidation<ConnectionJsonField>({
  options: 'Options',
  scroll: 'Scroll',
  party: 'Party',
  provider_config: 'Provider routing',
  extra_headers: 'Extra headers',
});

function asText(next: unknown): string {
  return next === null || next === undefined ? '' : String(next);
}

function updateDraft(mutator: (prev: ConnectionDraftValue) => ConnectionDraftValue): void {
  draft.clearError();
  draft.update(mutator);
}

function setName(next: unknown): void {
  updateDraft((prev) => ({ ...prev, name: asText(next) }));
}
function setApiId(next: unknown): void {
  updateDraft((prev) => ({ ...prev, api_id: asText(next) }));
}
function setType(next: unknown): void {
  updateDraft((prev) => ({ ...prev, type: asText(next) }));
}
function setModel(next: unknown): void {
  updateDraft((prev) => ({ ...prev, model: asText(next) }));
}
function setTokenizer(next: unknown): void {
  updateDraft((prev) => ({ ...prev, tokenizer: asText(next) }));
}

// Typed prompt-cache modes write inside the scroll override at
// `scroll.cache.billing_mode` / `scroll.cache.keepalive`; the unset sentinel
// maps to the empty string in the draft, so the server default (payg/auto)
// applies and no key is sent.
const SCROLL_CACHE_UNSET_VALUE = '__unset__';
const billingModeItems = [
  { label: 'Not set (server default)', value: SCROLL_CACHE_UNSET_VALUE },
  ...CONNECTION_SCROLL_CACHE_BILLING_MODES.map((mode) => ({
    label:
      mode === 'subscription'
        ? 'Subscription / credit (subscription)'
        : 'Pay as you go (payg)',
    value: mode,
  })),
];
const keepaliveItems = [
  { label: 'Not set (server default)', value: SCROLL_CACHE_UNSET_VALUE },
  ...CONNECTION_SCROLL_CACHE_KEEPALIVE_MODES.map((mode) => ({
    label: mode === 'off' ? 'Off' : 'Auto',
    value: mode,
  })),
];
function cacheModeSelectValue(raw: string): string {
  return raw.length > 0 ? raw : SCROLL_CACHE_UNSET_VALUE;
}
const billingMode = computed(() =>
  value.value
    ? cacheModeSelectValue(connectionScrollCacheValue(value.value.scroll, 'billing_mode'))
    : SCROLL_CACHE_UNSET_VALUE,
);
const keepaliveMode = computed(() =>
  value.value
    ? cacheModeSelectValue(connectionScrollCacheValue(value.value.scroll, 'keepalive'))
    : SCROLL_CACHE_UNSET_VALUE,
);
function cacheModeDraftValue(next: unknown): string {
  const text = asText(next);
  return text === SCROLL_CACHE_UNSET_VALUE ? '' : text;
}
function setBillingMode(next: unknown): void {
  updateDraft((prev) => ({
    ...prev,
    scroll: setConnectionScrollCacheValue(prev.scroll, 'billing_mode', cacheModeDraftValue(next)),
  }));
}
function setKeepaliveMode(next: unknown): void {
  updateDraft((prev) => ({
    ...prev,
    scroll: setConnectionScrollCacheValue(prev.scroll, 'keepalive', cacheModeDraftValue(next)),
  }));
}

function setJsonField(
  field: 'options' | 'scroll' | 'party' | 'provider_config',
  next: Record<string, unknown> | undefined,
): void {
  updateDraft((prev) => ({ ...prev, [field]: next ?? {} }));
}
function setExtraHeaders(next: Record<string, unknown> | undefined): void {
  updateDraft((prev) => ({
    ...prev,
    extra_headers: (next ?? {}) as Record<string, string>,
  }));
}
function onJsonInvalid(field: ConnectionJsonField, errors: string[]): void {
  jsonValidation.setErrors(field, errors);
}

const apiItems = computed(() => {
  const items: Array<{ label: string; value: string }> = settings.apis.map((api) => ({
    label: apiDisplayName(api),
    value: api.id,
  }));
  const current = value.value?.api_id.trim() ?? '';
  if (current && !items.some((item) => item.value === current)) {
    items.push({ label: `${current} (not found)`, value: current });
  }
  return items;
});
const apisEmpty = computed(() => settings.apisLoaded && settings.apis.length === 0);
const typeItems = [
  { label: 'Chat', value: 'chat' },
  { label: 'Image', value: 'image' },
];
const optionsLabel = computed(() =>
  value.value?.type === 'image' ? 'Image options (JSON)' : 'Chat options (JSON)',
);

const cacheIdentityText = computed(() => {
  if (creating.value) return 'Assigned after save';
  const identity = entity.value?.cache_identity?.trim() ?? '';
  return identity.length > 0 ? identity : 'Not assigned';
});

const selectedApi = computed(() => {
  const id = value.value?.api_id.trim() ?? '';
  if (!id) return null;
  return settings.apis.find((api) => api.id === id) ?? null;
});
const effectiveConf = computed(() =>
  effectiveConcurrency(
    selectedApi.value?.max_concurrency ?? null,
    value.value?.max_concurrency ?? null,
  ),
);
const effectiveValue = computed(() =>
  effectiveConf.value.value === null ? '' : String(effectiveConf.value.value),
);

const roleStarLabels = computed<string[]>(() => {
  if (creating.value) return [];
  const id = entityId.value;
  if (!id) return [];
  return assignedRoleLabels(id, settings.effectiveValues);
});

// --- Validation --------------------------------------------------------------

const issues = computed(() =>
  value.value ? validateConnectionDraft(value.value, { apis: settings.apis }) : [],
);
const coreFieldErrors = computed<Record<string, string>>(() => {
  const map: Record<string, string> = {};
  for (const issue of issues.value) {
    if (!(issue.path in map)) map[issue.path] = issue.message;
  }
  return map;
});
const activeNumericErrors = computed<Record<string, string>>(() => {
  const out: Record<string, string> = {};
  if (contextSizeField.error.value) out.context_size = contextSizeField.error.value;
  if (maxConcurrencyField.error.value) out.max_concurrency = maxConcurrencyField.error.value;
  return out;
});
const hasNumericError = computed(() => Object.keys(activeNumericErrors.value).length > 0);
const duplicateDraftError = computed(() =>
  draft.error.value?.code === 'duplicate_name' ? draft.error.value : null,
);

function fieldError(field: string): string {
  const duplicate = field === 'name' ? (duplicateDraftError.value?.message ?? '') : '';
  return duplicate || activeNumericErrors.value[field] || coreFieldErrors.value[field] || '';
}

const saveDisabled = computed(
  () =>
    issues.value.length > 0 ||
    jsonValidation.invalid.value ||
    hasNumericError.value ||
    duplicateDraftError.value !== null ||
    draft.saving.value,
);
const footerError = computed(
  () => draft.error.value?.message ?? (jsonValidation.invalid.value ? jsonValidation.footerMessage() : ''),
);
const conflictMessage = computed(() => {
  const conflict = draft.conflict.value;
  return conflict ? { message: conflict.message, current: conflict.current } : null;
});
const destructive = computed(() =>
  creating.value ? undefined : { id: 'delete', label: 'Delete connection' },
);

// --- Test action -------------------------------------------------------------

const testAction = useConnectionTestAction({
  kind: 'connection',
  entityId,
  creating,
  dirty: draft.dirty,
  saving: draft.saving,
  test: (id) => settings.testConnection(id),
});
const { testing, resultText, resultOk, disabled: testDisabled, reason: testReason, runTest } = testAction;

// --- Footer / delete ---------------------------------------------------------

async function handleSave(): Promise<void> {
  if (saveDisabled.value) return;
  testAction.clear();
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
  remove: (id, expectedRevision) => settings.deleteConnection(id, expectedRevision),
  closeDraft: () => {
    draft.close({ discard: true });
  },
  clearSelection: () => {
    connections.clearSelection();
  },
  fallbackMessage: 'Failed to delete connection',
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
  const label = value.value?.name.trim() || entityId.value || 'Connection';
  return `Delete connection "${label}"? Chats and defaults referencing it block deletion. This cannot be undone.`;
});
</script>

<template>
  <EntityEditorShell
    kind="connection"
    :title="title"
    :load-state="loadState"
    :load-error="loadError"
    :missing-text="missingText"
    :dirty="draft.dirty.value"
    :saving="draft.saving.value"
    :save-disabled="saveDisabled"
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
    <template #footer-actions>
      <div data-editor-test-group class="flex min-w-0 flex-wrap items-center gap-2">
        <span
          v-if="testReason"
          data-editor-test-reason
          class="min-w-0 text-xs text-muted"
          role="status"
        >
          {{ testReason }}
        </span>
        <UButton
          data-editor-test
          label="Test"
          color="neutral"
          variant="subtle"
          size="sm"
          :loading="testing"
          :disabled="testDisabled"
          @click="runTest"
         class="min-h-11 min-w-11"/>
      </div>
    </template>

    <template v-slot:default>
      <div
        v-if="value"
        data-connection-editor
        :data-connection-id="entityId"
        class="flex min-w-0 flex-col gap-4"
      >
        <UAlert
          v-if="resultText"
          data-editor-test-result
          :data-test-outcome="resultOk === true ? 'success' : 'failure'"
          :color="resultOk === true ? 'success' : 'error'"
          variant="subtle"
          :title="resultText"
          :role="resultOk === true ? 'status' : 'alert'"
        />

        <form class="flex min-w-0 flex-col gap-4" novalidate @submit.prevent="handleSave">
          <section class="flex min-w-0 flex-col gap-3">
            <h3 class="text-sm font-semibold text-highlighted">Basics</h3>

            <UFormField label="Name" name="name" required>
              <UInput
                data-connection-name
                :model-value="value.name"
                placeholder="Connection name"
                class="w-full"
                @update:model-value="setName"
              />
            </UFormField>
            <p
              v-if="fieldError('name')"
              data-connection-field-error="name"
              class="text-xs text-error"
              role="alert"
            >
              {{ fieldError('name') }}
            </p>

            <UFormField
              label="API endpoint"
              name="api_id"
              required
              :help="apisEmpty ? 'No APIs exist yet. Create an API before configuring a connection.' : 'Bind this connection to a configured API endpoint.'"
            >
              <USelect
                data-connection-api-id
                :items="apiItems"
                :model-value="value.api_id"
                placeholder="Select an API"
                aria-label="API endpoint"
                class="w-full sm:w-80"
                @update:model-value="setApiId"
              />
            </UFormField>
            <p v-if="apisEmpty" data-connection-apis-empty class="text-xs text-warning">
              No APIs exist yet. Create an API first.
            </p>
            <p
              v-if="fieldError('api_id')"
              data-connection-field-error="api_id"
              class="text-xs text-error"
              role="alert"
            >
              {{ fieldError('api_id') }}
            </p>

            <UFormField
              label="Type"
              name="type"
              required
              help="Changing type requires options compatible with the new type; options are sent on every update."
            >
              <USelect
                data-connection-type
                :items="typeItems"
                :model-value="value.type"
                aria-label="Connection type"
                class="w-full sm:w-48"
                @update:model-value="setType"
              />
            </UFormField>
            <p
              v-if="fieldError('type')"
              data-connection-field-error="type"
              class="text-xs text-error"
              role="alert"
            >
              {{ fieldError('type') }}
            </p>

            <UFormField label="Model" name="model" required>
              <UInput
                data-connection-model
                :model-value="value.model"
                placeholder="Model id"
                class="w-full"
                @update:model-value="setModel"
              />
            </UFormField>
            <p
              v-if="fieldError('model')"
              data-connection-field-error="model"
              class="text-xs text-error"
              role="alert"
            >
              {{ fieldError('model') }}
            </p>

            <UFormField
              label="Tokenizer"
              name="tokenizer"
              help="Optional tokenizer name (letters, digits, _, -, .; max 64 characters)."
            >
              <UInput
                data-connection-tokenizer
                :model-value="value.tokenizer"
                placeholder="Optional tokenizer"
                class="w-full sm:w-64"
                @update:model-value="setTokenizer"
              />
            </UFormField>
            <p
              v-if="fieldError('tokenizer')"
              data-connection-field-error="tokenizer"
              class="text-xs text-error"
              role="alert"
            >
              {{ fieldError('tokenizer') }}
            </p>

            <div class="flex flex-wrap gap-3">
              <div class="flex min-w-0 flex-1 basis-32 flex-col gap-1">
                <UFormField label="Context size" name="context_size" required>
                  <UInput
                    data-connection-context-size
                    type="text"
                    inputmode="numeric"
                    :model-value="contextSizeField.text.value"
                    placeholder="8192"
                    class="w-full"
                    @update:model-value="contextSizeField.onInput"
                  />
                </UFormField>
                <p
                  v-if="fieldError('context_size')"
                  data-connection-field-error="context_size"
                  class="text-xs text-error"
                  role="alert"
                >
                  {{ fieldError('context_size') }}
                </p>
              </div>
              <div class="flex min-w-0 flex-1 basis-32 flex-col gap-1">
                <UFormField label="Max concurrency" name="max_concurrency" required>
                  <UInput
                    data-connection-max-concurrency
                    type="text"
                    inputmode="numeric"
                    :model-value="maxConcurrencyField.text.value"
                    placeholder="2"
                    class="w-full"
                    @update:model-value="maxConcurrencyField.onInput"
                  />
                </UFormField>
                <p
                  v-if="fieldError('max_concurrency')"
                  data-connection-field-error="max_concurrency"
                  class="text-xs text-error"
                  role="alert"
                >
                  {{ fieldError('max_concurrency') }}
                </p>
              </div>
            </div>
          </section>

          <section class="flex min-w-0 flex-col gap-3">
            <h3 class="text-sm font-semibold text-highlighted">Derived</h3>
            <div class="flex min-w-0 flex-col gap-1">
              <span class="text-sm font-medium text-highlighted">Effective concurrency</span>
              <p
                data-connection-effective-concurrency
                :data-value="effectiveValue"
                :data-source="effectiveConf.source"
                class="text-sm text-default"
              >
                {{ effectiveConf.label }}
              </p>
              <p class="text-xs text-muted">
                Derived display only: min(API max, connection max); the server enforces concurrency.
              </p>
            </div>
            <div class="flex min-w-0 flex-col gap-1">
              <span class="text-sm font-medium text-highlighted">Cache identity</span>
              <p
                data-connection-cache-identity
                class="break-all font-mono text-sm text-default"
              >
                {{ cacheIdentityText }}
              </p>
              <p class="text-xs text-muted">Server-computed and read-only; never editable or sent.</p>
            </div>
            <div data-connection-role-stars class="flex min-w-0 flex-col gap-1">
              <span class="text-sm font-medium text-highlighted">Default roles</span>
              <p
                v-if="creating || roleStarLabels.length === 0"
                data-connection-role-stars-empty
                class="text-xs text-muted"
              >
                No default roles
              </p>
              <div v-else class="flex flex-wrap gap-1">
                <UBadge
                  v-for="label in roleStarLabels"
                  :key="label"
                  color="neutral"
                  variant="subtle"
                  size="sm"
                >
                  {{ label }}
                </UBadge>
              </div>
            </div>
          </section>

          <section class="flex min-w-0 flex-col gap-3">
            <h3 class="text-sm font-semibold text-highlighted">Configuration JSON</h3>

            <div class="flex min-w-0 flex-col gap-1">
              <UFormField
                :label="optionsLabel"
                name="options"
                help="Type-specific generation options object; unknown nested keys are preserved."
              >
                <ObjectJsonField
                  field-key="options"
                  :aria-label="optionsLabel"
                  :model-value="value.options"
                  @update:model-value="(next) => setJsonField('options', next)"
                  @update:invalid="(errors) => onJsonInvalid('options', errors)"
                />
              </UFormField>
              <p
                v-if="fieldError('options')"
                data-connection-field-error="options"
                class="text-xs text-error"
                role="alert"
              >
                {{ fieldError('options') }}
              </p>
            </div>

            <div class="flex flex-wrap gap-3">
              <div class="flex min-w-0 flex-1 basis-48 flex-col gap-1">
                <UFormField
                  label="Billing mode"
                  name="scroll.cache.billing_mode"
                  help="Per connection/plan. Subscription/credit plans that bill cached tokens as full input disable keepalive/probes; unset uses the server default (payg)."
                >
                  <USelect
                    data-connection-billing-mode
                    :items="billingModeItems"
                    :model-value="billingMode"
                    aria-label="Connection billing mode"
                    class="w-full sm:w-64"
                    @update:model-value="setBillingMode"
                  />
                </UFormField>
                <p
                  v-if="fieldError('scroll.cache.billing_mode')"
                  data-connection-field-error="scroll.cache.billing_mode"
                  class="text-xs text-error"
                  role="alert"
                >
                  {{ fieldError('scroll.cache.billing_mode') }}
                </p>
              </div>
              <div class="flex min-w-0 flex-1 basis-48 flex-col gap-1">
                <UFormField
                  label="Cache keepalive"
                  name="scroll.cache.keepalive"
                  help="Unset uses the server default (auto). Off sends no probe/refresh keepalive calls for this connection."
                >
                  <USelect
                    data-connection-keepalive
                    :items="keepaliveItems"
                    :model-value="keepaliveMode"
                    aria-label="Connection cache keepalive"
                    class="w-full sm:w-64"
                    @update:model-value="setKeepaliveMode"
                  />
                </UFormField>
                <p
                  v-if="fieldError('scroll.cache.keepalive')"
                  data-connection-field-error="scroll.cache.keepalive"
                  class="text-xs text-error"
                  role="alert"
                >
                  {{ fieldError('scroll.cache.keepalive') }}
                </p>
              </div>
            </div>

            <div class="flex min-w-0 flex-col gap-1">
              <UFormField
                label="Scroll (JSON)"
                name="scroll"
                help="Scroll profile overrides object. The typed billing/keepalive controls above write cache.billing_mode/cache.keepalive; the advanced cache override (profile, bands, capabilities, pricing, economics) stays editable here under cache.override."
              >
                <ObjectJsonField
                  field-key="scroll"
                  aria-label="Scroll JSON"
                  :model-value="value.scroll"
                  @update:model-value="(next) => setJsonField('scroll', next)"
                  @update:invalid="(errors) => onJsonInvalid('scroll', errors)"
                />
              </UFormField>
              <p
                v-if="fieldError('scroll')"
                data-connection-field-error="scroll"
                class="text-xs text-error"
                role="alert"
              >
                {{ fieldError('scroll') }}
              </p>
            </div>

            <div class="flex min-w-0 flex-col gap-1">
              <UFormField
                label="Party (JSON)"
                name="party"
                help="Party configuration object."
              >
                <ObjectJsonField
                  field-key="party"
                  aria-label="Party JSON"
                  :model-value="value.party"
                  @update:model-value="(next) => setJsonField('party', next)"
                  @update:invalid="(errors) => onJsonInvalid('party', errors)"
                />
              </UFormField>
              <p
                v-if="fieldError('party')"
                data-connection-field-error="party"
                class="text-xs text-error"
                role="alert"
              >
                {{ fieldError('party') }}
              </p>
            </div>

            <div class="flex min-w-0 flex-col gap-1">
              <UFormField
                label="Provider routing (JSON)"
                name="provider_config"
                help="Provider routing configuration object."
              >
                <ObjectJsonField
                  field-key="provider_config"
                  aria-label="Provider routing JSON"
                  :model-value="value.provider_config"
                  @update:model-value="(next) => setJsonField('provider_config', next)"
                  @update:invalid="(errors) => onJsonInvalid('provider_config', errors)"
                />
              </UFormField>
              <p
                v-if="fieldError('provider_config')"
                data-connection-field-error="provider_config"
                class="text-xs text-error"
                role="alert"
              >
                {{ fieldError('provider_config') }}
              </p>
            </div>

            <div class="flex min-w-0 flex-col gap-1">
              <UFormField
                label="Extra headers (JSON)"
                name="extra_headers"
                help="JSON object mapping header names to string values."
              >
                <ObjectJsonField
                  field-key="extra_headers"
                  aria-label="Connection extra headers JSON"
                  :model-value="value.extra_headers"
                  @update:model-value="setExtraHeaders"
                  @update:invalid="(errors) => onJsonInvalid('extra_headers', errors)"
                />
              </UFormField>
              <p
                v-if="fieldError('extra_headers')"
                data-connection-field-error="extra_headers"
                class="text-xs text-error"
                role="alert"
              >
                {{ fieldError('extra_headers') }}
              </p>
            </div>
          </section>
        </form>
      </div>
    </template>
  </EntityEditorShell>

  <ConfirmDialog
    :open="deleteOpen"
    title="Delete connection"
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
