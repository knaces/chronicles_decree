<script setup lang="ts">
// API editor (`connection.editor` entityKind='api'): name, protocol,
// endpoint mode (api base URL or fixed host/port), auth mode/header, secret
// reference (write-only metadata), extra headers JSON, and advanced max
// concurrency (defaulted to 4 on creation, editable under Advanced).
// Full payload create/update via the shared drafts store; Test action in the
// footer secondary slot disabled with a visible reason while creating, dirty,
// or saving; ConfirmDialog delete with inline failure errors.
import { computed, ref, watch } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import SectionGroup from '@/components/container/SectionGroup.vue';
import SectionToggles from '@/components/container/SectionToggles.vue';
import FieldGroup from '@/components/container/FieldGroup.vue';
import FormSection from '@/components/container/FormSection.vue';
import FormField from '@/components/container/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import ObjectJsonField from '@/components/library/editors/ObjectJsonField.vue';
import EntityEditorShell from '@/components/library/editors/EntityEditorShell.vue';
import TestAction from './TestAction.vue';
import { icons } from '@/design/icons';
import type { SurfaceContext } from '@/surfaces/types';
import {
  API_PROTOCOLS,
  buildApiCreateBody,
  buildApiUpdateBody,
  emptyApiDraft,
  apiDraftFromEntity,
  baseUrlForProtocol,
  useConnectionsStore,
  useSettingsStore,
  validateApiDraft,
} from '@/stores';
import type { ApiDraftValue } from '@/stores';
import type { APIDTO } from '@/contracts/wire.generated';
import {
  adoptApiDraft,
  apiEchoFromApi,
  apiSaveFailure,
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

const NO_SECRET = '__none__';
// "my-computer" is the server's name for the user's own machine (providers.md).
const LOCAL_SERVERS = [
  { name: 'Ollama', url: 'http://my-computer:11434/v1' },
  { name: 'LM Studio', url: 'http://my-computer:1234/v1' },
  { name: 'KoboldCpp', url: 'http://my-computer:5001' },
];
const PROTOCOL_LABELS: Record<string, string> = {
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
  nanogpt: 'NanoGPT',
  koboldcpp: 'KoboldCPP',
};

function protocolLabel(protocol: string): string {
  const known = PROTOCOL_LABELS[protocol.toLowerCase()];
  if (known) return known;
  return protocol.length > 0 ? protocol.charAt(0).toUpperCase() + protocol.slice(1) : protocol;
}

const target = computed(() => {
  const normalized = normalizeConnectionEditorContext(props.context);
  return normalized && normalized.kind === 'api' ? normalized : null;
});
const creating = computed(() => target.value?.creating === true);
const providerShortcut = useCreateProviderShortcut();
const entityId = computed(() =>
  target.value && !target.value.creating ? target.value.entityId : '',
);
const entity = computed<APIDTO | null>(() => {
  const id = entityId.value;
  if (!id) return null;
  return settings.apis.find((api) => api.id === id) ?? null;
});

watch(
  () => target.value?.kind ?? '',
  (kind) => {
    if (kind === 'api') void settings.loadProviderLists();
  },
  { immediate: true },
);

const draft = useConnectionEditorDraft<ApiDraftValue, APIDTO>({
  kind: 'api',
  target,
  entity,
  toValue: apiDraftFromEntity,
  emptyValue: emptyApiDraft,
  adopt: adoptApiDraft,
  load: async () => {
    await Promise.all([settings.loadApis(true), settings.loadSecrets(true)]);
    if (settings.apisError) throw settings.apisError;
    if (settings.secretsError) throw settings.secretsError;
    const id = entityId.value;
    const fresh = id ? settings.apis.find((api) => api.id === id) : null;
    if (!fresh) throw { message: `API "${id || 'unknown'}" was not found.`, code: 'not_found' };
    return apiEchoFromApi(fresh);
  },
  create: async (value) => {
    const outcome = await settings.createApi(buildApiCreateBody(value));
    if (!outcome.ok) {
      throw apiSaveFailure(outcome.error, target.value?.draftId ?? '');
    }
    return { id: outcome.value.id, echo: apiEchoFromApi(outcome.value) };
  },
  update: async (id, value, expectedRevision) => {
    const outcome = await settings.updateApi(id, buildApiUpdateBody(value, expectedRevision));
    if (!outcome.ok) throw apiSaveFailure(outcome.error, id);
    return apiEchoFromApi(outcome.value);
  },
});

const value = computed<ApiDraftValue | null>(() => draft.value.value);

const loadError = computed(
  () => settings.apisError?.message ?? settings.secretsError?.message ?? 'Failed to load APIs.',
);
const loadState = computed<'ready' | 'loading' | 'error' | 'missing'>(() => {
  if (!target.value) return 'missing';
  if (value.value) return 'ready';
  if (settings.apisError || settings.secretsError) return 'error';
  if (!settings.apisLoaded || !settings.secretsLoaded) return 'loading';
  if (settings.apisLoading || settings.secretsLoading) return 'loading';
  if (creating.value) return 'loading';
  if (entity.value && !value.value) return 'loading';
  return 'missing';
});
const missingText = computed(() =>
  creating.value
    ? 'API draft could not be opened.'
    : `API "${entityId.value || 'unknown'}" was not found.`,
);

function retryLoad(): void {
  void settings.loadApis(true);
  void settings.loadSecrets(true);
}

const title = computed(() => {
  const label =
    value.value?.name.trim() ||
    entity.value?.name.trim() ||
    (creating.value ? 'new API' : entityId.value);
  return `API: ${label || 'api'}`;
});

// --- Fields -----------------------------------------------------------------

const fixedPortField = useConnectionNumberField({
  value: () => value.value?.fixed_port ?? null,
  set: (next) => {
    if (!value.value) return;
    draft.clearError();
    draft.update((prev) => ({ ...prev, fixed_port: next }));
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
const jsonValidation = useObjectJsonValidation<'extra_headers'>({
  extra_headers: 'Extra headers',
});

function asText(next: unknown): string {
  return next === null || next === undefined ? '' : String(next);
}

function updateDraft(mutator: (prev: ApiDraftValue) => ApiDraftValue): void {
  draft.clearError();
  draft.update(mutator);
}

function setName(next: unknown): void {
  updateDraft((prev) => ({ ...prev, name: asText(next) }));
}
function setProtocol(next: unknown): void {
  const protocol = asText(next);
  updateDraft((prev) => ({
    ...prev,
    protocol,
    base_url: baseUrlForProtocol(protocol, prev.base_url),
  }));
}
function setEndpointMode(next: unknown): void {
  updateDraft((prev) => ({ ...prev, endpoint_mode: asText(next) }));
}
function setBaseUrl(next: unknown): void {
  updateDraft((prev) => ({ ...prev, base_url: asText(next) }));
}
function setFixedHost(next: unknown): void {
  updateDraft((prev) => ({ ...prev, fixed_host: asText(next) }));
}
function setAuthMode(next: unknown): void {
  updateDraft((prev) => ({ ...prev, auth_mode: asText(next) }));
}
function setAuthHeader(next: unknown): void {
  updateDraft((prev) => ({ ...prev, auth_header: asText(next) }));
}
function setSecretName(next: unknown): void {
  const raw = asText(next);
  const secretName = raw === NO_SECRET ? '' : raw;
  updateDraft((prev) => ({ ...prev, secret_name: secretName }));
}
function setExtraHeaders(next: Record<string, unknown> | undefined): void {
  updateDraft((prev) => ({
    ...prev,
    extra_headers: (next ?? {}) as Record<string, string>,
  }));
}
function onExtraHeadersInvalid(errors: string[]): void {
  jsonValidation.setErrors('extra_headers', errors);
}

const protocolItems = computed(() => {
  const items: Array<{ label: string; value: string }> = API_PROTOCOLS.map((protocol) => ({
    label: protocolLabel(protocol),
    value: protocol,
  }));
  const current = value.value?.protocol ?? '';
  if (current && !items.some((item) => item.value === current)) {
    items.push({ label: protocolLabel(current), value: current });
  }
  return items;
});
const endpointModeItems = [
  { label: 'API base URL', value: 'api' },
  { label: 'Fixed host and port', value: 'fixed' },
];
const authModeItems = [
  { label: 'Bearer', value: 'bearer' },
  { label: 'x-api-key', value: 'x-api-key' },
  { label: 'Header', value: 'header' },
];

const secretSelectItems = computed(() => {
  const items: Array<{ label: string; value: string }> = [{ label: 'None', value: NO_SECRET }];
  for (const secret of settings.secrets) {
    items.push({ label: secret.name, value: secret.name });
  }
  const current = value.value?.secret_name.trim() ?? '';
  if (current && !items.some((item) => item.value === current)) {
    items.push({ label: `${current} (not found)`, value: current });
  }
  return items;
});
const secretSelectModel = computed(() => value.value?.secret_name.trim() || NO_SECRET);

// --- Validation --------------------------------------------------------------

const issues = computed(() =>
  value.value
    ? validateApiDraft(value.value, { secretNames: settings.secrets.map((secret) => secret.name) })
    : [],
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
  if (fixedPortField.error.value && value.value?.endpoint_mode === 'fixed') {
    out.fixed_port = fixedPortField.error.value;
  }
  if (maxConcurrencyField.error.value) out.max_concurrency = maxConcurrencyField.error.value;
  return out;
});
const hasNumericError = computed(() => Object.keys(activeNumericErrors.value).length > 0);
const duplicateDraftError = computed(() =>
  draft.error.value?.code === 'duplicate_name' ? draft.error.value : null,
);

function fieldError(field: string): string {
  // An untouched new form asks for nothing yet.
  if (creating.value && !draft.dirty.value) return '';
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
  creating.value ? undefined : { id: 'delete', label: 'Delete API' },
);

// --- Test action -------------------------------------------------------------

const testAction = useConnectionTestAction({
  kind: 'api',
  entityId,
  creating,
  dirty: draft.dirty,
  saving: draft.saving,
  test: (id) => settings.testApi(id),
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
  remove: (id, expectedRevision) => settings.deleteApi(id, expectedRevision),
  closeDraft: () => {
    draft.close({ discard: true });
  },
  clearSelection: () => {
    connections.clearSelection();
  },
  doneMessage: 'API deleted',
  fallbackMessage: 'Failed to delete API',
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
  const label = value.value?.name.trim() || entityId.value || 'API';
  return `Delete API "${label}"? This cannot be undone.`;
});
</script>

<template>
  <EntityEditorShell
    kind="api"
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
      <TestAction
        :testing="testing"
        :disabled="testDisabled"
        :note="testReason"
        :failure="resultOk === false ? resultText : ''"
        @run="runTest"
      />
    </template>

    <template v-slot:default>
      <div
        v-if="value"
        data-api-editor
        :data-api-id="entityId"
        class="flex min-w-0 flex-col gap-3"
      >
        <form class="flex min-w-0 flex-col gap-3" novalidate @submit.prevent="handleSave">
          <SectionGroup id="api">
          <SectionToggles class="-mb-1 justify-end" />
          <FormSection
            title="Service"
            body-class="flex min-w-0 flex-wrap items-stretch gap-3"
          >
            <FieldGroup title="Name and protocol" :fields="2" wide>
              <FormField label="Name" help="Shown where you choose an API." name="name" required
                :error="fieldError('name') || undefined">
                <UInput
                  data-api-name
                  :model-value="value.name"
                  placeholder="API name"
                  class="w-full"
                  @update:model-value="setName"
                />
                <template #error v-if="fieldError('name')">
                  <p
                    data-api-field-error="name"
                    class="m-0 text-xs text-error"
                    role="alert"
                  >
                    {{ fieldError('name') }}
                  </p>
                </template>
              </FormField>
              <FormField label="Protocol" help="The way the service expects requests. Most hosted and local services speak OpenAI's; pick the service's own when it is listed." name="protocol" required
                :error="fieldError('protocol') || undefined">
                <USelect
                  data-api-protocol
                  :items="protocolItems"
                  :model-value="value.protocol"
                  aria-label="Protocol"
                  class="w-full max-w-64"
                  @update:model-value="setProtocol"
                />
                <template #error v-if="fieldError('protocol')">
                  <p
                    data-api-field-error="protocol"
                    class="m-0 text-xs text-error"
                    role="alert"
                  >
                    {{ fieldError('protocol') }}
                  </p>
                </template>
              </FormField>
            </FieldGroup>
            <FieldGroup title="Address" :fields="3" wide>
              <FormField
                label="Address type"
                name="endpoint_mode"
                required
                help="A web address, or a host and port on your network."
                :error="fieldError('endpoint_mode') || undefined">
                <USelect
                  data-api-endpoint-mode
                  :items="endpointModeItems"
                  :model-value="value.endpoint_mode"
                  aria-label="Endpoint mode"
                  class="w-full max-w-64"
                  @update:model-value="setEndpointMode"
                />
                <template #error v-if="fieldError('endpoint_mode')">
                  <p
                    data-api-field-error="endpoint_mode"
                    class="m-0 text-xs text-error"
                    role="alert"
                  >
                    {{ fieldError('endpoint_mode') }}
                  </p>
                </template>
              </FormField>
              <template v-if="value.endpoint_mode === 'fixed'">
                <FormField label="Host" help="The computer the model runs on. 127.0.0.1 is the computer this server runs on." name="fixed_host" required
                  :error="fieldError('fixed_host') || undefined">
                  <UInput
                    data-api-fixed-host
                    :model-value="value.fixed_host"
                    placeholder="For example 127.0.0.1"
                    class="w-full max-w-64"
                    @update:model-value="setFixedHost"
                  />
                  <template #error v-if="fieldError('fixed_host')">
                    <p
                      data-api-field-error="fixed_host"
                      class="m-0 text-xs text-error"
                      role="alert"
                    >
                      {{ fieldError('fixed_host') }}
                    </p>
                  </template>
                </FormField>
                <FormField label="Port" help="The port the program listens on, such as 5001 for KoboldCpp or 11434 for Ollama." name="fixed_port" required
                  :error="fieldError('fixed_port') || undefined">
                  <UInput
                    data-api-fixed-port
                    type="text"
                    inputmode="numeric"
                    :model-value="fixedPortField.text.value"
                    placeholder="For example 5001"
                    class="w-full max-w-40"
                    @update:model-value="fixedPortField.onInput"
                  />
                  <template #error v-if="fieldError('fixed_port')">
                    <p
                      data-api-field-error="fixed_port"
                      class="m-0 text-xs text-error"
                      role="alert"
                    >
                      {{ fieldError('fixed_port') }}
                    </p>
                  </template>
                </FormField>
                </template>
              <template v-else>
                <FormField label="Address" help="The service's API address, usually ending in /v1. Models and chats are asked for below it." name="base_url" required
                  :error="fieldError('base_url') || undefined">
                  <UInput
                    data-api-base-url
                    :model-value="value.base_url"
                    placeholder="https://api.example.com/v1"
                    class="w-full"
                    @update:model-value="setBaseUrl"
                  />
                  <template #help>
                    <span class="flex flex-wrap items-center gap-2">
                      Model on the computer you are using:
                      <UButton v-for="local in LOCAL_SERVERS" :key="local.name" data-local-server
                        size="xs" color="neutral" variant="outline" @click="setBaseUrl(local.url)">
                        {{ local.name }}
                      </UButton>
                      <span>The server fills in your address. The program must accept network connections.</span>
                    </span>
                  </template>
                  <template #error v-if="fieldError('base_url')">
                    <p
                      data-api-field-error="base_url"
                      class="m-0 text-xs text-error"
                      role="alert"
                    >
                      {{ fieldError('base_url') }}
                    </p>
                  </template>
                </FormField>
                </template>
            </FieldGroup>
            <FieldGroup title="Sign-in" :fields="value.auth_mode === 'header' ? 3 : 2" wide>
              <FormField label="Sign-in" help="How the key is sent. Bearer is usual; choose None for a local model without a key." name="auth_mode" required
                :error="fieldError('auth_mode') || undefined">
                <USelect
                  data-api-auth-mode
                  :items="authModeItems"
                  :model-value="value.auth_mode"
                  aria-label="Auth mode"
                  class="w-full max-w-64"
                  @update:model-value="setAuthMode"
                />
                <template #error v-if="fieldError('auth_mode')">
                  <p
                    data-api-field-error="auth_mode"
                    class="m-0 text-xs text-error"
                    role="alert"
                  >
                    {{ fieldError('auth_mode') }}
                  </p>
                </template>
              </FormField>
              <template v-if="value.auth_mode === 'header'">
                <FormField label="Header name" help="The header that carries the key." name="auth_header" required
                  :error="fieldError('auth_header') || undefined">
                  <UInput
                    data-api-auth-header
                    :model-value="value.auth_header"
                    placeholder="Authorization"
                    class="w-full max-w-64"
                    @update:model-value="setAuthHeader"
                  />
                  <template #error v-if="fieldError('auth_header')">
                    <p
                      data-api-field-error="auth_header"
                      class="m-0 text-xs text-error"
                      role="alert"
                    >
                      {{ fieldError('auth_header') }}
                    </p>
                  </template>
                </FormField>
                </template>

              <FormField
                label="Secret"
                name="secret_name"
                help="The saved key this API signs in with. Its value is never shown."
                :error="fieldError('secret_name') || undefined">
                <div class="flex min-w-0 items-center gap-2">
                  <USelect
                    data-api-secret-name
                    :items="secretSelectItems"
                    :model-value="secretSelectModel"
                    aria-label="Secret"
                    class="min-w-0 flex-1"
                    @update:model-value="setSecretName"
                  />
                  <UButton
                    v-if="providerShortcut.available"
                    data-api-create-secret
                    type="button"
                    label="Create secret"
                    :icon="icons.plus"
                    color="neutral"
                    variant="outline"
                    class="touch-target shrink-0"
                    @click="providerShortcut.create('secret')"
                  />
                </div>
                <template #error v-if="fieldError('secret_name')">
                  <p
                    data-api-field-error="secret_name"
                    class="m-0 text-xs text-error"
                    role="alert"
                  >
                    {{ fieldError('secret_name') }}
                  </p>
                </template>
              </FormField>
            </FieldGroup>
          </FormSection>
          <FormSection title="Advanced" data-api-advanced closed form>
            <FormField
              label="Requests at once"
              name="max_concurrency"
              help="The most requests sent at the same time. Empty sets no limit: the app slows down by itself when the service refuses."
              :error="fieldError('max_concurrency') || undefined">
              <UInput
                data-api-max-concurrency
                type="text"
                inputmode="numeric"
                :model-value="maxConcurrencyField.text.value"
                placeholder="No limit"
                class="w-full max-w-40"
                @update:model-value="maxConcurrencyField.onInput"
              />
              <template #error v-if="fieldError('max_concurrency')">
                <p
                  data-api-field-error="max_concurrency"
                  class="m-0 text-xs text-error"
                  role="alert"
                >
                  {{ fieldError('max_concurrency') }}
                </p>
              </template>
            </FormField>
            <FormField
              class="col-span-full" label="Extra headers (JSON)"
              name="extra_headers"
              help="JSON object mapping header names to string values."
              :error="fieldError('extra_headers') || undefined">
              <ObjectJsonField
                field-key="extra_headers"
                aria-label="API extra headers JSON"
                :model-value="value.extra_headers"
                @update:model-value="setExtraHeaders"
                @update:invalid="onExtraHeadersInvalid"
              />
              <template #error v-if="fieldError('extra_headers')">
                <p
                  data-api-field-error="extra_headers"
                  class="m-0 text-xs text-error"
                  role="alert"
                >
                  {{ fieldError('extra_headers') }}
                </p>
              </template>
            </FormField>
          </FormSection>
          </SectionGroup>
        </form>
      </div>
    </template>
  </EntityEditorShell>

  <ConfirmDialog
    :open="deleteOpen"
    title="Delete API"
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
