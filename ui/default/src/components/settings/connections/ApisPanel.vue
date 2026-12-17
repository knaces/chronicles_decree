<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import {
  Button,
  InlineMessage,
  InputText,
  Select,
  Skeleton,
  Textarea,
} from 'openvue';
import { useSettingsStore } from '@/stores';
import type { APIDTO } from '@/contracts/wire.generated';
import type { UiError } from '@/stores';
import { useConfirmAction } from '@/composables/useConfirmAction';
import ConflictBanner from '@/components/settings/ConflictBanner.vue';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import {
  AUTH_MODE_OPTIONS,
  ENDPOINT_MODE_OPTIONS,
  PROVIDER_PROTOCOL_OPTIONS,
  buildApiCreate,
  buildApiPatch,
  createApiDraft,
  validateApiDraft,
} from '@/components/settings/connection-helpers';
import type { ApiDraft } from '@/components/settings/connection-helpers';
import { isConflictUiError } from '@/components/settings/settings-helpers';

// APIs section of the Connections navigator: list + editor for API endpoints
// (protocol, endpoint mode api/fixed, auth mode, secret reference, extra
// headers JSON, concurrency) with validation and CAS conflict handling.

const props = withDefaults(defineProps<{ compact?: boolean }>(), { compact: false });
const settings = useSettingsStore();
const confirmAction = useConfirmAction();

const selectedId = ref<string | null>(null);
const creating = ref(false);
const draft = reactive<ApiDraft>(createApiDraft());
const baseline = ref<APIDTO | null>(null);
const attempted = ref(false);
const saving = ref(false);
const deleting = ref(false);
const conflict = ref(false);
const localError = ref<UiError | null>(null);

const isCreate = computed(() => creating.value || selectedId.value === null);
const issues = computed(() => validateApiDraft(draft as ApiDraft));
const issueMap = computed(() => {
  const map: Record<string, string> = {};
  for (const issue of issues.value) map[issue.path] = issue.message;
  return map;
});
const loadError = computed(() => settings.errorFor('apis'));
const actionError = computed<UiError | null>(() => {
  if (localError.value) return localError.value;
  if (selectedId.value && settings.errorFor(`api:${selectedId.value}`)) {
    return settings.errorFor(`api:${selectedId.value}`);
  }
  return settings.errorFor('apis');
});
const loading = computed(() => !settings.loaded && settings.loading);

const secretOptions = computed(() => [
  { label: 'None', value: '' },
  ...settings.secrets.map((secret) => ({
    label: secret.account ? `${secret.name} (${secret.account})` : secret.name,
    value: secret.name,
  })),
]);

function show(api: APIDTO): void {
  selectedId.value = api.id;
  creating.value = false;
  attempted.value = false;
  conflict.value = false;
  localError.value = null;
  baseline.value = { ...api };
  Object.assign(draft, createApiDraft(api));
}

function startCreate(): void {
  selectedId.value = null;
  creating.value = true;
  attempted.value = false;
  conflict.value = false;
  localError.value = null;
  baseline.value = null;
  Object.assign(draft, createApiDraft());
}

async function save(): Promise<void> {
  attempted.value = true;
  if (issues.value.length > 0 || saving.value) return;
  saving.value = true;
  conflict.value = false;
  localError.value = null;
  try {
    if (isCreate.value) {
      const created = await settings.createApi(buildApiCreate(draft as ApiDraft));
      if (created) show(created);
      else localError.value = settings.errorFor('apis');
      return;
    }
    const id = selectedId.value as string;
    const base = baseline.value ?? settings.apiById(id);
    if (!base) {
      localError.value = { message: 'This API endpoint is no longer available', code: 'not_found' };
      return;
    }
    const updated = await settings.updateApi(id, buildApiPatch(draft as ApiDraft, base));
    if (updated) {
      show(updated);
    } else {
      const err = settings.errorFor(`api:${id}`);
      if (isConflictUiError(err)) conflict.value = true;
      else localError.value = err;
    }
  } finally {
    saving.value = false;
  }
}

async function reload(): Promise<void> {
  conflict.value = false;
  await settings.refreshApis();
  await nextTick();
  if (selectedId.value) {
    const fresh = settings.apiById(selectedId.value);
    if (fresh) show(fresh);
  }
}

async function overwrite(): Promise<void> {
  const id = selectedId.value;
  if (!id || saving.value) return;
  conflict.value = false;
  saving.value = true;
  localError.value = null;
  try {
    await settings.refreshApis();
    await nextTick();
    const fresh = settings.apiById(id);
    if (!fresh) {
      localError.value = { message: 'This API endpoint is no longer available', code: 'not_found' };
      return;
    }
    const updated = await settings.updateApi(id, buildApiPatch(draft as ApiDraft, fresh));
    if (updated) show(updated);
    else {
      const err = settings.errorFor(`api:${id}`);
      if (isConflictUiError(err)) conflict.value = true;
      else localError.value = err;
    }
  } finally {
    saving.value = false;
  }
}

function confirmDelete(api: APIDTO): void {
  confirmAction({
    header: 'Delete API endpoint',
    message: `Delete API endpoint "${endpointSummary(api)}" (${api.id})? Connections that reference it lose their endpoint base; this cannot be undone.`,
    acceptLabel: 'Delete API',
    destructive: true,
    accept: async () => {
      if (deleting.value) return;
      deleting.value = true;
      localError.value = null;
      try {
        const ok = await settings.deleteApi(api.id);
        if (ok) {
          if (selectedId.value === api.id) {
            selectedId.value = null;
            creating.value = false;
            baseline.value = null;
            Object.assign(draft, createApiDraft());
          }
        } else {
          localError.value = settings.errorFor(`api:${api.id}`) ?? {
            message: 'Could not delete this API endpoint',
            code: 'error',
          };
        }
      } finally {
        deleting.value = false;
      }
    },
  });
}

function endpointSummary(api: APIDTO): string {
  if (api.endpoint_mode === 'fixed') return `${api.fixed_host || 'host'}:${api.fixed_port || ''}`;
  return api.base_url || 'api';
}

const editTitle = computed(() => {
  if (isCreate.value) return 'New API endpoint';
  if (baseline.value) return `Edit API: ${endpointSummary(baseline.value)}`;
  return draft.base_url || draft.fixed_host || 'Edit API';
});

watch(
  () => settings.apis,
  (list) => {
    if (list.length > 0 && selectedId.value === null && !creating.value) show(list[0] as APIDTO);
  },
  { immediate: true },
);

onMounted(() => {
  void settings.ensureLoaded();
});
</script>

<template>
  <div class="conn-panel" :class="{ 'conn-panel--compact': props.compact }">
    <section class="conn-list u-col u-gap-2" aria-label="API endpoints list">
      <div class="u-flex u-gap-2" style="align-items: center; justify-content: space-between; flex-wrap: wrap">
        <h2 style="margin: 0; font-size: 1rem">API endpoints</h2>
        <div class="u-flex u-gap-1">
          <Button label="New API" size="small" @click="startCreate" />
          <Button
            label="Refresh"
            size="small"
            severity="secondary"
            text
            :loading="settings.loading"
            @click="settings.refreshApis()"
          />
        </div>
      </div>
      <div v-if="loading" class="u-col u-gap-2" aria-busy="true" aria-label="Loading APIs">
        <Skeleton width="100%" height="3rem" border-radius="6px" />
        <Skeleton width="100%" height="3rem" border-radius="6px" />
      </div>
      <ErrorAlert :error="loadError" retry-label="Retry" @retry="settings.refreshApis()" />
      <div v-if="!loading && settings.apis.length === 0" class="u-muted">
        No API endpoints yet. Add one before creating connections.
      </div>
      <ul v-if="settings.apis.length > 0" class="conn-items" role="listbox" aria-label="API endpoints">
        <li
          v-for="api in settings.apis"
          :key="api.id"
          class="conn-item u-flex u-gap-2"
          :class="{ 'conn-item--active': selectedId === api.id }"
        >
          <button
            type="button"
            class="conn-item-main u-col u-gap-1 u-grow"
            :aria-current="selectedId === api.id ? 'true' : undefined"
            @click="show(api)"
          >
            <span style="font-weight: 600">{{ endpointSummary(api) }}</span>
            <span class="u-muted conn-meta">
              {{ api.protocol }} - {{ api.auth_mode }}<template v-if="api.secret_name"> - {{ api.secret_name }}</template>
            </span>
          </button>
          <Button
            label="Delete"
            size="small"
            severity="danger"
            text
            :aria-label="`Delete API ${endpointSummary(api)}`"
            :disabled="deleting"
            @click="confirmDelete(api)"
          />
        </li>
      </ul>
    </section>

    <section class="conn-editor u-col u-gap-2" aria-label="API endpoint editor">
      <h3 style="margin: 0; font-size: 0.95rem">
        {{ editTitle }}
      </h3>
      <ConflictBanner :visible="conflict" :busy="saving" @reload="reload" @overwrite="overwrite" />
      <ErrorAlert :error="actionError" />

      <div class="u-grid-fields">
        <div class="u-col u-gap-1">
          <label for="api-protocol">Protocol</label>
          <Select
            input-id="api-protocol"
            :model-value="draft.protocol"
            :options="PROVIDER_PROTOCOL_OPTIONS"
            option-label="label"
            option-value="value"
            style="width: 100%"
            @update:model-value="(value: string | null | undefined) => { draft.protocol = value || 'openai'; }"
          />
        </div>
        <div class="u-col u-gap-1">
          <label for="api-endpoint-mode">Endpoint mode</label>
          <Select
            input-id="api-endpoint-mode"
            :model-value="draft.endpoint_mode"
            :options="ENDPOINT_MODE_OPTIONS"
            option-label="label"
            option-value="value"
            style="width: 100%"
            @update:model-value="(value: string | null | undefined) => { draft.endpoint_mode = value || 'api'; }"
          />
        </div>
      </div>

      <div class="u-col u-gap-1">
        <label for="api-base-url">Base URL</label>
        <InputText
          id="api-base-url"
          v-model="draft.base_url"
          placeholder="https://api.example.com/v1"
          :invalid="attempted && Boolean(issueMap.base_url)"
          style="width: 100%"
        />
        <small v-if="attempted && issueMap.base_url" class="field-error" role="alert">{{ issueMap.base_url }}</small>
      </div>
      <div v-if="draft.endpoint_mode === 'fixed'" class="u-grid-fields">
        <div class="u-col u-gap-1">
          <label for="api-host">Fixed host</label>
          <InputText
            id="api-host"
            v-model="draft.fixed_host"
            :invalid="attempted && Boolean(issueMap.fixed_host)"
            style="width: 100%"
          />
          <small v-if="attempted && issueMap.fixed_host" class="field-error" role="alert">{{ issueMap.fixed_host }}</small>
        </div>
        <div class="u-col u-gap-1">
          <label for="api-port">Fixed port</label>
          <InputText
            id="api-port"
            v-model="draft.fixed_port"
            type="number"
            min="1"
            max="65535"
            :invalid="attempted && Boolean(issueMap.fixed_port)"
            style="width: 100%"
          />
          <small v-if="attempted && issueMap.fixed_port" class="field-error" role="alert">{{ issueMap.fixed_port }}</small>
        </div>
      </div>
      <InlineMessage v-if="attempted && issueMap.endpoint_mode" severity="error">
        {{ issueMap.endpoint_mode }}
      </InlineMessage>

      <div class="u-grid-fields">
        <div class="u-col u-gap-1">
          <label for="api-auth-mode">Auth mode</label>
          <Select
            input-id="api-auth-mode"
            :model-value="draft.auth_mode"
            :options="AUTH_MODE_OPTIONS"
            option-label="label"
            option-value="value"
            style="width: 100%"
            @update:model-value="(value: string | null | undefined) => { draft.auth_mode = value || 'bearer'; }"
          />
        </div>
        <div v-if="draft.auth_mode === 'header'" class="u-col u-gap-1">
          <label for="api-auth-header">Header name</label>
          <InputText
            id="api-auth-header"
            v-model="draft.auth_header"
            placeholder="X-Auth-Token"
            :invalid="attempted && Boolean(issueMap.auth_header)"
            style="width: 100%"
          />
          <small v-if="attempted && issueMap.auth_header" class="field-error" role="alert">
            {{ issueMap.auth_header }}
          </small>
        </div>
        <div class="u-col u-gap-1">
          <label for="api-secret">Secret reference</label>
          <Select
            input-id="api-secret"
            :model-value="draft.secret_name"
            :options="secretOptions"
            option-label="label"
            option-value="value"
            placeholder="None"
            show-clear
            style="width: 100%"
            @update:model-value="(value: string | null | undefined) => { draft.secret_name = value ?? ''; }"
          />
          <small class="u-muted">Secret values are write-only; only the name reference is stored.</small>
        </div>
        <div class="u-col u-gap-1">
          <label for="api-max-concurrency">Max concurrency <span aria-hidden="true">*</span></label>
          <InputText
            id="api-max-concurrency"
            v-model="draft.max_concurrency"
            type="number"
            min="1"
            step="1"
            :invalid="attempted && Boolean(issueMap.max_concurrency)"
            style="width: 100%"
          />
          <small v-if="attempted && issueMap.max_concurrency" class="field-error" role="alert">
            {{ issueMap.max_concurrency }}
          </small>
        </div>
      </div>

      <div class="u-col u-gap-1">
        <label for="api-extra-headers">Extra headers (JSON object of strings)</label>
        <Textarea
          id="api-extra-headers"
          v-model="draft.extra_headers_json"
          :rows="4"
          spellcheck="false"
          :invalid="attempted && Boolean(issueMap.extra_headers_json)"
          style="width: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
        />
        <small v-if="attempted && issueMap.extra_headers_json" class="field-error" role="alert">
          {{ issueMap.extra_headers_json }}
        </small>
      </div>

      <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
        <Button
          :label="isCreate ? 'Create API' : 'Save API'"
          size="small"
          :loading="saving"
          :disabled="saving"
          @click="save"
        />
        <Button
          v-if="!isCreate"
          label="New"
          size="small"
          severity="secondary"
          text
          :disabled="saving"
          @click="startCreate"
        />
      </div>
    </section>
  </div>
</template>

<style scoped>
.conn-panel {
  display: grid;
  grid-template-columns: minmax(13rem, 19rem) minmax(0, 1fr);
  gap: 0.75rem;
}
@media (max-width: 760px) {
  .conn-panel {
    grid-template-columns: minmax(0, 1fr);
  }
}
.conn-panel--compact {
  grid-template-columns: minmax(0, 1fr);
}
.conn-panel--compact .conn-list {
  border-right: none;
  padding-right: 0;
  border-bottom: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  padding-bottom: 0.75rem;
}
.conn-list {
  min-width: 0;
  border-right: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  padding-right: 0.75rem;
}
.conn-items {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  max-height: 26rem;
  overflow-y: auto;
}
.conn-items > * {
  flex: 0 0 auto;
}
.conn-item {
  align-items: center;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  border-radius: 6px;
  padding: 0.25rem 0.4rem;
}
.conn-item--active {
  background: var(--p-highlight-background, rgba(127, 127, 127, 0.14));
  border-color: var(--p-primary-color, currentColor);
}
.conn-item-main {
  background: transparent;
  border: none;
  padding: 0.25rem;
  text-align: left;
  color: inherit;
  font: inherit;
  cursor: pointer;
  min-width: 0;
}
.conn-meta {
  font-size: 0.76rem;
}
.conn-editor {
  min-width: 0;
}
.u-grid-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
  gap: 0.75rem;
}
.field-error {
  color: var(--p-message-error-color, #dc2626);
  font-size: 0.8rem;
}
</style>
