<script setup lang="ts">
// Connections list pane: name/model/type/API/cache metadata, own search +
// type filter, create action. Also the place that arranges the list below the
// message box (`useConnectionList`): the order by drag grip, which chat
// connections it shows, and whether both lists group by prompt cache.
import { computed, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UEmpty from '@nuxt/ui/components/Empty.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import GuideButton from '@/components/container/GuideButton.vue';
import { shortTemperature } from '@/components/chat/connection-helpers';
import DragGrip from '@/components/container/DragGrip.vue';
import ListPane from '@/components/container/ListPane.vue';
import { useConnectionList } from '@/composables/connection-list';
import { useListLoadState } from '@/composables/list-load-state';
import { useDragOrder } from '@/composables/use-drag-order';
import { icons } from '@/design/icons';
import { downloadJson, safeExportSlug } from '@/components/library/editors/download';
import {
  apiDisplayName,
  assignedRoleLabels,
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
const { ordered: allConnections, cacheGroups: cacheGrouping, inQuickList, setInQuickList, setCacheGroups, place } =
  useConnectionList();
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
const cacheCount = computed(() => grouping.value.shared.length);

interface ConnectionGroupRow {
  type: 'group';
  key: string;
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
  const { shared, alone } = grouping.value;
  if (!cacheGrouping.value || shared.length === 0) return filtered.value.map(recordRow);
  return [...shared, alone].flatMap((group) =>
    group.connections.length === 0
      ? []
      : [
          { type: 'group' as const, key: `group:${group.key}`, label: group.label },
          ...group.connections.map(recordRow),
        ],
  );
});
/** Dragging means something only while every connection is in the list. */
const orderShown = computed(() => shown.value === total.value);
const shownIds = computed(() =>
  displayRows.value.flatMap((row) => (row.type === 'row' ? [row.connection.id] : [])),
);
const order = useDragOrder(
  () => shownIds.value,
  (id, beforeId) => place(shownIds.value, id, beforeId),
);
const rowsForPane = computed<readonly ConnectionPaneRow[] | undefined>(() =>
  displayRows.value.length > 0 ? displayRows.value : undefined,
);

const filterItems = computed(() => {
  const items: Array<{ label: string; value: string }> = [
    { label: 'All types', value: FILTER_ALL },
    { label: 'Chat', value: 'chat' },
    { label: 'Image', value: 'image' },
    { label: 'Speech', value: 'tts' },
    { label: 'Music', value: 'music' },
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

function asRow(item: unknown): ConnectionPaneRow {
  return item as ConnectionPaneRow;
}

function rowKey(item: unknown): string {
  return asRow(item).key;
}

function rowType(item: unknown): 'group' | 'row' {
  return asRow(item).type;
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
  const temperature = shortTemperature(connection);
  const parts = temperature ? [temperature, model, apiLabel] : [model, apiLabel];
  if (type && type !== 'chat') parts.push(connectionTypeWord(type));
  return parts.join(' - ');
}

const TYPE_ICONS: Record<string, string> = {
  chat: icons.messageSquare,
  image: icons.image,
  tts: icons.readAloud,
  embedding: icons.meaning,
};

/** Most calls at once; null without a limit. */
function atOnce(item: unknown): number | null {
  const connection = connectionOf(item);
  const api = settings.apis.find((entry) => entry.id === connection.api_id);
  return effectiveConcurrency(api?.max_concurrency ?? null, connection.max_concurrency ?? null).value;
}

function atOnceText(item: unknown): string {
  const most = atOnce(item);
  return most === null ? '' : `At most ${most} ${most === 1 ? 'call' : 'calls'} at once`;
}

/** What new chats and helpers use it for (Connections > Defaults). */
function rowRoles(item: unknown): string[] {
  return assignedRoleLabels(rowId(item), settings.effectiveValues);
}

/** One chip that fits beside any name; the tooltip and the editor say all of it. */
function roleChip(item: unknown): string {
  const [first, ...more] = rowRoles(item);
  return more.length > 0 ? `${first} +${more.length}` : (first ?? '');
}

function rowAccessible(item: unknown): string {
  const meta = rowMeta(item);
  const roles = rowRoles(item);
  return [
    `Connection: ${rowLabel(item)}`,
    ...(meta ? [meta] : []),
    ...(atOnce(item) !== null ? [atOnceText(item)] : []),
    ...(roles.length > 0 ? [`default for ${roles.join(', ')}`] : []),
  ].join(', ');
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

function quickListTitle(item: unknown): string {
  return inQuickList(rowId(item))
    ? 'Shown in the list below the message box. Press to leave it out'
    : 'Left out of the list below the message box. Press to show it';
}

function onCacheToggle(value: unknown): void {
  void setCacheGroups(value === true);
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
            title="Keeps chat connections that share a prompt cache together, here and in the list below the message box. Switching a chat between them keeps the cache"
          >
            <USwitch
              :model-value="cacheGrouping"
              aria-label="Group by cache"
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
      <UEmpty
        v-else-if="!loadError && total === 0"
        data-connections-empty="connection"
        :icon="icons.plug"
        description="No connections yet."
        variant="naked"
        size="sm"
      >
        <template #actions><GuideButton guide="first-chat" label="How do I start?" /></template>
      </UEmpty>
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
        class="flex h-full min-w-0 items-end px-2 py-1 text-xs font-semibold text-muted"
      >
        <span class="min-w-0 line-clamp-2 wrap-anywhere">{{ groupLabel(item) }}</span>
      </div>
      <div
        v-else
        class="flex h-full min-w-0 items-center gap-1"
        v-bind="orderShown ? order.item(rowId(item)) : {}"
      >
        <DragGrip v-if="orderShown" :id="rowId(item)" :order="order" :label="rowLabel(item)" />
        <UButton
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
          <UIcon
            :name="TYPE_ICONS[connectionOf(item).type] ?? icons.plug"
            :title="connectionTypeWord(connectionOf(item).type)"
            data-connections-type-icon
            class="size-5 shrink-0 text-primary"
          />
          <span class="flex min-w-0 flex-col items-start gap-0.5">
            <span class="max-w-full line-clamp-2 wrap-anywhere text-sm font-medium">
              {{ rowLabel(item) }}
            </span>
            <span class="max-w-full line-clamp-2 wrap-anywhere text-xs text-muted">{{ rowMeta(item) }}</span>
          </span>
          <span
            v-if="atOnce(item) !== null"
            data-connections-at-once
            :title="atOnceText(item)"
            class="ms-auto flex shrink-0 items-center gap-0.5 text-xs text-muted"
          >
            <UIcon :name="icons.atOnce" class="size-3.5" />{{ atOnce(item) }}
          </span>
          <UBadge
            v-if="rowRoles(item).length > 0"
            data-connections-default-for
            :icon="icons.star"
            :label="roleChip(item)"
            :title="`Default for: ${rowRoles(item).join(', ')}`"
            color="primary"
            variant="subtle"
            size="sm"
            class="shrink-0"
            :class="{ 'ms-auto': atOnce(item) === null }"
          />
        </UButton>
        <UButton
          v-if="connectionOf(item).type === 'chat'"
          :data-connections-quick-list="rowId(item)"
          :icon="inQuickList(rowId(item)) ? icons.eye : icons.eyeOff"
          :title="quickListTitle(item)"
          :aria-label="`Show ${rowLabel(item)} in the list below the message box`"
          :aria-pressed="inQuickList(rowId(item)) ? 'true' : 'false'"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          class="touch-target touch-square justify-center"
          :class="inQuickList(rowId(item)) ? 'text-toned' : 'text-dimmed'"
          @click="setInQuickList(rowId(item), !inQuickList(rowId(item)))"
        />
      </div>
    </template>
  </ListPane>
</template>
