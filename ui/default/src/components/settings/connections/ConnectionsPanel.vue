<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  AutoComplete,
  Button,
  Checkbox,
  Fieldset,
  InlineMessage,
  InputText,
  Message,
  Select,
  Skeleton,
  Tag,
  Textarea,
} from 'openvue';
import { useSettingsStore } from '@/stores';
import type { ConnectionDTO } from '@/contracts/wire.generated';
import type { UiError } from '@/stores';
import { useConfirmAction } from '@/composables/useConfirmAction';
import { useViewState } from '@/composables/useViewState';
import { persistedSelection } from '@/composables/view-state';
import ConflictBanner from '@/components/settings/ConflictBanner.vue';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import RoleStars from '@/components/settings/RoleStars.vue';
import {
  CONNECTION_ROLE_DEFS,
  CONNECTION_TYPE_OPTIONS,
  buildConnectionCreate,
  buildConnectionPatch,
  connectionIdFromQuery,
  createConnectionDraft,
  describeConnectionTest,
  effectiveConcurrency,
  groupConnectionsByCache,
  modelContextWindow,
  validateConnectionDraft,
} from '@/components/settings/connection-helpers';
import type { ConnectionDraft } from '@/components/settings/connection-helpers';
import {
  deepEqual,
  isConflictUiError,
  parseOptionalNumber,
} from '@/components/settings/settings-helpers';

// Connections section of the Connections navigator: list + editor for
// connection profiles (API reference, model auto-complete with informational
// catalog lookup, explicit context size, effective concurrency, advanced JSON
// blocks, test/delete, default-role stars).

type JsonEditorKey =
  | 'options_json'
  | 'provider_config_json'
  | 'extra_headers_json'
  | 'scroll_json'
  | 'party_json';

const JSON_EDITORS: ReadonlyArray<{ key: JsonEditorKey; label: string; hint?: string }> = [
  { key: 'options_json', label: 'Options (JSON)' },
  { key: 'provider_config_json', label: 'Provider config (JSON)' },
  { key: 'extra_headers_json', label: 'Extra headers (JSON object of strings)' },
  { key: 'scroll_json', label: 'Scroll overrides (JSON)' },
  { key: 'party_json', label: 'Party overrides (JSON)' },
];

const props = withDefaults(defineProps<{ compact?: boolean }>(), { compact: false });

const settings = useSettingsStore();
const route = useRoute();
const router = useRouter();
const confirmAction = useConfirmAction();

const selectedId = ref<string | null>(null);
const creating = ref(false);
// Selected connection persists in ui.surfaces (per-surface view state); the
// route query remains the deep-link owner and wins when present.
const selectionView = useViewState<{ selectedId: string | null }>({
  kind: 'surface',
  surfaceId: 'connections',
  defaults: { selectedId: null },
});
const draft = reactive<ConnectionDraft>(createConnectionDraft());
const baseline = ref<ConnectionDTO | null>(null);
const attempted = ref(false);
const saving = ref(false);
const deleting = ref(false);
const testing = ref(false);
const conflict = ref(false);
const localError = ref<UiError | null>(null);
const advancedOpen = ref(false);
const apiModels = ref<string[]>([]);
const modelsLoading = ref(false);
// Cache grouping is session-only (never persisted): group by server-exposed
// cache identity; stale/failed identity data keeps the flat list + inline error.
const cacheMode = ref(false);

const cacheGrouping = computed(() =>
  groupConnectionsByCache(settings.connections, settings.apis, settings.secrets, {
    error: settings.errorFor('connections')?.message ?? null,
  }),
);
const displayGroups = computed(() =>
  cacheMode.value && cacheGrouping.value.grouped
    ? cacheGrouping.value.groups
    : [
        {
          identity: 'all',
          connections: settings.connections,
          baseLabel: '',
          label: '',
          sameCache: false,
          separateCache: false,
        },
      ],
);
const showCacheGroupHeaders = computed(
  () => cacheMode.value && cacheGrouping.value.grouped && cacheGrouping.value.groups.length > 0,
);

const isCreate = computed(() => creating.value || selectedId.value === null);
const issues = computed(() => validateConnectionDraft(draft as ConnectionDraft));
const issueMap = computed(() => {
  const map: Record<string, string> = {};
  for (const issue of issues.value) map[issue.path] = issue.message;
  return map;
});
const dirty = computed(() => {
  const base = baseline.value;
  if (isCreate.value) return !deepEqual(draft, createConnectionDraft());
  if (!base) return false;
  return !deepEqual(draft, createConnectionDraft(base));
});

const apiOptions = computed(() =>
  settings.apis.map((api) => ({
    label: `${api.protocol} - ${api.base_url || api.fixed_host || 'api'} (${api.id})`,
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

const loadError = computed(() => settings.errorFor('connections'));
const actionError = computed<UiError | null>(() => {
  if (localError.value) return localError.value;
  if (selectedId.value && settings.errorFor(`connection:${selectedId.value}`)) {
    return settings.errorFor(`connection:${selectedId.value}`);
  }
  return settings.errorFor('connections');
});
const testError = computed<UiError | null>(() =>
  selectedId.value ? settings.errorFor(`connectionTest:${selectedId.value}`) : null,
);
const testResult = computed(() => (selectedId.value ? settings.connectionTests[selectedId.value] : null));
const lookupError = computed(() => settings.errorFor('modelLookup'));
const modelsError = computed(() => settings.errorFor(`apiModels:${draft.api_id}`));
const loading = computed(() => !settings.loaded && settings.loading);

function syncRouteSelection(id: string | null): void {
  if (connectionIdFromQuery(route.query) === id) return;
  const query = { ...route.query };
  if (id) query.connection = id;
  else delete query.connection;
  void router.replace({ query });
}

function show(connection: ConnectionDTO, updateRoute = true): void {
  selectedId.value = connection.id;
  selectionView.state.value.selectedId = connection.id;
  creating.value = false;
  attempted.value = false;
  conflict.value = false;
  localError.value = null;
  baseline.value = { ...connection };
  apiModels.value = [];
  Object.assign(draft, createConnectionDraft(connection));
  if (updateRoute) syncRouteSelection(connection.id);
}

function startCreate(): void {
  selectedId.value = null;
  creating.value = true;
  selectionView.state.value.selectedId = null;
  attempted.value = false;
  conflict.value = false;
  localError.value = null;
  baseline.value = null;
  apiModels.value = [];
  Object.assign(draft, createConnectionDraft());
  syncRouteSelection(null);
}

function discardDraft(): void {
  if (saving.value) return;
  attempted.value = false;
  conflict.value = false;
  localError.value = null;
  if (isCreate.value) Object.assign(draft, createConnectionDraft());
  else if (baseline.value) Object.assign(draft, createConnectionDraft(baseline.value));
}

async function save(): Promise<void> {
  attempted.value = true;
  if (issues.value.length > 0 || saving.value) return;
  saving.value = true;
  conflict.value = false;
  localError.value = null;
  try {
    if (isCreate.value) {
      const created = await settings.createConnection(buildConnectionCreate(draft as ConnectionDraft));
      if (created) show(created);
      else localError.value = settings.errorFor('connections');
      return;
    }
    const id = selectedId.value as string;
    const base = baseline.value ?? settings.connectionById(id);
    if (!base) {
      localError.value = { message: 'This connection is no longer available', code: 'not_found' };
      return;
    }
    const patch = buildConnectionPatch(draft as ConnectionDraft, base);
    if (Object.keys(patch).length === 0) return;
    const updated = await settings.updateConnection(id, patch);
    if (updated) show(updated);
    else {
      const err = settings.errorFor(`connection:${id}`);
      if (isConflictUiError(err)) conflict.value = true;
      else localError.value = err;
    }
  } finally {
    saving.value = false;
  }
}

async function reload(): Promise<void> {
  conflict.value = false;
  await settings.refreshConnections();
  await nextTick();
  if (selectedId.value) {
    const fresh = settings.connectionById(selectedId.value);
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
    await settings.refreshConnections();
    await nextTick();
    const fresh = settings.connectionById(id);
    if (!fresh) {
      localError.value = { message: 'This connection is no longer available', code: 'not_found' };
      return;
    }
    const patch = buildConnectionPatch(draft as ConnectionDraft, fresh);
    if (Object.keys(patch).length === 0) {
      show(fresh);
      return;
    }
    const updated = await settings.updateConnection(id, patch);
    if (updated) show(updated);
    else {
      const err = settings.errorFor(`connection:${id}`);
      if (isConflictUiError(err)) conflict.value = true;
      else localError.value = err;
    }
  } finally {
    saving.value = false;
  }
}

async function testCurrent(): Promise<void> {
  const id = selectedId.value;
  if (!id || creating.value || dirty.value || testing.value) return;
  testing.value = true;
  localError.value = null;
  try {
    await settings.testConnection(id);
  } finally {
    testing.value = false;
  }
}

function confirmDelete(connection: ConnectionDTO): void {
  const roles = roleLabels(connection.id);
  const roleNote =
    roles.length > 0 ? ` It is assigned as the default for: ${roles.join(', ')}.` : '';
  confirmAction({
    header: 'Delete connection',
    message: `Delete connection "${connection.name}"? Chats using it lose their connection until another is chosen.${roleNote} This cannot be undone.`,
    acceptLabel: 'Delete connection',
    destructive: true,
    accept: async () => {
      if (deleting.value) return;
      deleting.value = true;
      localError.value = null;
      try {
        const ok = await settings.deleteConnection(connection.id);
        if (ok) {
          if (selectedId.value === connection.id) {
            selectedId.value = null;
            creating.value = false;
            baseline.value = null;
            Object.assign(draft, createConnectionDraft());
            syncRouteSelection(null);
          }
        } else {
          localError.value = settings.errorFor(`connection:${connection.id}`) ?? {
            message: 'Could not delete this connection',
            code: 'error',
          };
        }
      } finally {
        deleting.value = false;
      }
    },
  });
}

function roleLabels(connectionId: string): string[] {
  const labels: string[] = [];
  for (const role of CONNECTION_ROLE_DEFS) {
    if (settings.connectionRoles?.[role.value] === connectionId) labels.push(role.label);
  }
  return labels;
}

function connectionSummary(connection: ConnectionDTO): string {
  const api = settings.apiById(connection.api_id);
  const apiLabel = api ? `${api.protocol} - ${api.base_url || api.fixed_host || 'api'}` : 'no API';
  return `${apiLabel} - ${connection.model || 'no model'} - ctx ${connection.context_size || 'unset'}`;
}

async function fetchModels(): Promise<void> {
  const apiId = draft.api_id;
  if (!apiId || modelsLoading.value) {
    if (!apiId) localError.value = { message: 'Choose an API endpoint first', code: 'validation' };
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

function currentConnection(): ConnectionDTO | undefined {
  return selectedId.value ? settings.connectionById(selectedId.value) : undefined;
}

watch(
  () => settings.connections,
  (list) => {
    if (list.length === 0) {
      if (!creating.value) {
        selectedId.value = null;
        baseline.value = null;
        Object.assign(draft, createConnectionDraft());
      }
      return;
    }
    const queryId = connectionIdFromQuery(route.query);
    if (queryId && queryId !== selectedId.value && !creating.value) {
      const target = list.find((item) => item.id === queryId);
      if (target) {
        show(target, false);
        return;
      }
    }
    if (selectedId.value === null && !creating.value) {
      const stored = persistedSelection(
        selectionView.state.value.selectedId,
        list.map((item) => item.id),
      );
      const target = stored ? list.find((item) => item.id === stored) : undefined;
      show((target ?? list[0]) as ConnectionDTO, false);
      return;
    }
    if (selectedId.value && !list.some((item) => item.id === selectedId.value) && !dirty.value) {
      show(list[0] as ConnectionDTO, false);
    }
  },
  { immediate: true },
);

// Deep-link query changes (route/query selection) select the matching
// connection; refresh preserves selection because the query stays stored.
watch(
  () => route.query.connection,
  () => {
    if (creating.value) return;
    const id = connectionIdFromQuery(route.query);
    if (!id || id === selectedId.value) return;
    const target = settings.connectionById(id);
    if (target) show(target, false);
  },
);

onMounted(() => {
  void settings.ensureLoaded();
});
</script>

<template>
  <div class="conn-panel" :class="{ 'conn-panel--compact': props.compact }">
    <section class="conn-list u-col u-gap-2" aria-label="Connections list">
      <div class="u-flex u-gap-2" style="align-items: center; justify-content: space-between; flex-wrap: wrap">
        <h2 style="margin: 0; font-size: 1rem">Connections</h2>
        <div class="u-flex u-gap-1" style="flex-wrap: wrap">
          <Button label="New connection" size="small" @click="startCreate" />
          <Button
            :label="cacheMode ? `List (${settings.connections.length})` : `Cache (${cacheGrouping.count})`"
            size="small"
            :outlined="cacheMode"
            :aria-pressed="cacheMode"
            severity="secondary"
            :title="cacheMode ? 'Show flat list' : 'Group connections by cache identity (session-only)'"
            @click="cacheMode = !cacheMode"
          />
          <Button
            label="Refresh"
            size="small"
            severity="secondary"
            text
            :loading="settings.loading"
            @click="settings.refreshConnections()"
          />
        </div>
      </div>
      <div v-if="loading" class="u-col u-gap-2" aria-busy="true" aria-label="Loading connections">
        <Skeleton width="100%" height="3.5rem" border-radius="6px" />
        <Skeleton width="100%" height="3.5rem" border-radius="6px" />
      </div>
      <ErrorAlert :error="loadError" retry-label="Retry" @retry="settings.refreshConnections()" />
      <InlineMessage
        v-if="cacheMode && cacheGrouping.error"
        severity="warn"
        role="alert"
      >
        {{ cacheGrouping.error }}
      </InlineMessage>
      <div v-if="!loading && settings.connections.length === 0" class="u-muted">
        No connections yet. Add an API endpoint, then create a connection profile.
      </div>
      <div v-if="settings.connections.length > 0" class="u-col u-gap-2" role="listbox" aria-label="Connections">
        <div v-for="group in displayGroups" :key="group.identity" class="cache-group u-col u-gap-1">
          <div
            v-if="showCacheGroupHeaders"
            class="u-flex u-gap-1"
            style="align-items: center; flex-wrap: wrap"
          >
            <strong class="conn-meta">{{ group.baseLabel }}</strong>
            <Tag
              :value="group.label"
              :severity="group.separateCache ? 'warn' : group.sameCache ? 'success' : 'secondary'"
            />
          </div>
          <ul class="conn-items u-col u-gap-1" style="list-style: none; margin: 0; padding: 0">
            <li
              v-for="connection in group.connections"
              :key="connection.id"
              class="conn-item u-flex u-gap-2"
              :class="{ 'conn-item--active': selectedId === connection.id }"
            >
              <button
                type="button"
                class="conn-item-main u-col u-gap-1 u-grow"
                :aria-current="selectedId === connection.id ? 'true' : undefined"
                @click="show(connection)"
              >
                <span class="u-flex u-gap-1" style="align-items: center; flex-wrap: wrap">
                  <span style="font-weight: 600">{{ connection.name }}</span>
                  <Tag
                    v-for="label in roleLabels(connection.id)"
                    :key="label"
                    :value="label"
                    severity="warn"
                  />
                </span>
                <span class="u-muted conn-meta">{{ connectionSummary(connection) }}</span>
              </button>
              <Button
                label="Delete"
                size="small"
                severity="danger"
                text
                :aria-label="`Delete connection ${connection.name}`"
                :disabled="deleting"
                @click="confirmDelete(connection)"
              />
            </li>
          </ul>
        </div>
      </div>
      <InlineMessage severity="info">
        Effective concurrency = min(API max concurrency, connection max concurrency).
      </InlineMessage>
    </section>

    <section class="conn-editor u-col u-gap-3" aria-label="Connection editor">
      <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap; justify-content: space-between">
        <h3 style="margin: 0; font-size: 0.95rem">
          {{ isCreate ? 'New connection' : `Edit connection: ${draft.name || 'Untitled'}` }}
        </h3>
        <span v-if="dirty" class="u-muted" style="font-size: 0.8rem">Unsaved changes</span>
      </div>

      <ConflictBanner :visible="conflict" :busy="saving" @reload="reload" @overwrite="overwrite" />
      <ErrorAlert :error="actionError" />

      <Fieldset legend="Identity">
        <div class="u-col u-gap-3">
          <div class="u-col u-gap-1">
            <label for="conn-name">Name <span aria-hidden="true">*</span></label>
            <InputText
              id="conn-name"
              v-model="draft.name"
              :invalid="attempted && Boolean(issueMap.name)"
              style="width: 100%"
            />
            <small v-if="attempted && issueMap.name" class="field-error" role="alert">{{ issueMap.name }}</small>
          </div>
          <div class="u-grid-fields">
            <div class="u-col u-gap-1">
              <label for="conn-api">API endpoint <span aria-hidden="true">*</span></label>
              <Select
                input-id="conn-api"
                :model-value="draft.api_id"
                :options="apiOptions"
                option-label="label"
                option-value="value"
                placeholder="Choose an API"
                style="width: 100%"
                @update:model-value="(value: string | null | undefined) => { draft.api_id = value ?? ''; }"
              />
              <small v-if="apiOptions.length === 0" class="u-muted">No APIs yet; add one in the APIs tab.</small>
              <small v-if="attempted && issueMap.api_id" class="field-error" role="alert">{{ issueMap.api_id }}</small>
            </div>
            <div class="u-col u-gap-1">
              <label for="conn-type">Type</label>
              <Select
                input-id="conn-type"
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
            <label for="conn-model">Model <span aria-hidden="true">*</span></label>
            <div class="u-flex u-gap-1" style="flex-wrap: wrap">
              <AutoComplete
                input-id="conn-model"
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
              <Button label="Look up" size="small" severity="secondary" outlined @click="lookupModel" />
            </div>
            <small v-if="attempted && issueMap.model" class="field-error" role="alert">{{ issueMap.model }}</small>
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
              <template v-if="lookupEntry?.context_window"> - context window: {{ lookupEntry.context_window }}</template>
              <template v-if="lookupEntry?.max_output"> - max output tokens: {{ lookupEntry.max_output }}</template>
            </span>
            <ul v-if="modelLookup.warnings.length > 0" class="lookup-warnings">
              <li v-for="warning in modelLookup.warnings" :key="warning">{{ warning }}</li>
            </ul>
            <div v-if="lookupWindow !== null" class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <Button
                :label="`Use context size ${lookupWindow}`"
                size="small"
                @click="prefillContextSize"
              />
              <span class="u-muted" style="font-size: 0.78rem">
                Explicit action only: copies catalog context_window into the context size field.
              </span>
            </div>
            <span v-else class="u-muted" style="font-size: 0.78rem">
              Catalog reports no context window; enter the connection context size manually.
            </span>
          </div>

          <div class="u-grid-fields">
            <div class="u-col u-gap-1">
              <label for="conn-context-size">Context size <span aria-hidden="true">*</span></label>
              <InputText
                id="conn-context-size"
                v-model="draft.context_size"
                type="number"
                min="1"
                step="1"
                placeholder="Explicit positive integer"
                :invalid="attempted && Boolean(issueMap.context_size)"
                :aria-invalid="attempted && Boolean(issueMap.context_size)"
                style="width: 100%"
              />
              <small class="u-muted">Required; blank or 0 is rejected. No implicit numeric fallback.</small>
              <small v-if="attempted && issueMap.context_size" class="field-error" role="alert">
                {{ issueMap.context_size }}
              </small>
            </div>
            <div class="u-col u-gap-1">
              <label for="conn-max-concurrency">Max concurrency <span aria-hidden="true">*</span></label>
              <InputText
                id="conn-max-concurrency"
                v-model="draft.max_concurrency"
                type="number"
                min="1"
                step="1"
                :invalid="attempted && Boolean(issueMap.max_concurrency)"
                style="width: 100%"
              />
              <small class="u-muted">Effective: {{ effective.label }}</small>
              <small v-if="attempted && issueMap.max_concurrency" class="field-error" role="alert">
                {{ issueMap.max_concurrency }}
              </small>
            </div>
            <div class="u-col u-gap-1">
              <label for="conn-tokenizer">Tokenizer</label>
              <InputText id="conn-tokenizer" v-model="draft.tokenizer" placeholder="Auto" style="width: 100%" />
            </div>
          </div>
          <Message severity="info" :closable="false">
            Effective concurrency: {{ effective.label }}.
            <template v-if="chosenApi && typeof chosenApi.max_concurrency === 'number'">
              API cap: {{ chosenApi.max_concurrency }}.
            </template>
          </Message>
        </div>
      </Fieldset>

      <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
        <label for="conn-advanced" class="u-flex u-gap-2" style="align-items: center">
          <Checkbox
            input-id="conn-advanced"
            :model-value="advancedOpen"
            binary
            @update:model-value="(value: unknown) => { advancedOpen = Boolean(value); }"
          />
          Advanced: options, provider config, headers, scroll, party, and cache hints JSON
        </label>
      </div>

      <Fieldset v-if="advancedOpen" legend="Advanced JSON options">
        <div class="u-col u-gap-3">
          <div v-for="editor in JSON_EDITORS" :key="editor.key" class="u-col u-gap-1">
            <label :for="`conn-${editor.key}`">{{ editor.label }}</label>
            <Textarea
              :id="`conn-${editor.key}`"
              v-model="draft[editor.key]"
              :rows="3"
              spellcheck="false"
              :invalid="attempted && Boolean(issueMap[editor.key])"
              style="width: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
            />
            <small v-if="editor.hint" class="u-muted">{{ editor.hint }}</small>
            <small v-if="attempted && issueMap[editor.key]" class="field-error" role="alert">
              {{ issueMap[editor.key] }}
            </small>
          </div>
        </div>
      </Fieldset>

      <Fieldset v-if="selectedId && !isCreate" legend="Default roles">
        <div class="u-col u-gap-2">
          <RoleStars
            :connection-id="selectedId"
            :connection-name="draft.name"
          />
          <span class="u-muted" style="font-size: 0.78rem">
            Stars assign default connection roles directly (independent of the connection draft).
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

      <div class="conn-actions u-col u-gap-1">
        <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
          <Button
            :label="isCreate ? 'Create connection' : 'Save connection'"
            size="small"
            :loading="saving"
            :disabled="saving || (attempted && issues.length > 0)"
            @click="save"
          />
          <Button
            v-if="dirty"
            label="Cancel"
            size="small"
            severity="secondary"
            text
            :disabled="saving"
            @click="discardDraft"
          />
          <Button
            v-if="!isCreate"
            label="Test connection"
            size="small"
            severity="secondary"
            outlined
            :loading="testing"
            :disabled="testing || saving || creating || dirty"
            :title="dirty ? 'Save first to test this connection' : 'Test connection'"
            @click="testCurrent"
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
          <span class="u-grow"></span>
          <Button
            v-if="!isCreate && currentConnection()"
            label="Delete"
            size="small"
            severity="danger"
            outlined
            :disabled="deleting || saving"
            @click="confirmDelete(currentConnection() as ConnectionDTO)"
          />
        </div>
        <small v-if="dirty && !isCreate" class="u-muted">
          Save first to test this connection; test runs the stored connection.
        </small>
      </div>

      <div v-if="!isCreate" class="u-col u-gap-2">
        <ErrorAlert :error="testError" />
        <InlineMessage
          v-if="testResult"
          :severity="testResult.ok ? 'success' : 'error'"
          role="status"
        >
          {{ describeConnectionTest(testResult) }}
        </InlineMessage>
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
.conn-actions {
  position: sticky;
  bottom: 0;
  padding: 0.45rem 0;
  background: var(--p-content-background, transparent);
}
.cache-group {
  min-width: 0;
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
.field-error {
  color: var(--p-message-error-color, #dc2626);
  font-size: 0.8rem;
}
</style>
