<script setup lang="ts">
// API editor (`connection.editor` entityKind='api'): the provider comes first
// and decides which fields show. A hosted one needs a name and a key, a local
// program where it runs, and Other shows all: protocol, address, sign-in. A
// ChatGPT plan has a sign-in in place of the key and no address to choose.
// Extra headers and the request limit are under Advanced.
// Full payload create/update via the shared drafts store; Test action in the
// footer secondary slot disabled with a visible reason while creating, dirty,
// or saving; ConfirmDialog delete with inline failure errors.
import { computed, ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import SectionGroup from '@/components/container/SectionGroup.vue';
import SectionToggles from '@/components/container/SectionToggles.vue';
import FieldGroup from '@/components/container/FieldGroup.vue';
import FormSection from '@/components/container/FormSection.vue';
import FormField from '@/components/container/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import ObjectJsonField from '@/components/library/editors/ObjectJsonField.vue';
import EntityEditorShell from '@/components/library/editors/EntityEditorShell.vue';
import ChatGptSignIn from './ChatGptSignIn.vue';
import TestAction from './TestAction.vue';
import { icons } from '@/design/icons';
import type { SurfaceContext } from '@/surfaces/types';
import {
  API_PROTOCOLS,
  API_PROVIDERS,
  apiAddressType,
  apiProtocolLabel,
  apiProvider,
  apiProviderAuth,
  apiProviderAddress,
  applyApiProvider,
  atProviderAddress,
  buildApiCreateBody,
  buildApiUpdateBody,
  emptyApiDraft,
  apiDraftFromEntity,
  clientAddress,
  clientAddressPort,
  hasOwnApiAddress,
  onPlan,
  providerFor,
  useConnectionsStore,
  useSettingsStore,
  validateApiDraft,
  withClientAddressPort,
} from '@/stores';
import type { ApiAddressType, ApiDraftValue, ApiProviderGroup } from '@/stores';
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
const clientPortField = useConnectionNumberField({
  value: () => clientAddressPort(value.value?.base_url ?? ''),
  set: (next) => {
    updateDraft((prev) => ({ ...prev, base_url: withClientAddressPort(prev.base_url, next) }));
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
  updateDraft((prev) => ({ ...prev, protocol: asText(next) }));
}

// --- Provider and address ----------------------------------------------------

type Address = Pick<ApiDraftValue, 'endpoint_mode' | 'base_url'>;

// What was chosen here. A provider is not saved, so after opening a record it
// is found from the protocol and address.
const chosenProvider = ref('');
const showAddress = ref(false);
const typesClientUrl = ref(false);
/** The address a hosted provider's own took the place of. */
const putAside = ref<Address | null>(null);
/** Addresses of the other address types, to come back to. */
const kept = ref<{ client?: string; url?: string }>({});

function forgetChoices(): void {
  chosenProvider.value = '';
  showAddress.value = false;
  typesClientUrl.value = false;
  putAside.value = null;
  kept.value = {};
}
watch([entityId, creating], forgetChoices);

const provider = computed(() => {
  const current = value.value;
  if (!current) return null;
  if (chosenProvider.value) return apiProvider(chosenProvider.value);
  const untouched =
    creating.value &&
    current.endpoint_mode === 'api' &&
    ![current.name, current.base_url, current.secret_name].some((text) => text.trim());
  return untouched ? null : providerFor(current);
});
interface ProviderItem {
  label: string;
  id?: string;
  type?: 'label';
  search?: string;
}
const providerItems: ProviderItem[][] = (
  [
    ['hosted', 'Hosted'],
    ['local', 'On your own computer'],
    ['other', 'Other'],
  ] as ReadonlyArray<[ApiProviderGroup, string]>
).map(([group, label]) => [
  { type: 'label' as const, label },
  ...API_PROVIDERS.filter((each) => each.group === group).map(({ id, label: name, search }) => ({
    id,
    label: name,
    search: search ?? '',
  })),
]);

function setProvider(id: unknown): void {
  const next = apiProvider(asText(id));
  const before = value.value;
  if (!before) return;
  putAside.value =
    next.group === 'hosted'
      ? hasOwnApiAddress(before)
        ? { endpoint_mode: before.endpoint_mode, base_url: before.base_url }
        : putAside.value
      : null;
  chosenProvider.value = next.id;
  showAddress.value = false;
  typesClientUrl.value = false;
  updateDraft((prev) => applyApiProvider(prev, next));
}
function useAddress(address: Address): void {
  putAside.value = null;
  updateDraft((prev) => ({ ...prev, ...address }));
}
function useProviderAddress(): void {
  if (!provider.value) return;
  showAddress.value = false;
  useAddress({ endpoint_mode: 'api', base_url: apiProviderAddress(provider.value) });
}

const signsIn = computed(() => provider.value?.signIn === true);
watch(
  signsIn,
  (needed) => {
    if (needed) void settings.loadChatgptSignIns();
  },
  { immediate: true },
);
const hosted = computed(() => provider.value?.group === 'hosted');
const usualAddress = computed(
  () => value.value !== null && provider.value !== null && atProviderAddress(value.value, provider.value),
);
const addressOpen = computed(() => !signsIn.value && (!hosted.value || showAddress.value || !usualAddress.value));
const putAsideText = computed(() => {
  if (!putAside.value) return '';
  return putAside.value.endpoint_mode === 'fixed'
    ? `${value.value?.fixed_host}:${value.value?.fixed_port ?? ''}`
    : putAside.value.base_url;
});

const addressType = computed<ApiAddressType>(() => {
  const type = value.value ? apiAddressType(value.value) : 'url';
  return type === 'client' && typesClientUrl.value ? 'url' : type;
});
function setAddressType(next: unknown): void {
  const from = addressType.value;
  const to = asText(next) as ApiAddressType;
  const current = value.value;
  if (!current || from === to) return;
  if (from !== 'fixed') kept.value[from] = current.base_url;
  typesClientUrl.value = to === 'url';
  const port = clientAddressPort(current.base_url) ?? current.fixed_port ?? provider.value?.port ?? null;
  updateDraft((prev) => {
    if (to === 'fixed') return { ...prev, endpoint_mode: 'fixed', fixed_port: prev.fixed_port ?? port };
    const base_url =
      to === 'client'
        ? (kept.value.client ??
          (apiAddressType({ ...prev, endpoint_mode: 'api' }) === 'client'
            ? prev.base_url
            : clientAddress(prev.protocol, port)))
        : (kept.value.url ?? prev.base_url);
    return { ...prev, endpoint_mode: 'api', base_url };
  });
}

/** Sign-in method: only where it can differ from the usual one. */
const showMethod = computed(() => provider.value?.group === 'other' || value.value?.auth_mode !== apiProviderAuth(provider.value));
const showSecret = computed(() => !provider.value?.noKey || showMethod.value || Boolean(value.value?.secret_name.trim()));
const accessFields = computed(
  () => (showMethod.value ? (value.value?.auth_mode === 'header' ? 2 : 1) : 0) + 1,
);

function setBaseUrl(next: unknown): void {
  // Typing my-computer does not take the field away.
  typesClientUrl.value = true;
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
  const items: Array<{ label: string; value: string }> = API_PROTOCOLS.filter((protocol) => !onPlan(protocol)).map((protocol) => ({
    label: apiProtocolLabel(protocol),
    value: protocol,
  }));
  const current = value.value?.protocol ?? '';
  if (current && !items.some((item) => item.value === current)) {
    items.push({ label: apiProtocolLabel(current), value: current });
  }
  return items;
});
const addressTypeItems: Array<{ label: string; value: ApiAddressType }> = [
  { label: 'Full address', value: 'url' },
  { label: 'Host and port', value: 'fixed' },
  { label: "The computer I'm using", value: 'client' },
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

const secretNames = computed(() => {
  if (!signsIn.value) return settings.secrets.map((secret) => secret.name);
  // Until the list is here nothing can be missing from it.
  return settings.chatgptLoaded ? settings.chatgptSignIns.map((each) => each.secret_name) : undefined;
});
const issues = computed(() =>
  value.value
    ? validateApiDraft(value.value, { secretNames: secretNames.value })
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
  if (clientPortField.error.value && addressType.value === 'client') {
    out.base_url = clientPortField.error.value;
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
const { testing, disabled: testDisabled, reason: testReason, runTest } = testAction;

const testLimit = computed(() =>
  provider.value?.publicModels && usualAddress.value
    ? 'Does not check the key: this service shows its models to everyone. Test on a chat connection does.'
    : '',
);

// --- Footer / delete ---------------------------------------------------------

async function handleSave(): Promise<void> {
  if (saveDisabled.value) return;
  await draft.save();
}

async function handleReload(): Promise<void> {
  if (draft.saving.value) return;
  forgetChoices();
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
        :note="testReason || testLimit"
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
            <FieldGroup title="Basics" :fields="!provider ? 1 : provider.group === 'other' ? 3 : 2" cell="line">
              <FormField label="Provider" help="Who runs the model. It sets the protocol and the address." name="provider" required>
                <USelectMenu
                  data-api-provider
                  :items="providerItems"
                  :model-value="provider?.id"
                  value-key="id"
                  :filter-fields="['label', 'search']"
                  placeholder="Choose a provider"
                  aria-label="Provider"
                  class="w-full"
                  @update:model-value="setProvider"
                />
              </FormField>
              <FormField v-if="provider" label="Name" help="Shown where you choose an API." name="name" required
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
              <FormField v-if="provider?.group === 'other'" label="Protocol" help="The way the service expects requests. Most hosted and local services speak OpenAI's." name="protocol" required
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
              <p v-if="provider?.note" data-api-provider-note class="col-span-full m-0 text-xs text-muted">
                {{ provider.note }}
              </p>
              <p
                v-if="provider && !signsIn && !addressOpen"
                data-api-usual-address
                class="col-span-full m-0 flex flex-wrap items-center gap-x-2 text-xs text-muted"
              >
                <span class="wrap-anywhere">Address: {{ value.base_url }}</span>
                <UButton
                  data-api-change-address
                  label="Change"
                  aria-label="Change address"
                  size="xs"
                  color="neutral"
                  variant="link"
                  class="touch-target"
                  @click="showAddress = true"
                />
              </p>
              <p
                v-if="putAsideText"
                data-api-put-aside
                role="status"
                class="col-span-full m-0 flex flex-wrap items-center gap-x-2 text-xs text-muted"
              >
                <span class="wrap-anywhere">Your address {{ putAsideText }} is not used now.</span>
                <UButton
                  label="Use it"
                  aria-label="Use my address"
                  size="xs"
                  color="neutral"
                  variant="link"
                  class="touch-target"
                  @click="putAside && useAddress(putAside)"
                />
              </p>
            </FieldGroup>
            <FieldGroup v-if="provider && addressOpen" title="Location" :fields="addressType === 'fixed' ? 3 : 2" cell="line">
              <FormField
                label="Address type"
                group-label="Type"
                name="endpoint_mode"
                required
                help="A full web address, a host and port on your network, or the computer you open this app on."
                :error="fieldError('endpoint_mode') || undefined">
                <USelect
                  data-api-address-type
                  :items="addressTypeItems"
                  :model-value="addressType"
                  aria-label="Address type"
                  class="w-full max-w-64"
                  @update:model-value="setAddressType"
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
              <template v-if="addressType === 'fixed'">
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
              <FormField
                v-else-if="addressType === 'client'"
                label="Port"
                help="The port the program listens on."
                note="The server fills in your computer's address. The program must accept network connections."
                name="client_port"
                required
                :error="fieldError('base_url') || undefined">
                <UInput
                  data-api-client-port
                  type="text"
                  inputmode="numeric"
                  :model-value="clientPortField.text.value"
                  placeholder="For example 5001"
                  class="w-full max-w-40"
                  @update:model-value="clientPortField.onInput"
                />
                <template #error v-if="fieldError('base_url')">
                  <p data-api-field-error="base_url" class="m-0 text-xs text-error" role="alert">
                    {{ fieldError('base_url') }}
                  </p>
                </template>
              </FormField>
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
              <UButton
                v-if="hosted"
                data-api-reset-address
                :label="`Use ${provider.label}'s address`"
                size="xs"
                color="neutral"
                variant="link"
                class="touch-target col-span-full justify-self-start"
                @click="useProviderAddress"
              />
            </FieldGroup>
            <FieldGroup v-if="signsIn" title="Access" :fields="1" cell="line">
              <ChatGptSignIn :model-value="value.secret_name" :error="fieldError('secret_name')" @update:model-value="setSecretName" />
            </FieldGroup>
            <FieldGroup v-else-if="provider && showSecret" title="Access" :fields="accessFields" cell="line">
              <FormField v-if="showMethod" label="Sign-in method" group-label="Method" help="How the key is sent. Bearer is usual." name="auth_mode" required
                :error="fieldError('auth_mode') || undefined">
                <USelect
                  data-api-auth-mode
                  :items="authModeItems"
                  :model-value="value.auth_mode"
                  aria-label="Sign-in method"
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
                :help="hosted ? 'The saved key this API signs in with. Its value is never shown.' : 'The saved key this API signs in with. None for a program without a key.'"
                :error="fieldError('secret_name') || undefined">
                <div class="flex min-w-0 items-center gap-2">
                  <USelectMenu
                    data-api-secret-name
                    value-key="value"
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
              help="The most requests sent at the same time. Empty sets no limit: the app slows down by itself when the service refuses. With 1, party members reply in order and each sees the replies before it. Programs on your own computer start with 1, because many requests at once slow them all down."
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
