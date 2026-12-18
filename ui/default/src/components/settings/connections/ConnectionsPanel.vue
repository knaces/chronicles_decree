<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  AutoComplete,
  Button,
  Card,
  Column,
  DataTable,
  Dialog,
  Fieldset,
  InlineMessage,
  InputNumber,
  InputText,
  Message,
  Panel,
  Select,
  Skeleton,
  Tag,
  Textarea,
  ToggleButton,
} from 'openvue';
import { ChevronDownIcon, ChevronRightIcon } from '@/design';
import { useSettingsStore } from '@/stores';
import type { ConnectionDTO } from '@/contracts/wire.generated';
import type { UiError } from '@/stores';
import { formatDateTime } from '@/composables/format';
import { useConfirmAction } from '@/composables/useConfirmAction';
import ConflictBanner from '@/components/settings/ConflictBanner.vue';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import RoleStars from '@/components/settings/RoleStars.vue';
import {
  CONNECTION_TYPE_OPTIONS,
  apiDisplayName,
  apiEndpointSummary,
  assignedRoleLabels,
  buildConnectionCreate,
  buildConnectionPatch,
  cacheGroupingAvailable,
  connectionIdFromQuery,
  createConnectionDraft,
  describeConnectionTest,
  draftNumberText,
  draftNumberValue,
  effectiveConcurrency,
  groupConnectionsByCache,
  modelContextWindow,
  summarizeJsonObject,
  validateConnectionDraft,
} from '@/components/settings/connection-helpers';
import type { ConnectionDraft } from '@/components/settings/connection-helpers';
import {
  deepEqual,
  isConflictUiError,
  parseOptionalNumber,
} from '@/components/settings/settings-helpers';

// Connections tab: contained table with search/filter/sort/virtual scrolling,
// row expansion for detailed configuration summaries, row test/delete actions,
// and a create/edit dialog with explicit numeric inputs, model lookup, advanced
// collapsible JSON sections, role stars, conflict handling, and stored test.

type JsonEditorKey =
  | 'options_json'
  | 'provider_config_json'
  | 'extra_headers_json'
  | 'scroll_json'
  | 'party_json';

const JSON_EDITORS: ReadonlyArray<{ key: JsonEditorKey; label: string; hint: string }> = [
  { key: 'options_json', label: 'Options (JSON)', hint: 'Sampling and generation options object.' },
  {
    key: 'provider_config_json',
    label: 'Provider config (JSON)',
    hint: 'Protocol/provider-specific configuration object.',
  },
  {
    key: 'extra_headers_json',
    label: 'Extra headers (JSON)',
    hint: 'JSON object of string header names and values.',
  },
  { key: 'scroll_json', label: 'Scroll overrides (JSON)', hint: 'Connection-scoped scroll overrides.' },
  { key: 'party_json', label: 'Party overrides (JSON)', hint: 'Connection-scoped party overrides.' },
];

const JSON_EDITOR_KEYS: readonly JsonEditorKey[] = JSON_EDITORS.map((editor) => editor.key);

const SORT_OPTIONS = [
  { label: 'Name', value: 'name' },
  { label: 'Model', value: 'model' },
  { label: 'API', value: 'api_name' },
  { label: 'Context size', value: 'context_size' },
  { label: 'Cache group', value: 'cache_order' },
  { label: 'Updated', value: 'updated' },
  { label: 'Default order', value: '' },
];

const TYPE_FILTER_OPTIONS = [
  { label: 'All types', value: '' },
  { label: 'Chat', value: 'chat' },
  { label: 'Image', value: 'image' },
];

const VIRTUAL_THRESHOLD = 60;

interface ConnectionRow {
  id: string;
  name: string;
  type: string;
  api_id: string;
  api_name: string;
  api_endpoint: string;
  api_summary: string;
  model: string;
  context_size: number;
  max_concurrency: number;
  effective_label: string;
  tokenizer: string;
  cache_identity: string;
  cache_group: string;
  cache_label: string;
  cache_severity: 'success' | 'warn' | 'secondary';
  cache_order: number;
  roles: string[];
  roles_text: string;
  options_summary: string;
  provider_config_summary: string;
  headers_summary: string;
  scroll_summary: string;
  party_summary: string;
  updated: string;
  revision: number;
  connection: ConnectionDTO;
}

const settings = useSettingsStore();
const route = useRoute();
const router = useRouter();
const confirmAction = useConfirmAction();

const search = ref('');
const typeFilter = ref('');
const sortField = ref('name');
const sortOrder = ref(1);
const expandedRows = ref<Record<string, boolean>>({});
const cacheMode = ref(false);
const refreshing = ref(false);
const panelError = ref<UiError | null>(null);
const deleting = ref(false);
const rowTestingId = ref<string | null>(null);
const rowTestId = ref<string | null>(null);

const dialogOpen = ref(false);
const editingId = ref<string | null>(null);
const baseline = ref<ConnectionDTO | null>(null);
const draft = reactive<ConnectionDraft>(createConnectionDraft());
const attempted = ref(false);
const saving = ref(false);
const testing = ref(false);
const conflict = ref(false);
const localError = ref<UiError | null>(null);
const advancedOpen = reactive<Record<JsonEditorKey, boolean>>({
  options_json: false,
  provider_config_json: false,
  extra_headers_json: false,
  scroll_json: false,
  party_json: false,
});
const apiModels = ref<string[]>([]);
const modelsLoading = ref(false);

const loading = computed(() => !settings.loaded && settings.loading);
const loadError = computed(() => settings.errorFor('connections'));

const cacheGrouping = computed(() =>
  groupConnectionsByCache(settings.connections, settings.apis, settings.secrets, {
    error: settings.errorFor('connections')?.message ?? null,
  }),
);
const cacheAvailable = computed(() =>
  cacheGroupingAvailable(cacheGrouping.value, settings.connections.length),
);
const effectiveCacheMode = computed(() => cacheMode.value && cacheAvailable.value);
const cacheUnavailableNote = computed<string | null>(() => {
  if (cacheAvailable.value || settings.connections.length === 0) return null;
  if (settings.errorFor('connections')) return null;
  return cacheGrouping.value.error;
});
const cacheMetaByIdentity = computed(() => {
  const map = new Map<string, { index: number; group: (typeof cacheGrouping.value.groups)[number] }>();
  cacheGrouping.value.groups.forEach((group, index) => {
    if (group.identity) map.set(group.identity, { index, group });
  });
  return map;
});

const orderedConnections = computed<ConnectionDTO[]>(() => {
  if (effectiveCacheMode.value) {
    const out: ConnectionDTO[] = [];
    for (const group of cacheGrouping.value.groups) out.push(...group.connections);
    return out;
  }
  return settings.connections;
});

const rows = computed<ConnectionRow[]>(() =>
  orderedConnections.value.map((connection) => {
    const api = settings.apiById(connection.api_id);
    const identity =
      typeof connection.cache_identity === 'string' ? connection.cache_identity.trim() : '';
    const meta = identity.length > 0 ? cacheMetaByIdentity.value.get(identity) : undefined;
    const group = meta?.group;
    const roles = assignedRoleLabels(connection.id, settings.connectionRoles);
    const effective = effectiveConcurrency(api, connection);
    const apiName = api ? apiDisplayName(api) : 'Unknown API';
    const apiEndpoint = api ? apiEndpointSummary(api) : '';
    return {
      id: connection.id,
      name: connection.name,
      type: connection.type,
      api_id: connection.api_id,
      api_name: apiName,
      api_endpoint: apiEndpoint,
      api_summary: api ? `${apiName} - ${api.protocol} - ${apiEndpoint}` : 'No API endpoint',
      model: connection.model,
      context_size: connection.context_size,
      max_concurrency: connection.max_concurrency,
      effective_label: effective.label,
      tokenizer: connection.tokenizer,
      cache_identity: identity,
      cache_group: group?.baseLabel ?? '',
      cache_label: group?.label ?? '',
      cache_severity: group
        ? group.separateCache
          ? 'warn'
          : group.sameCache
            ? 'success'
            : 'secondary'
        : 'secondary',
      cache_order: meta?.index ?? 0,
      roles,
      roles_text: roles.length > 0 ? roles.join(', ') : 'No default roles',
      options_summary: summarizeJsonObject(connection.options),
      provider_config_summary: summarizeJsonObject(connection.provider_config),
      headers_summary: summarizeJsonObject(connection.extra_headers),
      scroll_summary: summarizeJsonObject(connection.scroll),
      party_summary: summarizeJsonObject(connection.party),
      updated: formatDateTime(connection.updated_at) || 'n/a',
      revision: connection.revision,
      connection,
    };
  }),
);

const filteredRows = computed(() => {
  const term = search.value.trim().toLowerCase();
  return rows.value.filter((row) => {
    if (typeFilter.value.length > 0 && row.type.toLowerCase() !== typeFilter.value) return false;
    if (term.length === 0) return true;
    const haystack = [
      row.name,
      row.type,
      row.model,
      row.tokenizer,
      row.api_name,
      row.api_endpoint,
      row.roles_text,
      row.cache_identity,
      row.cache_group,
      row.cache_label,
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

const isCreate = computed(() => editingId.value === null);
const issues = computed(() => validateConnectionDraft(draft as ConnectionDraft));
const issueMap = computed(() => {
  const map: Record<string, string> = {};
  for (const issue of issues.value) map[issue.path] = issue.message;
  return map;
});
const dirty = computed(() => {
  if (isCreate.value) return !deepEqual(draft, createConnectionDraft());
  const base = baseline.value ?? (editingId.value ? settings.connectionById(editingId.value) : undefined);
  if (!base) return false;
  return !deepEqual(draft, createConnectionDraft(base));
});

const apiOptions = computed(() =>
  settings.apis.map((api) => ({
    label: `${apiDisplayName(api)} - ${api.protocol} - ${apiEndpointSummary(api)}`,
    value: api.id,
  })),
);
const chosenApi = computed(() => settings.apiById(draft.api_id));

const modelSuggestions = computed(() => {
  const names = new Set<string>(apiModels.value);
  if (draft.model.trim().length > 0) names.add(draft.model.trim());
  return [...names];
});
const modelLookup = computed(() => settings.modelLookup);
const lookupEntry = computed(() => modelLookup.value?.entry ?? null);
const lookupWindow = computed(() => modelContextWindow(modelLookup.value));

const effective = computed(() => {
  const parsed = parseOptionalNumber(draft.max_concurrency, { integer: true, min: 1 });
  return effectiveConcurrency(chosenApi.value, {
    max_concurrency: parsed.ok ? parsed.value : null,
  });
});

const actionError = computed<UiError | null>(() => {
  if (localError.value) return localError.value;
  if (editingId.value) return settings.errorFor(`connection:${editingId.value}`);
  return null;
});
const testError = computed<UiError | null>(() =>
  editingId.value ? settings.errorFor(`connectionTest:${editingId.value}`) : null,
);
const testResult = computed(() =>
  editingId.value ? (settings.connectionTests[editingId.value] ?? null) : null,
);
const rowTestResult = computed(() =>
  rowTestId.value ? (settings.connectionTests[rowTestId.value] ?? null) : null,
);
const rowTestError = computed<UiError | null>(() =>
  rowTestId.value ? settings.errorFor(`connectionTest:${rowTestId.value}`) : null,
);
const lookupError = computed(() => settings.errorFor('modelLookup'));
const modelsError = computed(() => settings.errorFor(`apiModels:${draft.api_id}`));
const currentConnection = computed(() =>
  editingId.value ? settings.connectionById(editingId.value) : undefined,
);
const dialogRoleLabels = computed(() =>
  editingId.value ? assignedRoleLabels(editingId.value, settings.connectionRoles) : [],
);
const canTestConnection = computed(
  () => !isCreate.value && !dirty.value && !saving.value && !testing.value,
);
const connectionTestHint = computed(() =>
  isCreate.value || dirty.value ? 'Save first to test this connection' : '',
);

function setCacheMode(value: boolean): void {
  if (!cacheAvailable.value) {
    cacheMode.value = false;
    return;
  }
  cacheMode.value = value;
  if (value) {
    sortField.value = 'cache_order';
    sortOrder.value = 1;
  } else if (sortField.value === 'cache_order') {
    sortField.value = 'name';
    sortOrder.value = 1;
  }
}

watch(cacheAvailable, (available) => {
  if (!available) cacheMode.value = false;
});

async function refresh(): Promise<void> {
  if (refreshing.value) return;
  refreshing.value = true;
  panelError.value = null;
  rowTestId.value = null;
  try {
    await settings.refreshConnections();
  } finally {
    refreshing.value = false;
  }
}

function onExpandedRows(value: Record<string, boolean> | unknown[] | null | undefined): void {
  expandedRows.value = !value || Array.isArray(value) ? {} : value;
}

function onRowClick(event: { data?: unknown }): void {
  const row = event.data as ConnectionRow | undefined;
  if (row?.id) openEdit(row.id);
}

function clearQuerySelection(): void {
  if (connectionIdFromQuery(route.query) === null) return;
  const query = { ...route.query };
  delete query.connection;
  void router.replace({ query });
}

function resetAdvanced(): void {
  for (const key of JSON_EDITOR_KEYS) advancedOpen[key] = false;
}

function resetDraft(): void {
  editingId.value = null;
  baseline.value = null;
  attempted.value = false;
  conflict.value = false;
  localError.value = null;
  apiModels.value = [];
  resetAdvanced();
  Object.assign(draft, createConnectionDraft());
}

function openCreate(): void {
  panelError.value = null;
  rowTestId.value = null;
  settings.clearError('connections');
  resetDraft();
  dialogOpen.value = true;
}

function openEdit(id: string): void {
  const connection = settings.connectionById(id);
  if (!connection) return;
  panelError.value = null;
  rowTestId.value = null;
  settings.clearError(`connection:${id}`);
  editingId.value = id;
  baseline.value = { ...connection };
  attempted.value = false;
  conflict.value = false;
  localError.value = null;
  apiModels.value = [];
  resetAdvanced();
  Object.assign(draft, createConnectionDraft(connection));
  dialogOpen.value = true;
}

function closeDialog(): void {
  if (saving.value) return;
  dialogOpen.value = false;
  resetDraft();
  clearQuerySelection();
}

function adoptFresh(connection: ConnectionDTO): void {
  editingId.value = connection.id;
  baseline.value = { ...connection };
  attempted.value = false;
  localError.value = null;
  resetAdvanced();
  Object.assign(draft, createConnectionDraft(connection));
}

function expandInvalidSections(): void {
  for (const key of JSON_EDITOR_KEYS) {
    if (issueMap.value[key]) advancedOpen[key] = true;
  }
}

async function save(): Promise<void> {
  attempted.value = true;
  expandInvalidSections();
  if (issues.value.length > 0 || saving.value) return;
  saving.value = true;
  conflict.value = false;
  localError.value = null;
  try {
    if (isCreate.value) {
      const created = await settings.createConnection(
        buildConnectionCreate(draft as ConnectionDraft),
      );
      if (created) {
        dialogOpen.value = false;
        resetDraft();
        clearQuerySelection();
      } else {
        localError.value =
          settings.errorFor('connections') ?? {
            message: 'Could not create this connection',
            code: 'error',
          };
      }
      return;
    }
    const id = editingId.value as string;
    const base = baseline.value ?? settings.connectionById(id);
    if (!base) {
      localError.value = { message: 'This connection is no longer available', code: 'not_found' };
      return;
    }
    const patch = buildConnectionPatch(draft as ConnectionDraft, base);
    if (Object.keys(patch).length === 0) {
      dialogOpen.value = false;
      resetDraft();
      clearQuerySelection();
      return;
    }
    const updated = await settings.updateConnection(id, patch);
    if (updated) {
      dialogOpen.value = false;
      resetDraft();
      clearQuerySelection();
    } else {
      const err = settings.errorFor(`connection:${id}`);
      if (isConflictUiError(err)) conflict.value = true;
      else {
        localError.value = err ?? { message: 'Could not save this connection', code: 'error' };
      }
    }
  } finally {
    saving.value = false;
  }
}

async function reload(): Promise<void> {
  conflict.value = false;
  localError.value = null;
  await settings.refreshConnections();
  await nextTick();
  if (!editingId.value) return;
  const fresh = settings.connectionById(editingId.value);
  if (fresh) adoptFresh(fresh);
  else localError.value = { message: 'This connection is no longer available', code: 'not_found' };
}

async function overwrite(): Promise<void> {
  const id = editingId.value;
  if (!id || saving.value) return;
  conflict.value = false;
  saving.value = true;
  localError.value = null;
  try {
    await settings.refreshConnections();
    await nextTick();
    const fresh = settings.connectionById(id);
    if (!fresh) {
      localError.value = { message: 'This connection is no longer available', code: 'not_found' };
      return;
    }
    const patch = buildConnectionPatch(draft as ConnectionDraft, fresh);
    if (Object.keys(patch).length === 0) {
      baseline.value = { ...fresh };
      conflict.value = false;
      return;
    }
    const updated = await settings.updateConnection(id, patch);
    if (updated) {
      dialogOpen.value = false;
      resetDraft();
      clearQuerySelection();
    } else {
      const err = settings.errorFor(`connection:${id}`);
      if (isConflictUiError(err)) conflict.value = true;
      else {
        localError.value = err ?? { message: 'Could not save this connection', code: 'error' };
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
    await settings.testConnection(id);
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
    await settings.testConnection(id);
  } finally {
    rowTestingId.value = null;
  }
}

function confirmDelete(connection: ConnectionDTO): void {
  const roles = assignedRoleLabels(connection.id, settings.connectionRoles);
  const roleNote = roles.length > 0 ? ` It is assigned as the default for: ${roles.join(', ')}.` : '';
  confirmAction({
    header: 'Delete connection',
    message: `Delete connection "${connection.name}"? Chats using it lose their connection until another is chosen.${roleNote} This cannot be undone.`,
    acceptLabel: 'Delete connection',
    destructive: true,
    accept: async () => {
      if (deleting.value) return;
      deleting.value = true;
      panelError.value = null;
      localError.value = null;
      try {
        const ok = await settings.deleteConnection(connection.id);
        if (ok) {
          if (rowTestId.value === connection.id) rowTestId.value = null;
          if (editingId.value === connection.id) {
            dialogOpen.value = false;
            resetDraft();
            clearQuerySelection();
          }
        } else {
          const error = settings.errorFor(`connection:${connection.id}`) ?? {
            message: 'Could not delete this connection',
            code: 'error',
          };
          if (dialogOpen.value && editingId.value === connection.id) localError.value = error;
          else panelError.value = error;
        }
      } finally {
        deleting.value = false;
      }
    },
  });
}

async function fetchModels(): Promise<void> {
  const apiId = draft.api_id;
  if (!apiId || modelsLoading.value) {
    if (!apiId) {
      localError.value = { message: 'Choose an API endpoint first', code: 'validation' };
    }
    return;
  }
  modelsLoading.value = true;
  localError.value = null;
  try {
    const res = await settings.listApiModels(apiId);
    if (res) apiModels.value = res.models.map((model) => model.id).filter((id) => id.length > 0);
  } finally {
    modelsLoading.value = false;
  }
}

function lookupModel(): void {
  if (draft.model.trim().length === 0) {
    localError.value = { message: 'Enter or choose a model first', code: 'validation' };
    return;
  }
  localError.value = null;
  void settings.lookupModel(draft.model.trim(), chosenApi.value?.protocol);
}

function prefillContextSize(): void {
  const window = lookupWindow.value;
  if (window === null) return;
  draft.context_size = String(window);
}

function maybeOpenFromQuery(): void {
  if (dialogOpen.value) return;
  const id = connectionIdFromQuery(route.query);
  if (!id) return;
  if (settings.connectionById(id)) openEdit(id);
}

watch(
  () => route.query.connection,
  () => {
    maybeOpenFromQuery();
  },
  { immediate: true },
);
watch(
  () => settings.connections,
  () => {
    maybeOpenFromQuery();
  },
);
</script>

<template>
  <Card class="conn-card">
    <template #content>
      <div class="u-col u-gap-3">
        <div class="conn-toolbar u-flex u-gap-2" role="toolbar" aria-label="Connections toolbar">
          <InputText
            v-model="search"
            size="small"
            placeholder="Search connections by name, model, API, role, or cache"
            aria-label="Search connections"
            style="flex: 1 1 14rem; min-width: 10rem"
          />
          <div class="toolbar-select">
            <Select
              input-id="connections-type-filter"
              :model-value="typeFilter"
              :options="TYPE_FILTER_OPTIONS"
              option-label="label"
              option-value="value"
              aria-label="Filter connections by type"
              style="width: 100%"
              @update:model-value="(value: string | null | undefined) => { typeFilter = value ?? ''; }"
            />
          </div>
          <div class="toolbar-select">
            <Select
              input-id="connections-sort"
              :model-value="sortField"
              :options="SORT_OPTIONS"
              option-label="label"
              option-value="value"
              aria-label="Sort connections"
              style="width: 100%"
              @update:model-value="(value: string | null | undefined) => { sortField = value ?? ''; sortOrder = 1; }"
            />
          </div>
          <ToggleButton
            v-if="cacheAvailable"
            :model-value="effectiveCacheMode"
            :on-label="`Cache (${cacheGrouping.count})`"
            :off-label="`List (${settings.connections.length})`"
            size="small"
            :title="
              effectiveCacheMode
                ? 'Show flat connection list'
                : 'Group connections by cache identity (session-only)'
            "
            aria-label="Toggle cache grouping"
            @update:model-value="setCacheMode"
          />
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
          <Button label="New connection" size="small" @click="openCreate" />
        </div>

        <small class="u-muted">
          Click a row to edit or use the expander for full details. Effective concurrency is the minimum
          of the API and connection caps.
        </small>

        <InlineMessage v-if="cacheUnavailableNote" severity="warn" role="status">
          {{ cacheUnavailableNote }} Showing the flat list.
        </InlineMessage>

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
          aria-label="Loading connections"
        >
          <Skeleton width="100%" height="3rem" border-radius="6px" />
          <Skeleton width="100%" height="3rem" border-radius="6px" />
        </div>

        <div v-else-if="rows.length === 0" class="u-muted">
          No connections yet. Add an API endpoint, then create a connection profile.
        </div>
        <div v-else-if="filteredRows.length === 0" class="u-muted">
          No connections match the current search or filter.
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
          :pt="{ table: { style: 'min-width: 52rem' } }"
          @update:sort-field="(value: string | null) => { sortField = value ?? ''; }"
          @update:sort-order="(value: number | undefined) => { sortOrder = value ?? 1; }"
          @update:expanded-rows="onExpandedRows"
          @row-click="onRowClick"
        >
          <Column expander style="width: 3rem" />
          <Column field="name" header="Name" sortable>
            <template #body="{ data }">
              <div class="u-col u-gap-1">
                <span class="u-flex u-gap-1" style="align-items: center; flex-wrap: wrap">
                  <strong>{{ data.name }}</strong>
                  <Tag :value="data.type || 'unknown'" severity="secondary" />
                </span>
                <span v-if="data.roles.length > 0" class="u-flex u-gap-1" style="flex-wrap: wrap">
                  <Tag v-for="role in data.roles" :key="role" :value="role" severity="warn" />
                </span>
              </div>
            </template>
          </Column>
          <Column field="model" header="Model" sortable>
            <template #body="{ data }">
              <div class="u-col">
                <span>{{ data.model || 'no model' }}</span>
                <span class="u-muted conn-meta">ctx {{ data.context_size || 'unset' }}</span>
              </div>
            </template>
          </Column>
          <Column field="api_name" header="API" sortable>
            <template #body="{ data }">
              <div class="u-col">
                <span>{{ data.api_name }}</span>
                <span class="u-muted conn-meta">{{ data.api_endpoint || 'no endpoint' }}</span>
              </div>
            </template>
          </Column>
          <Column field="cache_order" header="Cache" sortable>
            <template #body="{ data }">
              <div v-if="data.cache_group" class="u-col u-gap-1">
                <Tag :value="data.cache_label" :severity="data.cache_severity" />
                <span class="u-muted conn-meta">{{ data.cache_group }}</span>
              </div>
              <span v-else-if="data.cache_identity" class="u-muted conn-meta">
                {{ data.cache_identity }}
              </span>
              <span v-else class="u-muted">-</span>
            </template>
          </Column>
          <Column header="Actions" style="width: 13rem">
            <template #body="{ data }">
              <div class="u-flex u-gap-1" style="flex-wrap: wrap" @click.stop>
                <Button
                  label="Edit"
                  size="small"
                  severity="secondary"
                  text
                  :aria-label="`Edit connection ${data.name}`"
                  @click.stop="openEdit(data.id)"
                />
                <Button
                  label="Test"
                  size="small"
                  severity="secondary"
                  text
                  :loading="rowTestingId === data.id"
                  :disabled="rowTestingId !== null && rowTestingId !== data.id"
                  :aria-label="`Test connection ${data.name}`"
                  @click.stop="testRow(data.id)"
                />
                <Button
                  label="Delete"
                  size="small"
                  severity="danger"
                  text
                  :loading="deleting"
                  :aria-label="`Delete connection ${data.name}`"
                  @click.stop="confirmDelete(data.connection as ConnectionDTO)"
                />
              </div>
            </template>
          </Column>
          <template #expansion="{ data }">
            <dl class="detail-dl">
              <dt>Id</dt>
              <dd>{{ data.id }}</dd>
              <dt>API</dt>
              <dd>{{ data.api_summary }}</dd>
              <dt>Base URL</dt>
              <dd>{{ data.api_endpoint || 'Not set' }}</dd>
              <dt>Context size</dt>
              <dd>{{ data.context_size || 'unset' }}</dd>
              <dt>Max concurrency</dt>
              <dd>{{ data.max_concurrency || 'unset' }} ({{ data.effective_label }})</dd>
              <dt>Tokenizer</dt>
              <dd>{{ data.tokenizer || 'Auto' }}</dd>
              <dt>Cache identity</dt>
              <dd>{{ data.cache_identity || 'Unavailable' }}</dd>
              <dt>Cache group</dt>
              <dd>
                <template v-if="data.cache_group">{{ data.cache_group }} - {{ data.cache_label }}</template>
                <template v-else>Ungrouped</template>
              </dd>
              <dt>Default roles</dt>
              <dd>{{ data.roles_text }}</dd>
              <dt>Options</dt>
              <dd><code class="detail-code">{{ data.options_summary }}</code></dd>
              <dt>Provider config</dt>
              <dd><code class="detail-code">{{ data.provider_config_summary }}</code></dd>
              <dt>Extra headers</dt>
              <dd><code class="detail-code">{{ data.headers_summary }}</code></dd>
              <dt>Scroll</dt>
              <dd><code class="detail-code">{{ data.scroll_summary }}</code></dd>
              <dt>Party</dt>
              <dd><code class="detail-code">{{ data.party_summary }}</code></dd>
              <dt>Updated</dt>
              <dd>{{ data.updated }} (rev {{ data.revision }})</dd>
            </dl>
          </template>
        </DataTable>
      </div>
    </template>
  </Card>

  <Dialog
    :visible="dialogOpen"
    modal
    :header="isCreate ? 'New connection' : `Edit connection: ${draft.name || 'Untitled'}`"
    :style="{ width: 'min(48rem, 94vw)' }"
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

      <Fieldset legend="Identity">
        <div class="u-col u-gap-3">
          <div class="u-col u-gap-1">
            <label for="conn-dialog-name">Name <span aria-hidden="true">*</span></label>
            <InputText
              id="conn-dialog-name"
              v-model="draft.name"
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
              <label for="conn-dialog-api">API endpoint <span aria-hidden="true">*</span></label>
              <Select
                input-id="conn-dialog-api"
                :model-value="draft.api_id"
                :options="apiOptions"
                option-label="label"
                option-value="value"
                placeholder="Choose an API endpoint"
                style="width: 100%"
                @update:model-value="(value: string | null | undefined) => { draft.api_id = value ?? ''; }"
              />
              <small v-if="apiOptions.length === 0" class="u-muted">
                No API endpoints yet; add one in the API endpoints tab.
              </small>
              <small v-if="attempted && issueMap.api_id" class="field-error" role="alert">
                {{ issueMap.api_id }}
              </small>
            </div>
            <div class="u-col u-gap-1">
              <label for="conn-dialog-type">Type</label>
              <Select
                input-id="conn-dialog-type"
                :model-value="draft.type"
                :options="CONNECTION_TYPE_OPTIONS"
                option-label="label"
                option-value="value"
                style="width: 100%"
                @update:model-value="(value: string | null | undefined) => { draft.type = value || 'chat'; }"
              />
            </div>
          </div>
        </div>
      </Fieldset>

      <Fieldset legend="Model and context">
        <div class="u-col u-gap-3">
          <div class="u-col u-gap-1">
            <label for="conn-dialog-model">Model <span aria-hidden="true">*</span></label>
            <div class="u-flex u-gap-1" style="flex-wrap: wrap">
              <AutoComplete
                input-id="conn-dialog-model"
                :model-value="draft.model"
                :suggestions="modelSuggestions"
                dropdown
                placeholder="Type a model name or fetch the API model catalog"
                style="flex: 1 1 14rem; min-width: 10rem"
                @update:model-value="(value: string | null | undefined) => { draft.model = value ?? ''; }"
              />
              <Button
                label="Fetch models"
                size="small"
                severity="secondary"
                outlined
                :loading="modelsLoading"
                :disabled="!draft.api_id || modelsLoading"
                @click="fetchModels"
              />
              <Button
                label="Look up"
                size="small"
                severity="secondary"
                outlined
                @click="lookupModel"
              />
            </div>
            <small v-if="attempted && issueMap.model" class="field-error" role="alert">
              {{ issueMap.model }}
            </small>
            <small class="u-muted">
              Free text is allowed. Catalog info is informational only; context size stays explicit.
            </small>
          </div>

          <ErrorAlert :error="modelsError" />
          <ErrorAlert :error="lookupError" retry-label="Retry lookup" @retry="lookupModel" />
          <div v-if="modelLookup" class="lookup-box u-col u-gap-1">
            <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <strong>{{ lookupEntry?.model || draft.model }}</strong>
              <Tag :value="lookupEntry?.provider || 'catalog'" severity="info" />
              <Tag
                v-for="cap in lookupEntry?.capabilities ?? []"
                :key="cap"
                :value="cap"
                severity="secondary"
              />
            </div>
            <span class="u-muted" style="font-size: 0.8rem">
              {{ modelLookup.found ? 'Model found' : 'Not found in catalog' }}
              <template v-if="lookupEntry?.context_window">
                - context window: {{ lookupEntry.context_window }}
              </template>
              <template v-if="lookupEntry?.max_output">
                - max output tokens: {{ lookupEntry.max_output }}
              </template>
            </span>
            <ul v-if="modelLookup.warnings.length > 0" class="lookup-warnings">
              <li v-for="warning in modelLookup.warnings" :key="warning">{{ warning }}</li>
            </ul>
            <div
              v-if="lookupWindow !== null"
              class="u-flex u-gap-2"
              style="align-items: center; flex-wrap: wrap"
            >
              <Button
                :label="`Use context size ${lookupWindow}`"
                size="small"
                @click="prefillContextSize"
              />
              <span class="u-muted" style="font-size: 0.78rem">
                Explicit action only: copies catalog context window into the context size field.
              </span>
            </div>
            <span v-else class="u-muted" style="font-size: 0.78rem">
              Catalog reports no context window; enter the connection context size manually.
            </span>
          </div>

          <div class="u-grid-fields">
            <div class="u-col u-gap-1">
              <label for="conn-dialog-context-size">
                Context size <span aria-hidden="true">*</span>
              </label>
              <InputNumber
                input-id="conn-dialog-context-size"
                :model-value="draftNumberValue(draft.context_size)"
                :max-fraction-digits="0"
                :use-grouping="false"
                :allow-empty="true"
                placeholder="Positive whole number"
                :invalid="attempted && Boolean(issueMap.context_size)"
                :aria-invalid="attempted && Boolean(issueMap.context_size)"
                style="width: 100%"
                @update:model-value="(value: number | string | null | undefined) => { draft.context_size = draftNumberText(value); }"
              />
              <small class="u-muted">Required; blank or 0 is rejected.</small>
              <small v-if="attempted && issueMap.context_size" class="field-error" role="alert">
                {{ issueMap.context_size }}
              </small>
            </div>
            <div class="u-col u-gap-1">
              <label for="conn-dialog-max-concurrency">
                Max concurrency <span aria-hidden="true">*</span>
              </label>
              <InputNumber
                input-id="conn-dialog-max-concurrency"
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
              <small class="u-muted">Effective: {{ effective.label }}</small>
              <small v-if="attempted && issueMap.max_concurrency" class="field-error" role="alert">
                {{ issueMap.max_concurrency }}
              </small>
            </div>
            <div class="u-col u-gap-1">
              <label for="conn-dialog-tokenizer">Tokenizer</label>
              <InputText
                id="conn-dialog-tokenizer"
                v-model="draft.tokenizer"
                placeholder="Auto"
                style="width: 100%"
              />
            </div>
          </div>
        </div>
      </Fieldset>

      <div class="u-col u-gap-2">
        <Panel
          v-for="editor in JSON_EDITORS"
          :key="editor.key"
          :header="editor.label"
          toggleable
          :collapsed="!advancedOpen[editor.key]"
          @update:collapsed="(collapsed: boolean) => { advancedOpen[editor.key] = !collapsed; }"
        >
          <template #toggleicon="{ collapsed }">
            <ChevronRightIcon v-if="collapsed" width="14" height="14" aria-hidden="true" />
            <ChevronDownIcon v-else width="14" height="14" aria-hidden="true" />
          </template>
          <div class="u-col u-gap-1">
            <small class="u-muted">{{ editor.hint }}</small>
            <Textarea
              :id="`conn-dialog-${editor.key}`"
              v-model="draft[editor.key]"
              :aria-label="editor.label"
              :rows="3"
              spellcheck="false"
              :invalid="attempted && Boolean(issueMap[editor.key])"
              style="width: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
            />
            <small v-if="attempted && issueMap[editor.key]" class="field-error" role="alert">
              {{ issueMap[editor.key] }}
            </small>
          </div>
        </Panel>
      </div>

      <Fieldset legend="Default roles">
        <div class="u-col u-gap-2">
          <template v-if="!isCreate && editingId">
            <div class="u-flex u-gap-1" style="align-items: center; flex-wrap: wrap">
              <Tag
                v-for="label in dialogRoleLabels"
                :key="label"
                :value="label"
                severity="warn"
              />
              <span v-if="dialogRoleLabels.length === 0" class="u-muted" style="font-size: 0.8rem">
                No default roles assigned
              </span>
            </div>
            <RoleStars :connection-id="editingId" :connection-name="draft.name" />
            <span class="u-muted" style="font-size: 0.78rem">
              Stars assign profile default roles directly (independent of the connection draft).
            </span>
          </template>
          <span v-else class="u-muted" style="font-size: 0.8rem">
            Save this connection first, then assign default roles from the Default roles tab or the
            Connection roles settings page.
          </span>
        </div>
      </Fieldset>

      <Message
        v-if="attempted && issues.length > 0"
        severity="error"
        :closable="false"
        role="alert"
      >
        <div class="u-col u-gap-1">
          <strong>Fix {{ issues.length }} issue{{ issues.length === 1 ? '' : 's' }} before saving</strong>
          <ul style="margin: 0; padding-left: 1.1rem">
            <li v-for="issue in issues" :key="issue.path">{{ issue.message }}</li>
          </ul>
        </div>
      </Message>

      <ErrorAlert :error="testError" />
      <Message
        v-if="testResult"
        :severity="testResult.ok ? 'success' : 'error'"
        :closable="false"
        role="status"
      >
        {{ describeConnectionTest(testResult) }}
      </Message>
      <small v-if="connectionTestHint" class="u-muted">{{ connectionTestHint }}</small>
    </div>
    <template #footer>
      <div class="dialog-footer u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
        <Button
          v-if="!isCreate && currentConnection"
          label="Delete"
          size="small"
          severity="danger"
          outlined
          :loading="deleting"
          :disabled="deleting || saving || testing"
          @click="confirmDelete(currentConnection as ConnectionDTO)"
        />
        <span class="u-grow"></span>
        <Button
          label="Test connection"
          size="small"
          severity="secondary"
          outlined
          :loading="testing"
          :disabled="!canTestConnection"
          :title="
            isCreate || dirty ? 'Save first to test this connection' : 'Test stored connection'
          "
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
          :label="isCreate ? 'Create connection' : 'Save connection'"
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
.conn-meta {
  font-size: 0.76rem;
  overflow-wrap: anywhere;
}
.u-grid-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
  gap: 0.75rem;
}
.lookup-box {
  padding: 0.45rem 0.55rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  border-radius: 7px;
}
.lookup-warnings {
  margin: 0;
  padding-left: 1.1rem;
  font-size: 0.78rem;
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
.detail-code {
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
