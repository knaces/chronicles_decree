<script setup lang="ts">
// Connection editor (`connection.editor` entityKind='connection'): API binding,
// type, model, tokenizer, context limit, advanced concurrency limit,
// chat/image/speech options (speech ones as typed fields),
// scroll/party/provider-routing/extra-header JSON objects, read-only
// `cache_identity`, derived effective concurrency = min(API max, connection
// max), and read-only assigned role-default summary. Full-payload create/update,
// footer Test action (secondary slot, disabled with visible reason while
// creating/dirty/saving), and ConfirmDialog delete with inline failure errors.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UInputNumber from '@nuxt/ui/components/InputNumber.vue';
import UInputMenu from '@nuxt/ui/components/InputMenu.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import ObjectJsonField from '@/components/library/editors/ObjectJsonField.vue';
import VoiceField from '@/components/speech/VoiceField.vue';
import EntityEditorShell from '@/components/library/editors/EntityEditorShell.vue';
import { icons } from '@/design/icons';
import type { SurfaceContext } from '@/surfaces/types';
import {
  CHAT_CONNECTION_ROLE,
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
  useSoundStore,
  validateConnectionDraft,
} from '@/stores';
import type { ConnectionDraftValue, StoreResult } from '@/stores';
import type { ConnectionDTO, ModelInfoDTO, TestConnectionResponse } from '@/contracts/wire.generated';
import {
  adoptConnectionDraft,
  connectionEchoFromConnection,
  connectionSaveFailure,
  normalizeConnectionEditorContext,
  useCreateProviderShortcut,
  useConnectionDeleteAction,
  useConnectionEditorDraft,
  useConnectionNumberField,
  useConnectionTestAction,
  useObjectJsonValidation,
} from './connection-editor-draft';

const props = defineProps<{ context?: SurfaceContext }>();

const settings = useSettingsStore();
const connections = useConnectionsStore();
const sound = useSoundStore();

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
const providerShortcut = useCreateProviderShortcut(target);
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
// Advanced disclosure for max concurrency + its derived effective display:
// creation drafts start at the shared default (see emptyConnectionDraft), so
// untouched drafts send it as-is. The disclosure auto-opens once when a
// max_concurrency error appears (see the watcher below); a manual close
// while errored sticks and the error badge on the toggle surfaces the
// hidden error instead.
const advancedOpen = ref(false);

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
  const type = asText(next);
  updateDraft((prev) => ({
    ...prev,
    type,
    // Speech has no context window, but every connection stores a size.
    context_size: type === 'tts' ? prev.context_size || SPEECH_CONTEXT_SIZE : prev.context_size,
  }));
}

// Typed speech options write into `options`; emptying one takes its key out.
const SPEECH_CONTEXT_SIZE = 4096;
const AUDIO_FORMAT_ITEMS = ['mp3', 'opus', 'aac', 'flac', 'wav'].map((format) => ({
  label: format === 'mp3' ? 'MP3 (default)' : format.toUpperCase(),
  value: format,
}));
const speechSpeed = computed(() => {
  const speed = value.value?.options.speed;
  return typeof speed === 'number' ? speed : null;
});

function speechOption(key: 'voice' | 'response_format' | 'instructions'): string {
  return asText(value.value?.options[key]);
}

function setSpeechOption(
  key: 'voice' | 'response_format' | 'speed' | 'instructions',
  next: string | number | null,
): void {
  if (!value.value) return;
  updateDraft((prev) => {
    const { [key]: _previous, ...options } = prev.options;
    return { ...prev, options: next === null || next === '' ? options : { ...options, [key]: next } };
  });
}
function setModel(next: unknown): void {
  updateDraft((prev) => ({ ...prev, model: asText(next) }));
}

// --- Model discovery ---------------------------------------------------------

const models = ref<ModelInfoDTO[]>([]);
const modelsLoading = ref(false);
const modelsStatus = ref('');
const modelsError = ref('');
let modelsRequest = 0;

const modelItems = computed(() =>
  models.value.map((model) => ({
    label: model.id,
    value: model.id,
    description: model.context_window
      ? `Context ${model.context_window.toLocaleString('en-US')}`
      : undefined,
    onSelect: () => applyModelInfo(model),
  })),
);

function resetModels(): void {
  modelsRequest += 1;
  models.value = [];
  modelsLoading.value = false;
  modelsStatus.value = '';
  modelsError.value = '';
}

// Some services list each kind of model apart: a list on screen is read again.
watch(
  () => [value.value?.api_id ?? '', value.value?.type ?? ''].join('\n'),
  () => {
    const listed = modelsLoading.value || modelsStatus.value !== '' || modelsError.value !== '';
    resetModels();
    if (listed) void fetchModels();
  },
);

async function fetchModels(): Promise<void> {
  const apiId = value.value?.api_id.trim() ?? '';
  if (!apiId || modelsLoading.value) return;
  resetModels();
  const request = modelsRequest;
  modelsLoading.value = true;
  const result = await settings.listApiModels(apiId, value.value?.type ?? 'chat');
  // The API or type changed while this was loading.
  if (request !== modelsRequest) return;
  modelsLoading.value = false;
  if (!result.ok) {
    modelsError.value = result.error?.message ?? 'Unable to fetch models.';
    return;
  }
  models.value = result.value.models;
  const count = models.value.length;
  modelsStatus.value = [
    count === 0
      ? 'The API returned no models; type the model id.'
      : `${count} ${count === 1 ? 'model' : 'models'} available.`,
    ...result.value.warnings,
  ].join(' ');
}

function applyModelInfo(model: ModelInfoDTO): void {
  const size = model.context_window ?? 0;
  if (size <= 0 || isSpeech.value) return;
  updateDraft((prev) => ({ ...prev, context_size: size }));
  modelsStatus.value = `Context size set to ${size.toLocaleString('en-US')} from ${model.id}.`;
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
  { label: 'Speech', value: 'tts' },
];
const isSpeech = computed(() => value.value?.type === 'tts');
const typeLabel = computed(
  () => typeItems.find((item) => item.value === value.value?.type)?.label ?? 'Chat',
);
const optionsLabel = computed(() => `${typeLabel.value} options (JSON)`);

// Mirrors the server's strict option structs (server/internal/provider/types.go).
const CHAT_OPTION_KEYS =
  'temperature, top_p, top_k, min_p, top_a, max_tokens, max_completion_tokens, frequency_penalty, presence_penalty, repetition_penalty, seed, stop, reasoning, reasoning_effort, thinking, include_reasoning, extra_params';
const IMAGE_OPTION_KEYS =
  'size, width, height, steps, cfg, negative_prompt, seed, n, quality, style, response_format, extra_params';
const SPEECH_OPTION_KEYS = 'voice, response_format, speed, instructions, extra_params';
const optionKeys = computed(() => {
  if (isSpeech.value) return SPEECH_OPTION_KEYS;
  return value.value?.type === 'image' ? IMAGE_OPTION_KEYS : CHAT_OPTION_KEYS;
});
const optionsHelp = computed(
  () =>
    `Accepted keys: ${optionKeys.value}. Unknown keys are rejected on save; put provider-specific ones inside extra_params.`,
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

const canSetDefault = computed(
  () =>
    !creating.value &&
    entity.value?.type === 'chat' &&
    settings.defaultConnectionForRole(CHAT_CONNECTION_ROLE) !== entityId.value,
);
const defaultBusy = ref(false);
const defaultError = ref('');

async function setAsDefault(): Promise<void> {
  if (!canSetDefault.value || defaultBusy.value) return;
  defaultBusy.value = true;
  defaultError.value = '';
  const result = await settings.setDefaultChatConnection(entityId.value);
  defaultBusy.value = false;
  if (!result.ok) {
    defaultError.value = result.error?.message ?? 'Unable to set the default connection.';
  }
}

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

// Auto-open Advanced exactly once per error appearance (empty -> message);
// a manual close while the same error persists is never overridden.
watch(
  () => fieldError('max_concurrency'),
  (next, previous) => {
    if (next && !previous) advancedOpen.value = true;
  },
);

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

// A speech connection is tested by hearing it: the saved one says a sentence
// with the voice in the field, so an edited voice needs no save first.
const testSentence = ref('');
const hearBlocked = computed(() => {
  if (entity.value?.type !== 'tts') return 'Save the connection to hear it';
  // Without a voice the saved connection would use its saved one.
  return entity.value.options?.voice && !speechOption('voice') ? 'Save to hear it without a voice' : '';
});
const canHear = computed(() => isSpeech.value && !hearBlocked.value);

async function testSpeech(connectionId: string): Promise<StoreResult<TestConnectionResponse>> {
  const started = performance.now();
  const result = await sound.previewVoice(
    { connectionId, voice: speechOption('voice'), text: testSentence.value },
    { fresh: true },
  );
  if (!result.ok) return result;
  if (!result.value) {
    return { ok: false, error: { code: 'cancelled', message: 'Stopped before the voice was heard.' } };
  }
  return { ok: true, value: { ok: true, latency_ms: performance.now() - started } };
}

const testAction = useConnectionTestAction({
  kind: 'connection',
  entityId,
  creating,
  dirty: computed(() => draft.dirty.value && !canHear.value),
  saving: draft.saving,
  test: (id) => (isSpeech.value ? testSpeech(id) : settings.testConnection(id)),
});
const { testing, resultText, resultOk, disabled: testDisabled, reason: testReason, runTest } = testAction;
const testNote = computed(() => {
  if (testReason.value || !canHear.value || !draft.dirty.value) return testReason.value;
  return 'Unsaved edits other than the voice are not tested.';
});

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
          v-if="testNote"
          data-editor-test-reason
          class="min-w-0 text-xs text-muted"
          role="status"
        >
          {{ testNote }}
        </span>
        <UButton
          data-editor-test
          :label="isSpeech ? 'Test (paid call)' : 'Test'"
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
          <UCard
            as="section"
            class="min-w-0 shrink-0"
            :ui="{ header: 'px-3 py-2 sm:px-4', body: 'grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] items-start gap-x-6 gap-y-3 p-3 sm:p-4' }"
          >
            <template #header>
              <h3 class="m-0 text-sm font-semibold text-highlighted">Basics</h3>
            </template>

            <UFormField label="Name" name="name" required
              :error="fieldError('name') || undefined">
              <UInput
                data-connection-name
                :model-value="value.name"
                placeholder="Connection name"
                class="w-full"
                @update:model-value="setName"
              />
              <template #error v-if="fieldError('name')">
                <p
                  data-connection-field-error="name"
                  class="m-0 text-xs text-error"
                  role="alert"
                >
                  {{ fieldError('name') }}
                </p>
              </template>
            </UFormField>
            <UFormField
              label="API endpoint"
              name="api_id"
              required
              :help="apisEmpty ? 'No APIs exist yet. Create an API before configuring a connection.' : 'Bind this connection to a configured API endpoint.'"
              :error="fieldError('api_id') || undefined">
              <USelect
                data-connection-api-id
                :items="apiItems"
                :model-value="value.api_id"
                placeholder="Select an API"
                aria-label="API endpoint"
                class="w-full max-w-80"
                @update:model-value="setApiId"
              />
              <template #error v-if="fieldError('api_id')">
                <p
                  data-connection-field-error="api_id"
                  class="m-0 text-xs text-error"
                  role="alert"
                >
                  {{ fieldError('api_id') }}
                </p>
              </template>
            </UFormField>
            <p v-if="apisEmpty" data-connection-apis-empty class="text-xs text-warning">
              No APIs exist yet. Create an API first.
            </p>
            <UButton
              v-if="providerShortcut.available"
              data-connection-create-api
              type="button"
              label="Create API"
              :icon="icons.plus"
              size="sm"
              color="neutral"
              variant="outline"
              class="min-h-11 self-start"
              @click="providerShortcut.create('api')"
            />
            <UFormField
              label="Type"
              name="type"
              required
              help="Changing type requires options compatible with the new type; options are sent on every update."
              :error="fieldError('type') || undefined">
              <USelect
                data-connection-type
                :items="typeItems"
                :model-value="value.type"
                aria-label="Connection type"
                class="w-full max-w-48"
                @update:model-value="setType"
              />
              <template #error v-if="fieldError('type')">
                <p
                  data-connection-field-error="type"
                  class="m-0 text-xs text-error"
                  role="alert"
                >
                  {{ fieldError('type') }}
                </p>
              </template>
            </UFormField>
            <UFormField label="Model" name="model" required
              :error="fieldError('model') || undefined">
              <div class="flex min-w-0 flex-wrap items-center gap-2">
                <UInputMenu
                  data-connection-model
                  mode="autocomplete"
                  :model-value="value.model"
                  :items="modelItems"
                  value-key="value"
                  :open-on-focus="modelItems.length > 0"
                  :virtualize="modelItems.length > 100"
                  placeholder="Model id"
                  class="min-w-0 flex-1 basis-48"
                  @update:model-value="setModel"
                >
                  <template #empty>
                    {{ modelItems.length > 0 ? 'No match; the typed id is used.' : 'Fetch models to list them, or type an id.' }}
                  </template>
                </UInputMenu>
                <UButton
                  data-connection-fetch-models
                  type="button"
                  label="Fetch models"
                  :icon="icons.refreshCw"
                  size="sm"
                  color="neutral"
                  variant="outline"
                  class="min-h-11 min-w-11"
                  :loading="modelsLoading"
                  :disabled="!value.api_id.trim()"
                  @click="fetchModels"
                />
              </div>
              <p
                v-if="modelsStatus"
                data-connection-models-status
                class="mt-1 text-xs text-muted"
                role="status"
              >
                {{ modelsStatus }}
              </p>
              <p
                v-if="modelsError"
                data-connection-models-error
                class="mt-1 text-xs text-error"
                role="alert"
              >
                {{ modelsError }}
              </p>
              <template #error v-if="fieldError('model')">
                <p
                  data-connection-field-error="model"
                  class="m-0 text-xs text-error"
                  role="alert"
                >
                  {{ fieldError('model') }}
                </p>
              </template>
            </UFormField>
            <UFormField
              v-if="!isSpeech"
              label="Tokenizer"
              name="tokenizer"
              help="Optional tokenizer name (letters, digits, _, -, .; max 64 characters)."
              :error="fieldError('tokenizer') || undefined">
              <UInput
                data-connection-tokenizer
                :model-value="value.tokenizer"
                placeholder="Optional tokenizer"
                class="w-full max-w-64"
                @update:model-value="setTokenizer"
              />
              <template #error v-if="fieldError('tokenizer')">
                <p
                  data-connection-field-error="tokenizer"
                  class="m-0 text-xs text-error"
                  role="alert"
                >
                  {{ fieldError('tokenizer') }}
                </p>
              </template>
            </UFormField>
            <div v-if="!isSpeech" class="flex min-w-0 flex-col gap-1">
              <UFormField label="Context size" name="context_size" required
                :error="fieldError('context_size') || undefined">
                <UInput
                  data-connection-context-size
                  type="text"
                  inputmode="numeric"
                  :model-value="contextSizeField.text.value"
                  placeholder="8192"
                  class="w-full max-w-40"
                  @update:model-value="contextSizeField.onInput"
                />
                <template #error v-if="fieldError('context_size')">
                  <p
                    data-connection-field-error="context_size"
                    class="m-0 text-xs text-error"
                    role="alert"
                  >
                    {{ fieldError('context_size') }}
                  </p>
                </template>
              </UFormField>
              </div>
          </UCard>

          <UCard
            v-if="isSpeech"
            as="section"
            data-connection-speech
            class="min-w-0 shrink-0"
            :ui="{ header: 'px-3 py-2 sm:px-4', body: 'flex min-w-0 flex-wrap items-start gap-x-6 gap-y-3 p-3 sm:p-4' }"
          >
            <template #header>
              <h3 class="m-0 text-sm font-semibold text-highlighted">Voice</h3>
            </template>
            <UFormField label="Voice" name="voice" help="Name from the speech service.">
              <VoiceField
                data-connection-voice
                class="w-60"
                :connection-id="entityId"
                :api-id="value.api_id"
                :model="value.model"
                :model-value="speechOption('voice')"
                :text="testSentence"
                :unavailable="hearBlocked"
                placeholder="Voice name"
                @update:model-value="(next) => setSpeechOption('voice', next.trim())"
              />
            </UFormField>
            <UFormField label="Test sentence" name="test_sentence" help="Said by Test; not saved.">
              <UInput
                v-model="testSentence"
                data-connection-test-sentence
                maxlength="300"
                placeholder="A short sample"
                class="w-60"
              />
            </UFormField>
            <UFormField label="Speed" name="speed">
              <UInputNumber
                data-connection-speed
                :model-value="speechSpeed"
                :min="0.25"
                :max="4"
                :step="0.05"
                :step-snapping="false"
                placeholder="1"
                aria-label="Speed"
                class="w-32"
                @update:model-value="(next) => setSpeechOption('speed', next ?? null)"
              />
            </UFormField>
            <UFormField label="Audio format" name="response_format">
              <USelect
                data-connection-audio-format
                :items="AUDIO_FORMAT_ITEMS"
                :model-value="speechOption('response_format') || 'mp3'"
                aria-label="Audio format"
                class="w-40"
                @update:model-value="(next) => setSpeechOption('response_format', next === 'mp3' ? null : next)"
              />
            </UFormField>
            <UFormField
              label="Instructions"
              name="instructions"
              help="How to speak, for models that take directions."
              class="min-w-0 basis-80"
            >
              <UTextarea
                data-connection-instructions
                :model-value="speechOption('instructions')"
                :rows="1"
                autoresize
                placeholder="Calm, a little tired"
                class="w-full"
                @update:model-value="(next) => setSpeechOption('instructions', asText(next))"
              />
            </UFormField>
          </UCard>

          <div data-connection-advanced class="flex min-w-0 flex-col gap-1">
            <UCollapsible
              :open="advancedOpen"
              @update:open="advancedOpen = $event"
            >
              <template v-slot:default="{ open }">
                <UButton
                  data-connection-advanced-toggle
                  data-connection-max-concurrency-toggle
                  type="button"
                  :icon="open ? icons.chevronDown : icons.chevronRight"
                  label="Advanced"
                  :aria-expanded="open"
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  class="min-h-11 self-start"
                >
                  <template #trailing>
                    <UBadge
                      v-if="fieldError('max_concurrency')"
                      data-connection-advanced-error-badge
                      color="error"
                      variant="subtle"
                      size="sm"
                      label="Error"
                    />
                  </template>
                </UButton>
              </template>
              <template #content>
                <div class="flex min-w-0 flex-col gap-3 pt-1">
                  <div class="flex min-w-0 flex-col gap-1">
                    <UFormField
                      label="Max concurrency"
                      name="max_concurrency"
                      help="Most requests at once. Leave empty to let the queue back off when the provider throttles."
                      :error="fieldError('max_concurrency') || undefined">
                      <UInput
                        data-connection-max-concurrency
                        type="text"
                        inputmode="numeric"
                        :model-value="maxConcurrencyField.text.value"
                        placeholder="No limit"
                        class="w-full max-w-40"
                        @update:model-value="maxConcurrencyField.onInput"
                      />
                      <template #error v-if="fieldError('max_concurrency')">
                        <p
                          data-connection-field-error="max_concurrency"
                          class="m-0 text-xs text-error"
                          role="alert"
                        >
                          {{ fieldError('max_concurrency') }}
                        </p>
                      </template>
                    </UFormField>
                    </div>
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
                </div>
              </template>
            </UCollapsible>
          </div>

          <UCard
            as="section"
            class="min-w-0 shrink-0"
            :ui="{ header: 'px-3 py-2 sm:px-4', body: 'flex min-w-0 flex-col gap-3 p-3 sm:p-4' }"
          >
            <template #header>
              <h3 class="m-0 text-sm font-semibold text-highlighted">Derived</h3>
            </template>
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
              <UButton
                v-if="canSetDefault"
                data-connection-set-default
                type="button"
                label="Use as default chat connection"
                size="sm"
                color="neutral"
                variant="outline"
                class="min-h-11 self-start"
                :loading="defaultBusy"
                @click="setAsDefault"
              />
              <p v-if="defaultError" class="m-0 text-xs text-error" role="alert">
                {{ defaultError }}
              </p>
            </div>
          </UCard>

          <UCard
            as="section"
            class="min-w-0 shrink-0"
            :ui="{ header: 'px-3 py-2 sm:px-4', body: 'grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,22rem),1fr))] items-start gap-x-6 gap-y-3 p-3 sm:p-4' }"
          >
            <template #header>
              <h3 class="m-0 text-sm font-semibold text-highlighted">Configuration JSON</h3>
            </template>

            <div class="flex min-w-0 flex-col gap-1">
              <UFormField
                :label="optionsLabel"
                name="options"
                :help="optionsHelp"
                :error="fieldError('options') || undefined">
                <ObjectJsonField
                  field-key="options"
                  :aria-label="optionsLabel"
                  :model-value="value.options"
                  @update:model-value="(next) => setJsonField('options', next)"
                  @update:invalid="(errors) => onJsonInvalid('options', errors)"
                />
                <template #error v-if="fieldError('options')">
                  <p
                    data-connection-field-error="options"
                    class="m-0 text-xs text-error"
                    role="alert"
                  >
                    {{ fieldError('options') }}
                  </p>
                </template>
              </UFormField>
              </div>

            <div v-if="!isSpeech" class="contents">
              <div class="flex min-w-0 flex-1 basis-48 flex-col gap-1">
                <UFormField
                  label="Billing mode"
                  name="scroll.cache.billing_mode"
                  help="Per connection/plan. Subscription/credit plans that bill cached tokens as full input disable keepalive/probes; unset uses the server default (payg)."
                  :error="fieldError('scroll.cache.billing_mode') || undefined">
                  <USelect
                    data-connection-billing-mode
                    :items="billingModeItems"
                    :model-value="billingMode"
                    aria-label="Connection billing mode"
                    class="w-full max-w-64"
                    @update:model-value="setBillingMode"
                  />
                  <template #error v-if="fieldError('scroll.cache.billing_mode')">
                    <p
                      data-connection-field-error="scroll.cache.billing_mode"
                      class="m-0 text-xs text-error"
                      role="alert"
                    >
                      {{ fieldError('scroll.cache.billing_mode') }}
                    </p>
                  </template>
                </UFormField>
                </div>
              <div class="flex min-w-0 flex-1 basis-48 flex-col gap-1">
                <UFormField
                  label="Cache keepalive"
                  name="scroll.cache.keepalive"
                  help="Unset uses the server default (auto). Off sends no probe/refresh keepalive calls for this connection."
                  :error="fieldError('scroll.cache.keepalive') || undefined">
                  <USelect
                    data-connection-keepalive
                    :items="keepaliveItems"
                    :model-value="keepaliveMode"
                    aria-label="Connection cache keepalive"
                    class="w-full max-w-64"
                    @update:model-value="setKeepaliveMode"
                  />
                  <template #error v-if="fieldError('scroll.cache.keepalive')">
                    <p
                      data-connection-field-error="scroll.cache.keepalive"
                      class="m-0 text-xs text-error"
                      role="alert"
                    >
                      {{ fieldError('scroll.cache.keepalive') }}
                    </p>
                  </template>
                </UFormField>
                </div>
            </div>

            <div v-if="!isSpeech" class="flex min-w-0 flex-col gap-1">
              <UFormField
                label="Scroll (JSON)"
                name="scroll"
                help="Scroll profile overrides object. The typed billing/keepalive controls above write cache.billing_mode/cache.keepalive; the advanced cache override (profile, bands, capabilities, pricing, economics) stays editable here under cache.override."
                :error="fieldError('scroll') || undefined">
                <ObjectJsonField
                  field-key="scroll"
                  aria-label="Scroll JSON"
                  :model-value="value.scroll"
                  @update:model-value="(next) => setJsonField('scroll', next)"
                  @update:invalid="(errors) => onJsonInvalid('scroll', errors)"
                />
                <template #error v-if="fieldError('scroll')">
                  <p
                    data-connection-field-error="scroll"
                    class="m-0 text-xs text-error"
                    role="alert"
                  >
                    {{ fieldError('scroll') }}
                  </p>
                </template>
              </UFormField>
              </div>

            <div v-if="!isSpeech" class="flex min-w-0 flex-col gap-1">
              <UFormField
                label="Party (JSON)"
                name="party"
                help="Party configuration object."
                :error="fieldError('party') || undefined">
                <ObjectJsonField
                  field-key="party"
                  aria-label="Party JSON"
                  :model-value="value.party"
                  @update:model-value="(next) => setJsonField('party', next)"
                  @update:invalid="(errors) => onJsonInvalid('party', errors)"
                />
                <template #error v-if="fieldError('party')">
                  <p
                    data-connection-field-error="party"
                    class="m-0 text-xs text-error"
                    role="alert"
                  >
                    {{ fieldError('party') }}
                  </p>
                </template>
              </UFormField>
              </div>

            <div class="flex min-w-0 flex-col gap-1">
              <UFormField
                label="Provider routing (JSON)"
                name="provider_config"
                help="Provider routing configuration object."
                :error="fieldError('provider_config') || undefined">
                <ObjectJsonField
                  field-key="provider_config"
                  aria-label="Provider routing JSON"
                  :model-value="value.provider_config"
                  @update:model-value="(next) => setJsonField('provider_config', next)"
                  @update:invalid="(errors) => onJsonInvalid('provider_config', errors)"
                />
                <template #error v-if="fieldError('provider_config')">
                  <p
                    data-connection-field-error="provider_config"
                    class="m-0 text-xs text-error"
                    role="alert"
                  >
                    {{ fieldError('provider_config') }}
                  </p>
                </template>
              </UFormField>
              </div>

            <div class="flex min-w-0 flex-col gap-1">
              <UFormField
                label="Extra headers (JSON)"
                name="extra_headers"
                help="JSON object mapping header names to string values."
                :error="fieldError('extra_headers') || undefined">
                <ObjectJsonField
                  field-key="extra_headers"
                  aria-label="Connection extra headers JSON"
                  :model-value="value.extra_headers"
                  @update:model-value="setExtraHeaders"
                  @update:invalid="(errors) => onJsonInvalid('extra_headers', errors)"
                />
                <template #error v-if="fieldError('extra_headers')">
                  <p
                    data-connection-field-error="extra_headers"
                    class="m-0 text-xs text-error"
                    role="alert"
                  >
                    {{ fieldError('extra_headers') }}
                  </p>
                </template>
              </UFormField>
              </div>
          </UCard>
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
