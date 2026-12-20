<script setup lang="ts">
import { computed, nextTick, reactive, ref } from 'vue';
import {
  Button,
  Card,
  Column,
  DataTable,
  Dialog,
  InputNumber,
  InputText,
  Message,
  Select,
  Skeleton,
  Textarea,
} from 'openvue';
import { useSettingsStore } from '@/stores';
import type { APIDTO } from '@/contracts/wire.generated';
import type { UiError } from '@/stores';
import { formatDateTime } from '@/composables/format';
import { useConfirmAction } from '@/composables/useConfirmAction';
import ConflictBanner from '@/components/settings/ConflictBanner.vue';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import {
  AUTH_MODE_OPTIONS,
  ENDPOINT_MODE_OPTIONS,
  PROVIDER_PROTOCOL_OPTIONS,
  apiDisplayName,
  apiEndpointSummary,
  baseUrlSchemeHint,
  buildApiCreate,
  buildApiPatch,
  createApiDraft,
  describeConnectionTest,
  draftNumberText,
  draftNumberValue,
  validateApiDraft,
} from '@/components/settings/connection-helpers';
import type { ApiDraft } from '@/components/settings/connection-helpers';
import { deepEqual, formatJsonText, isConflictUiError } from '@/components/settings/settings-helpers';

// API endpoints tab: contained table with search/filter/sort/virtual scrolling,
// row expansion for endpoint details, inline row test, and create/edit dialogs
// with client-side base URL validation and numeric concurrency/port inputs.

interface ApiRow {
  id: string;
  name: string;
  protocol: string;
  protocol_label: string;
  endpoint: string;
  endpoint_mode: string;
  base_url: string;
  fixed_host: string;
  fixed_port: number;
  auth_mode: string;
  auth_label: string;
  auth_header: string;
  secret_name: string;
  max_concurrency: number;
  extra_headers: Record<string, string>;
  updated_at: number;
  updated: string;
  revision: number;
  api: APIDTO;
}

const SORT_OPTIONS = [
  { label: 'Name', value: 'name' },
  { label: 'Endpoint', value: 'endpoint' },
  { label: 'Protocol', value: 'protocol' },
  { label: 'Max concurrency', value: 'max_concurrency' },
  { label: 'Updated', value: 'updated' },
  { label: 'Default order', value: '' },
];

const MODE_FILTER_OPTIONS = [
  { label: 'All endpoint modes', value: '' },
  { label: 'API base URL', value: 'api' },
  { label: 'Fixed host and port', value: 'fixed' },
];

const VIRTUAL_THRESHOLD = 60;

const settings = useSettingsStore();
const confirmAction = useConfirmAction();

const search = ref('');
const modeFilter = ref('');
const sortField = ref('name');
const sortOrder = ref(1);
const expandedRows = ref<Record<string, boolean>>({});
const refreshing = ref(false);
const panelError = ref<UiError | null>(null);
const deleting = ref(false);
const rowTestingId = ref<string | null>(null);
const rowTestId = ref<string | null>(null);

const dialogOpen = ref(false);
const editingId = ref<string | null>(null);
const baseline = ref<APIDTO | null>(null);
const draft = reactive<ApiDraft>(createApiDraft());
const attempted = ref(false);
const saving = ref(false);
const testing = ref(false);
const conflict = ref(false);
const localError = ref<UiError | null>(null);

const loading = computed(() => !settings.loaded && settings.loading);
const isCreate = computed(() => editingId.value === null);
const issues = computed(() => validateApiDraft(draft as ApiDraft));
const issueMap = computed(() => {
  const map: Record<string, string> = {};
  for (const issue of issues.value) map[issue.path] = issue.message;
  return map;
});
const dirty = computed(() => {
  if (isCreate.value) return !deepEqual(draft, createApiDraft());
  const base = baseline.value ?? (editingId.value ? settings.apiById(editingId.value) : undefined);
  if (!base) return false;
  return !deepEqual(draft, createApiDraft(base));
});

const loadError = computed(() => settings.errorFor('apis'));
const actionError = computed<UiError | null>(() => {
  if (localError.value) return localError.value;
  if (editingId.value) return settings.errorFor(`api:${editingId.value}`);
  return null;
});
const testResult = computed(() =>
  editingId.value ? (settings.apiTests[editingId.value] ?? null) : null,
);
const testError = computed<UiError | null>(() =>
  editingId.value ? settings.errorFor(`apiTest:${editingId.value}`) : null,
);
const rowTestResult = computed(() => (rowTestId.value ? (settings.apiTests[rowTestId.value] ?? null) : null));
const rowTestError = computed<UiError | null>(() =>
  rowTestId.value ? settings.errorFor(`apiTest:${rowTestId.value}`) : null,
);
const currentApi = computed(() =>
  editingId.value ? settings.apiById(editingId.value) : undefined,
);
const canTest = computed(
  () => !isCreate.value && !dirty.value && !saving.value && !testing.value,
);
const testDisabledHint = computed(() =>
  isCreate.value || dirty.value ? 'Save first to test this endpoint' : '',
);

const secretOptions = computed(() => [
  { label: 'None', value: '' },
  ...settings.secrets.map((secret) => ({
    label: secret.account ? `${secret.name} (${secret.account})` : secret.name,
    value: secret.name,
  })),
]);

const rows = computed<ApiRow[]>(() =>
  settings.apis.map((api) => ({
    id: api.id,
    name: apiDisplayName(api),
    protocol: api.protocol,
    protocol_label:
      PROVIDER_PROTOCOL_OPTIONS.find((option) => option.value === api.protocol)?.label ?? api.protocol,
    endpoint: apiEndpointSummary(api),
    endpoint_mode: api.endpoint_mode,
    base_url: api.base_url,
    fixed_host: api.fixed_host,
    fixed_port: api.fixed_port,
    auth_mode: api.auth_mode,
    auth_label:
      AUTH_MODE_OPTIONS.find((option) => option.value === api.auth_mode)?.label ?? api.auth_mode,
    auth_header: api.auth_header,
    secret_name: api.secret_name,
    max_concurrency: api.max_concurrency,
    extra_headers: api.extra_headers,
    updated_at: api.updated_at,
    updated: formatDateTime(api.updated_at) || 'n/a',
    revision: api.revision,
    api,
  })),
);

const filteredRows = computed(() => {
  const term = search.value.trim().toLowerCase();
  return rows.value.filter((row) => {
    if (modeFilter.value.length > 0 && row.endpoint_mode !== modeFilter.value) return false;
    if (term.length === 0) return true;
    const haystack = [
      row.name,
      row.endpoint,
      row.base_url,
      row.fixed_host,
      row.protocol,
      row.protocol_label,
      row.auth_mode,
      row.auth_label,
      row.auth_header,
      row.secret_name,
      row.id,
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(term);
  });
});

const useVirtual = computed(
  () => filteredRows.value.length > VIRTUAL_THRESHOLD && Object.keys(expandedRows.value).length === 0,
);
const virtualOptions = computed(() => (useVirtual.value ? { itemSize: 46 } : undefined));

async function refresh(): Promise<void> {
  if (refreshing.value) return;
  refreshing.value = true;
  panelError.value = null;
  rowTestId.value = null;
  try {
    await settings.refreshApis();
  } finally {
    refreshing.value = false;
  }
}

function onExpandedRows(value: Record<string, boolean> | unknown[] | null | undefined): void {
  expandedRows.value = !value || Array.isArray(value) ? {} : value;
}

function onRowClick(event: { data?: unknown }): void {
  const row = event.data as ApiRow | undefined;
  if (row?.id) openEdit(row.id);
}

function resetDraft(): void {
  editingId.value = null;
  baseline.value = null;
  attempted.value = false;
  conflict.value = false;
  localError.value = null;
  Object.assign(draft, createApiDraft());
}

function openCreate(): void {
  panelError.value = null;
  rowTestId.value = null;
  settings.clearError('apis');
  resetDraft();
  dialogOpen.value = true;
}

function openEdit(id: string): void {
  const api = settings.apiById(id);
  if (!api) return;
  panelError.value = null;
  rowTestId.value = null;
  settings.clearError(`api:${id}`);
  editingId.value = id;
  baseline.value = { ...api };
  attempted.value = false;
  conflict.value = false;
  localError.value = null;
  Object.assign(draft, createApiDraft(api));
  dialogOpen.value = true;
}

function closeDialog(): void {
  if (saving.value) return;
  dialogOpen.value = false;
  resetDraft();
}

function adoptFresh(api: APIDTO): void {
  editingId.value = api.id;
  baseline.value = { ...api };
  attempted.value = false;
  localError.value = null;
  Object.assign(draft, createApiDraft(api));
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
      if (created) {
        dialogOpen.value = false;
        resetDraft();
      } else {
        localError.value =
          settings.errorFor('apis') ?? { message: 'Could not create this API endpoint', code: 'error' };
      }
      return;
    }
    const id = editingId.value as string;
    const base = baseline.value ?? settings.apiById(id);
    if (!base) {
      localError.value = { message: 'This API endpoint is no longer available', code: 'not_found' };
      return;
    }
    const patch = buildApiPatch(draft as ApiDraft, base);
    if (Object.keys(patch).length === 0) {
      dialogOpen.value = false;
      resetDraft();
      return;
    }
    const updated = await settings.updateApi(id, patch);
    if (updated) {
      dialogOpen.value = false;
      resetDraft();
    } else {
      const err = settings.errorFor(`api:${id}`);
      if (isConflictUiError(err)) conflict.value = true;
      else {
        localError.value = err ?? { message: 'Could not save this API endpoint', code: 'error' };
      }
    }
  } finally {
    saving.value = false;
  }
}

async function reload(): Promise<void> {
  conflict.value = false;
  localError.value = null;
  await settings.refreshApis();
  await nextTick();
  if (!editingId.value) return;
  const fresh = settings.apiById(editingId.value);
  if (fresh) adoptFresh(fresh);
  else localError.value = { message: 'This API endpoint is no longer available', code: 'not_found' };
}

async function overwrite(): Promise<void> {
  const id = editingId.value;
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
    const patch = buildApiPatch(draft as ApiDraft, fresh);
    if (Object.keys(patch).length === 0) {
      baseline.value = { ...fresh };
      conflict.value = false;
      return;
    }
    const updated = await settings.updateApi(id, patch);
    if (updated) {
      dialogOpen.value = false;
      resetDraft();
    } else {
      const err = settings.errorFor(`api:${id}`);
      if (isConflictUiError(err)) conflict.value = true;
      else {
        localError.value = err ?? { message: 'Could not save this API endpoint', code: 'error' };
      }
    }
  } finally {
    saving.value = false;
  }
}

async function testCurrent(): Promise<void> {
  const id = editingId.value;
  if (!id || isCreate.value || dirty.value || testing.value || saving.value) return;
  testing.value = true;
  try {
    await settings.testApi(id);
  } finally {
    testing.value = false;
  }
}

async function testRow(id: string): Promise<void> {
  if (rowTestingId.value) return;
  rowTestingId.value = id;
  rowTestId.value = id;
  panelError.value = null;
  try {
    await settings.testApi(id);
  } finally {
    rowTestingId.value = null;
  }
}

function confirmDelete(api: APIDTO): void {
  confirmAction({
    header: 'Delete API endpoint',
    message: `Delete API endpoint "${apiDisplayName(api)}" (${apiEndpointSummary(api)}, ${api.id})? Connections that reference it lose their endpoint base; this cannot be undone.`,
    acceptLabel: 'Delete API',
    destructive: true,
    accept: async () => {
      if (deleting.value) return;
      deleting.value = true;
      panelError.value = null;
      localError.value = null;
      try {
        const ok = await settings.deleteApi(api.id);
        if (ok) {
          if (rowTestId.value === api.id) rowTestId.value = null;
          if (editingId.value === api.id) {
            dialogOpen.value = false;
            resetDraft();
          }
        } else {
          const error = settings.errorFor(`api:${api.id}`) ?? {
            message: 'Could not delete this API endpoint',
            code: 'error',
          };
          if (dialogOpen.value && editingId.value === api.id) localError.value = error;
          else panelError.value = error;
        }
      } finally {
        deleting.value = false;
      }
    },
  });
}
</script>

<template>
  <Card class="conn-card">
    <template #content>
      <div class="u-col u-gap-3">
        <div class="conn-toolbar u-flex u-gap-2" role="toolbar" aria-label="API endpoints toolbar">
          <InputText
            v-model="search"
            size="small"
            placeholder="Search endpoints by name, URL, protocol, secret, or id"
            aria-label="Search API endpoints"
            style="flex: 1 1 14rem; min-width: 10rem"
          />
          <div class="toolbar-select">
            <Select
              input-id="apis-mode-filter"
              :model-value="modeFilter"
              :options="MODE_FILTER_OPTIONS"
              option-label="label"
              option-value="value"
              aria-label="Filter API endpoints by mode"
              style="width: 100%"
              @update:model-value="(value: string | null | undefined) => { modeFilter = value ?? ''; }"
            />
          </div>
          <div class="toolbar-select">
            <Select
              input-id="apis-sort"
              :model-value="sortField"
              :options="SORT_OPTIONS"
              option-label="label"
              option-value="value"
              aria-label="Sort API endpoints"
              style="width: 100%"
              @update:model-value="(value: string | null | undefined) => { sortField = value ?? ''; sortOrder = 1; }"
            />
          </div>
          <span class="u-grow"></span>
          <Button
            label="Refresh"
            size="small"
            severity="secondary"
            outlined
            :loading="refreshing"
            :disabled="refreshing"
            @click="refresh"
          />
          <Button label="New API endpoint" size="small" @click="openCreate" />
        </div>

        <small class="u-muted">
          Click a row to edit or use the expander for endpoint details. Test probes the stored endpoint.
        </small>

        <ErrorAlert :error="panelError" />
        <ErrorAlert :error="loadError" retry-label="Retry" @retry="refresh" />
        <ErrorAlert :error="rowTestError" />
        <Message
          v-if="rowTestResult"
          :severity="rowTestResult.ok ? 'success' : 'error'"
          :closable="false"
          role="status"
        >
          {{ describeConnectionTest(rowTestResult) }}
        </Message>

        <div
          v-if="loading"
          class="u-col u-gap-2"
          aria-busy="true"
          aria-label="Loading API endpoints"
        >
          <Skeleton width="100%" height="3rem" border-radius="6px" />
          <Skeleton width="100%" height="3rem" border-radius="6px" />
        </div>

        <div v-else-if="rows.length === 0" class="u-muted">
          No API endpoints yet. Add one before creating connections.
        </div>
        <div v-else-if="filteredRows.length === 0" class="u-muted">
          No API endpoints match the current search or filter.
        </div>
        <DataTable
          v-else
          :value="filteredRows"
          data-key="id"
          size="small"
          striped-rows
          sort-mode="single"
          removable-sort
          :sort-field="sortField"
          :sort-order="sortOrder"
          :expanded-rows="expandedRows"
          :scrollable="useVirtual"
          :scroll-height="useVirtual ? 'min(60vh, 32rem)' : undefined"
          :virtual-scroller-options="virtualOptions"
          :pt="{ table: { style: 'min-width: 42rem' } }"
          @update:sort-field="(value: string | null) => { sortField = value ?? ''; }"
          @update:sort-order="(value: number | undefined) => { sortOrder = value ?? 1; }"
          @update:expanded-rows="onExpandedRows"
          @row-click="onRowClick"
        >
          <Column expander style="width: 3rem" />
          <Column field="name" header="Name" sortable />
          <Column field="endpoint" header="Endpoint" sortable />
          <Column field="protocol" header="Protocol" sortable>
            <template #body="{ data }">{{ data.protocol_label }}</template>
          </Column>
          <Column field="auth_mode" header="Auth" sortable>
            <template #body="{ data }">{{ data.auth_label }}</template>
          </Column>
          <Column field="max_concurrency" header="Max concurrency" sortable />
          <Column header="Actions" style="width: 13rem">
            <template #body="{ data }">
              <div class="u-flex u-gap-1" style="flex-wrap: wrap" @click.stop>
                <Button
                  label="Edit"
                  size="small"
                  severity="secondary"
                  text
                  :aria-label="`Edit API endpoint ${data.name}`"
                  @click.stop="openEdit(data.id)"
                />
                <Button
                  label="Test"
                  size="small"
                  severity="secondary"
                  text
                  :loading="rowTestingId === data.id"
                  :disabled="rowTestingId !== null && rowTestingId !== data.id"
                  :aria-label="`Test API endpoint ${data.name}`"
                  @click.stop="testRow(data.id)"
                />
                <Button
                  label="Delete"
                  size="small"
                  severity="danger"
                  text
                  :loading="deleting"
                  :aria-label="`Delete API endpoint ${data.name}`"
                  @click.stop="confirmDelete(data.api as APIDTO)"
                />
              </div>
            </template>
          </Column>
          <template #expansion="{ data }">
            <dl class="detail-dl">
              <dt>Name</dt>
              <dd>{{ data.name }}</dd>
              <dt>Id</dt>
              <dd>{{ data.id }}</dd>
              <dt>Protocol</dt>
              <dd>{{ data.protocol_label }}</dd>
              <dt>Endpoint mode</dt>
              <dd>{{ data.endpoint_mode }}</dd>
              <dt>Base URL</dt>
              <dd>{{ data.base_url || 'Not set' }}</dd>
              <dt>Fixed host</dt>
              <dd>{{ data.fixed_host || 'Not set' }}</dd>
              <dt>Fixed port</dt>
              <dd>{{ data.fixed_port || 'Not set' }}</dd>
              <dt>Auth mode</dt>
              <dd>{{ data.auth_label }}</dd>
              <dt>Auth header</dt>
              <dd>{{ data.auth_header || 'Not set' }}</dd>
              <dt>Secret reference</dt>
              <dd>{{ data.secret_name || 'None' }}</dd>
              <dt>Max concurrency</dt>
              <dd>{{ data.max_concurrency }}</dd>
              <dt>Extra headers</dt>
              <dd><pre class="detail-pre">{{ formatJsonText(data.extra_headers) }}</pre></dd>
              <dt>Updated</dt>
              <dd>{{ data.updated }}</dd>
            </dl>
          </template>
        </DataTable>
      </div>
    </template>
  </Card>

  <Dialog
    :visible="dialogOpen"
    modal
    :header="isCreate ? 'New API endpoint' : `Edit API endpoint: ${draft.name || 'Untitled'}`"
    :style="{ width: 'min(44rem, 94vw)' }"
    @update:visible="(value: boolean) => { if (!value) closeDialog(); }"
  >
    <div class="u-col u-gap-3">
      <ConflictBanner
        :visible="conflict"
        :busy="saving"
        @reload="reload"
        @overwrite="overwrite"
      />
      <ErrorAlert :error="conflict ? null : actionError" />

      <div class="u-col u-gap-1">
        <label for="api-dialog-name">Name <span aria-hidden="true">*</span></label>
        <InputText
          id="api-dialog-name"
          v-model="draft.name"
          placeholder="e.g. OpenAI - primary key"
          :invalid="attempted && Boolean(issueMap.name)"
          :aria-invalid="attempted && Boolean(issueMap.name)"
          style="width: 100%"
        />
        <small v-if="attempted && issueMap.name" class="field-error" role="alert">
          {{ issueMap.name }}
        </small>
      </div>

      <div class="u-grid-fields">
        <div class="u-col u-gap-1">
          <label for="api-dialog-protocol">Protocol</label>
          <Select
            input-id="api-dialog-protocol"
            :model-value="draft.protocol"
            :options="PROVIDER_PROTOCOL_OPTIONS"
            option-label="label"
            option-value="value"
            style="width: 100%"
            @update:model-value="(value: string | null | undefined) => { draft.protocol = value || 'openai'; }"
          />
        </div>
        <div class="u-col u-gap-1">
          <label for="api-dialog-endpoint-mode">Endpoint mode</label>
          <Select
            input-id="api-dialog-endpoint-mode"
            :model-value="draft.endpoint_mode"
            :options="ENDPOINT_MODE_OPTIONS"
            option-label="label"
            option-value="value"
            style="width: 100%"
            @update:model-value="(value: string | null | undefined) => { draft.endpoint_mode = value || 'api'; }"
          />
        </div>
      </div>
      <small v-if="attempted && issueMap.endpoint_mode" class="field-error" role="alert">
        {{ issueMap.endpoint_mode }}
      </small>

      <div v-if="draft.endpoint_mode === 'api'" class="u-col u-gap-1">
        <label for="api-dialog-base-url">Base URL <span aria-hidden="true">*</span></label>
        <InputText
          id="api-dialog-base-url"
          v-model="draft.base_url"
          placeholder="https://api.example.com/v1"
          :invalid="attempted && Boolean(issueMap.base_url)"
          :aria-invalid="attempted && Boolean(issueMap.base_url)"
          style="width: 100%"
        />
        <small v-if="baseUrlSchemeHint(draft.base_url)" class="u-muted">
          {{ baseUrlSchemeHint(draft.base_url) }}
        </small>
        <small v-if="attempted && issueMap.base_url" class="field-error" role="alert">
          {{ issueMap.base_url }}
        </small>
      </div>
      <div v-else class="u-grid-fields">
        <div class="u-col u-gap-1">
          <label for="api-dialog-host">Fixed host <span aria-hidden="true">*</span></label>
          <InputText
            id="api-dialog-host"
            v-model="draft.fixed_host"
            placeholder="127.0.0.1"
            :invalid="attempted && Boolean(issueMap.fixed_host)"
            style="width: 100%"
          />
          <small v-if="attempted && issueMap.fixed_host" class="field-error" role="alert">
            {{ issueMap.fixed_host }}
          </small>
        </div>
        <div class="u-col u-gap-1">
          <label for="api-dialog-port">Fixed port <span aria-hidden="true">*</span></label>
          <InputNumber
            input-id="api-dialog-port"
            :model-value="draftNumberValue(draft.fixed_port)"
            :max-fraction-digits="0"
            :use-grouping="false"
            :allow-empty="true"
            :placeholder="'1-65535'"
            :invalid="attempted && Boolean(issueMap.fixed_port)"
            :aria-invalid="attempted && Boolean(issueMap.fixed_port)"
            style="width: 100%"
            @update:model-value="(value: number | string | null | undefined) => { draft.fixed_port = draftNumberText(value); }"
          />
          <small v-if="attempted && issueMap.fixed_port" class="field-error" role="alert">
            {{ issueMap.fixed_port }}
          </small>
        </div>
      </div>

      <div class="u-grid-fields">
        <div class="u-col u-gap-1">
          <label for="api-dialog-auth-mode">Auth mode</label>
          <Select
            input-id="api-dialog-auth-mode"
            :model-value="draft.auth_mode"
            :options="AUTH_MODE_OPTIONS"
            option-label="label"
            option-value="value"
            style="width: 100%"
            @update:model-value="(value: string | null | undefined) => { draft.auth_mode = value || 'bearer'; }"
          />
        </div>
        <div v-if="draft.auth_mode === 'header'" class="u-col u-gap-1">
          <label for="api-dialog-auth-header">Header name <span aria-hidden="true">*</span></label>
          <InputText
            id="api-dialog-auth-header"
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
          <label for="api-dialog-secret">Secret reference</label>
          <Select
            input-id="api-dialog-secret"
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
          <label for="api-dialog-max-concurrency">
            Max concurrency <span aria-hidden="true">*</span>
          </label>
          <InputNumber
            input-id="api-dialog-max-concurrency"
            :model-value="draftNumberValue(draft.max_concurrency)"
            :max-fraction-digits="0"
            :use-grouping="false"
            :allow-empty="true"
            placeholder="Positive whole number"
            :invalid="attempted && Boolean(issueMap.max_concurrency)"
            :aria-invalid="attempted && Boolean(issueMap.max_concurrency)"
            style="width: 100%"
            @update:model-value="(value: number | string | null | undefined) => { draft.max_concurrency = draftNumberText(value); }"
          />
          <small v-if="attempted && issueMap.max_concurrency" class="field-error" role="alert">
            {{ issueMap.max_concurrency }}
          </small>
        </div>
      </div>

      <div class="u-col u-gap-1">
        <label for="api-dialog-extra-headers">Extra headers (JSON object of strings)</label>
        <Textarea
          id="api-dialog-extra-headers"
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

      <ErrorAlert :error="testError" />
      <Message
        v-if="testResult"
        :severity="testResult.ok ? 'success' : 'error'"
        :closable="false"
        role="status"
      >
        {{ describeConnectionTest(testResult) }}
      </Message>
      <small v-if="testDisabledHint" class="u-muted">{{ testDisabledHint }}</small>
    </div>
    <template #footer>
      <div class="dialog-footer u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
        <Button
          v-if="!isCreate && currentApi"
          label="Delete"
          size="small"
          severity="danger"
          outlined
          :loading="deleting"
          :disabled="deleting || saving || testing"
          @click="confirmDelete(currentApi as APIDTO)"
        />
        <span class="u-grow"></span>
        <Button
          label="Test"
          size="small"
          severity="secondary"
          outlined
          :loading="testing"
          :disabled="!canTest"
          :title="canTest ? 'Test API endpoint' : 'Save first to test this endpoint'"
          @click="testCurrent"
        />
        <Button
          label="Cancel"
          severity="secondary"
          text
          :disabled="saving"
          @click="closeDialog"
        />
        <Button
          :label="isCreate ? 'Create API endpoint' : 'Save API endpoint'"
          :loading="saving"
          :disabled="saving"
          @click="save"
        />
      </div>
    </template>
  </Dialog>
</template>

<style scoped>
.conn-card {
  min-width: 0;
}
.conn-toolbar {
  align-items: center;
  flex-wrap: wrap;
}
.toolbar-select {
  flex: 0 1 10rem;
  min-width: 8rem;
}
.detail-dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.2rem 0.75rem;
  margin: 0;
  font-size: 0.84rem;
}
.detail-dl dt {
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.detail-dl dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.detail-pre {
  margin: 0;
  font-size: 0.74rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.field-error {
  color: var(--p-message-error-color, #dc2626);
  font-size: 0.8rem;
}
</style>
