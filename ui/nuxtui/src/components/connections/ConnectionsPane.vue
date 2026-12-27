<script setup lang="ts">
// Connections list pane: name/model/type/API/cache metadata, own search +
// type filter, create action, and the view-only `Cache (X)` grouping toggle.
// Enabled grouping renders flattened group header rows followed by connection
// rows from `groupConnectionsByCache(filtered)`; missing identities or grouping
// errors show an inline alert and ungrouped fallback. Toggling only updates the
// connections view-state store and never calls a settings/sync mutation.
import { computed, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import ListPane from '@/components/container/ListPane.vue';
import { useListLoadState } from '@/composables/list-load-state';
import { icons } from '@/design/icons';
import { downloadJson, safeExportSlug } from '@/components/library/editors/download';
import {
  apiDisplayName,
  effectiveConcurrency,
  filterConnections,
  groupConnectionsByCache,
  useConnectionsStore,
  useLibraryStore,
  useSettingsStore,
  connectionTypeWord,
} from '@/stores';
import type { ConnectionDTO } from '@/contracts/wire.generated';

const props = withDefaults(defineProps<{ fullWidth?: boolean }>(), { fullWidth: false });
const emit = defineEmits<{ select: [id: string]; create: [] }>();

const settings = useSettingsStore();
const connections = useConnectionsStore();

const FILTER_ALL = '__all__';

const search = computed(() => connections.filters.connection.search);
const filter = computed(() => connections.filters.connection.filter);
const cacheGrouping = computed(() => connections.cacheGrouping);

const allConnections = computed(() => settings.connections);
const selected = computed(
  () =>
    allConnections.value.find((connection) =>
      connections.isSelected('connection', connection.id, false),
    ) ?? null,
);
const duplicating = ref(false);
const duplicateError = ref('');
useOutcomeToasts({ failed: () => duplicateError.value });

async function duplicateSelected(): Promise<void> {
  const source = selected.value;
  if (!source || duplicating.value) return;
  duplicating.value = true;
  duplicateError.value = '';
  try {
    const result = await settings.duplicateConnection(source.id);
    if (result.ok) emit('select', result.value.id);
    else duplicateError.value = result.error.message;
  } finally {
    duplicating.value = false;
  }
}

/** Download the selected connection as a bundle; it carries no secrets. */
async function exportSelected(): Promise<void> {
  const source = selected.value;
  if (!source) return;
  duplicateError.value = '';
  const library = useLibraryStore(); // created on demand: it observes jobs
  const bundle = await library.exportBundle('connection', source.id);
  if (!bundle) duplicateError.value = library.error?.message ?? 'Failed to export the connection.';
  else downloadJson(bundle, `${safeExportSlug(source.name || source.id, 'connection')}.json`);
}
const total = computed(() => allConnections.value.length);
const loadError = computed(() => settings.error?.message ?? null);
const loading = computed(() => settings.loading);
const { initialLoading: loadingFirst } = useListLoadState({
  loaded: () => settings.loaded,
  loading: () => settings.loading,
  error: () => loadError.value,
  count: () => total.value,
});

const filtered = computed<ConnectionDTO[]>(() =>
  filterConnections(allConnections.value, { search: search.value, type: filter.value }),
);
const shown = computed(() => filtered.value.length);

const grouping = computed(() => groupConnectionsByCache(filtered.value));
const cacheCount = computed(() => grouping.value.count);

interface ConnectionGroupRow {
  type: 'group';
  key: string;
  identity: string;
  label: string;
}

interface ConnectionRecordRow {
  type: 'row';
  key: string;
  connection: ConnectionDTO;
}

type ConnectionPaneRow = ConnectionGroupRow | ConnectionRecordRow;

function recordRow(connection: ConnectionDTO): ConnectionRecordRow {
  return { type: 'row', key: `connection:${connection.id}`, connection };
}

const displayRows = computed<ConnectionPaneRow[]>(() => {
  if (!cacheGrouping.value) return filtered.value.map(recordRow);
  const result = grouping.value;
  if (!result.grouped) {
    const fallback = result.groups[0]?.connections ?? [];
    return fallback.map(recordRow);
  }
  const rows: ConnectionPaneRow[] = [];
  for (const group of result.groups) {
    rows.push({
      type: 'group',
      key: `group:${group.identity}`,
      identity: group.identity,
      label: group.label,
    });
    for (const connection of group.connections) rows.push(recordRow(connection));
  }
  return rows;
});
const rowsForPane = computed<readonly ConnectionPaneRow[] | undefined>(() =>
  displayRows.value.length > 0 ? displayRows.value : undefined,
);

const filterItems = computed(() => {
  const items: Array<{ label: string; value: string }> = [
    { label: 'All types', value: FILTER_ALL },
    { label: 'Chat', value: 'chat' },
    { label: 'Image', value: 'image' },
    { label: 'Speech', value: 'tts' },
    { label: 'Embedding', value: 'embedding' },
  ];
  const current = filter.value;
  if (current && !items.some((item) => item.value === current)) {
    items.push({ label: current, value: current });
  }
  return items;
});
const filterModel = computed(() => filter.value || FILTER_ALL);

const scrollResetKey = computed(
  () => `${search.value}:${filter.value}:${cacheGrouping.value ? 'grouped' : 'flat'}`,
);

const cacheError = computed(() => (cacheGrouping.value ? grouping.value.error : null));

function asRow(item: unknown): ConnectionPaneRow {
  return item as ConnectionPaneRow;
}

function rowKey(item: unknown): string {
  return asRow(item).key;
}

function rowType(item: unknown): 'group' | 'row' {
  return asRow(item).type;
}

function rowIdentity(item: unknown): string {
  const row = asRow(item);
  return row.type === 'group' ? row.identity : '';
}

function groupLabel(item: unknown): string {
  const row = asRow(item);
  return row.type === 'group' ? row.label : '';
}

function connectionOf(item: unknown): ConnectionDTO {
  const row = asRow(item);
  return row.type === 'row' ? row.connection : (null as unknown as ConnectionDTO);
}

function rowId(item: unknown): string {
  return connectionOf(item)?.id ?? '';
}

function rowLabel(item: unknown): string {
  const connection = connectionOf(item);
  if (!connection) return '';
  const name = connection.name.trim();
  if (name.length > 0) return name;
  const model = connection.model.trim();
  return model.length > 0 ? model : connection.id;
}

function rowMeta(item: unknown): string {
  const connection = connectionOf(item);
  if (!connection) return '';
  const api = settings.apis.find((entry) => entry.id === connection.api_id);
  const apiLabel = api ? apiDisplayName(api) : connection.api_id.trim() || 'No API';
  const model = connection.model.trim() || 'No model';
  const type = connection.type.trim();
  const parts = [model, apiLabel];
  if (type && type !== 'chat') parts.push(connectionTypeWord(type));
  const effective = effectiveConcurrency(
    api?.max_concurrency ?? null,
    connection.max_concurrency ?? null,
  );
  if (effective.value !== null) parts.push(`effective concurrency ${effective.value}`);
  return parts.join(' - ');
}

function rowAccessible(item: unknown): string {
  const meta = rowMeta(item);
  return `Connection: ${rowLabel(item)}${meta.length > 0 ? `, ${meta}` : ''}`;
}

function rowSelected(item: unknown): boolean {
  const row = asRow(item);
  if (row.type !== 'row') return false;
  return connections.isSelected('connection', row.connection.id, false);
}

function onSearch(value: unknown): void {
  connections.setSearch(
    'connection',
    value === null || value === undefined ? '' : String(value),
  );
}

function onFilter(value: unknown): void {
  if (value === null || value === undefined || value === FILTER_ALL) {
    connections.setFilter('connection', '');
    return;
  }
  connections.setFilter('connection', String(value));
}

function onCacheToggle(value: unknown): void {
  connections.setCacheGrouping(value === true);
}

function retry(): void {
  void settings.refresh();
}
</script>

<template>
  <ListPane
    data-connections-pane="connections"
    title="Connections"
    :rows="rowsForPane"
    :row-height="64"
    :row-key="rowKey"
    :scroll-reset-key="scrollResetKey"
    :column-width="320"
    :spans-all="(item) => rowType(item) === 'group'"
    :full-width="props.fullWidth"
  >
    <template #actions>
      <UButton
        v-if="selected"
        data-connections-duplicate="connection"
        :icon="icons.copy"
        square
        title="Duplicate"
        size="sm"
        color="neutral"
        variant="outline"
        aria-label="Duplicate selected connection"
        class="touch-target touch-square"
        :loading="duplicating"
        @click="duplicateSelected"
      />
      <UButton
        v-if="selected"
        data-connections-export="connection"
        :icon="icons.download"
        square
        title="Export"
        size="sm"
        color="neutral"
        variant="outline"
        aria-label="Export selected connection"
        class="touch-target touch-square"
        @click="exportSelected"
      />
      <UButton
        data-connections-create="connection"
        :icon="icons.plus"
        label="Create"
        size="sm"
        aria-label="Create connection"
        @click="emit('create')"
       class="touch-target touch-square"/>
    </template>

    <template #search>
      <div class="flex min-w-0 flex-col gap-2">
        <UAlert
          v-if="loadError"
          data-connections-error="connection"
          color="error"
          variant="subtle"
          :title="loadError"
          role="alert"
        >
          <template #actions>
            <UButton
              data-connections-error-retry="connection"
              label="Retry"
              size="xs"
              color="error"
              variant="outline"
              :loading="loading"
              @click="retry"
             class="touch-target touch-square"/>
          </template>
        </UAlert>
        <UAlert
          v-if="duplicateError"
          data-connections-duplicate-error
          color="error"
          variant="subtle"
          :title="duplicateError"
          role="alert"
        />
        <UAlert
          v-if="cacheError"
          data-connections-cache-error
          color="warning"
          variant="subtle"
          :title="cacheError"
          role="alert"
        />
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <UInput
            data-connections-search="connection"
            :model-value="search"
            type="search"
            placeholder="Search"
            aria-label="Search connections"
            class="min-w-0 flex-1 basis-32"
            :ui="{ base: 'touch-target' }"
            @update:model-value="onSearch"
          />
          <USelect
            data-connections-filter="connection"
            :items="filterItems"
            :model-value="filterModel"
            aria-label="Filter connections by type"
            title="Show one type of connection"
            class="touch-target min-w-0 flex-1 basis-24"
            @update:model-value="onFilter"
          />
          <div
            data-connections-cache-toggle
            class="flex shrink-0 items-center gap-1.5"
            title="Lists connections that share one prompt cache together"
          >
            <USwitch
              :model-value="cacheGrouping"
              aria-label="Separate by Cache Group"
              class="touch-target shrink-0"
              @update:model-value="onCacheToggle"
            />
            <span class="whitespace-nowrap text-xs text-muted">
              Group by cache (<span data-connections-cache-count>{{ cacheCount }}</span>)
            </span>
          </div>
        </div>
      </div>
    </template>

    <template #rows>
      <div
        v-if="loadingFirst"
        data-connections-loading="connection"
        aria-busy="true"
        aria-live="polite"
        class="flex flex-col gap-2 p-1"
      >
        <USkeleton class="h-10 w-full" />
        <USkeleton class="h-10 w-full" />
        <USkeleton class="h-10 w-full" />
      </div>
      <p
        v-else-if="!loadError && total === 0"
        data-connections-empty="connection"
        class="p-2 text-sm text-muted"
      >
        No connections yet.
      </p>
      <p
        v-else-if="!loadError && total > 0 && shown === 0"
        data-connections-filter-empty="connection"
        class="p-2 text-sm text-muted"
      >
        No connections match the current search or filters.
      </p>
      <div v-else data-connections-list-idle="connection" />
    </template>

    <template #row="{ item }">
      <div
        v-if="rowType(item) === 'group'"
        data-connections-cache-group
        :data-connections-cache-identity="rowIdentity(item)"
        class="flex min-w-0 items-center justify-between gap-2 px-2 py-1 text-xs font-semibold text-muted"
      >
        <span class="min-w-0 line-clamp-2 wrap-anywhere">{{ groupLabel(item) }}</span>
      </div>
      <UButton
        v-else
        data-connections-row="connection"
        data-connections-row-kind="connection"
        :data-connections-row-id="rowId(item)"
        :data-connections-selected="rowSelected(item) ? 'true' : 'false'"
        :aria-selected="rowSelected(item) ? 'true' : 'false'"
        :aria-label="rowAccessible(item)"
        :color="rowSelected(item) ? 'primary' : 'neutral'"
        :variant="rowSelected(item) ? 'soft' : 'ghost'"
        block
        size="sm"
        class="h-full touch-target min-w-0 flex-1 justify-start text-left"
        @click="emit('select', rowId(item))"
      >
        <span class="flex min-w-0 flex-col items-start gap-0.5">
          <span class="max-w-full line-clamp-2 wrap-anywhere text-sm font-medium">{{ rowLabel(item) }}</span>
          <span class="max-w-full line-clamp-2 wrap-anywhere text-xs text-muted">{{ rowMeta(item) }}</span>
        </span>
      </UButton>
    </template>
  </ListPane>
</template>
