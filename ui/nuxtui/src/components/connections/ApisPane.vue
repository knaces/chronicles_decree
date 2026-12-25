<script setup lang="ts">
// APIs list pane: display name/endpoint/protocol metadata, own search +
// protocol filter (view state in the connections store), create action,
// internal ListPane scroll/virtualization, and inline load/empty/error states.
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import ListPane from '@/components/container/ListPane.vue';
import { useListLoadState } from '@/composables/list-load-state';
import { icons } from '@/design/icons';
import {
  API_PROTOCOLS,
  apiDisplayName,
  apiEndpointSummary,
  filterApis,
  useConnectionsStore,
  useSettingsStore,
} from '@/stores';
import type { APIDTO } from '@/contracts/wire.generated';

const props = withDefaults(defineProps<{ fullWidth?: boolean }>(), { fullWidth: false });
const emit = defineEmits<{ select: [id: string]; create: [] }>();

const settings = useSettingsStore();
const connections = useConnectionsStore();

const FILTER_ALL = '__all__';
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

const search = computed(() => connections.filters.api.search);
const filter = computed(() => connections.filters.api.filter);

const apis = computed(() => settings.apis);
const total = computed(() => apis.value.length);
const loadError = computed(() => settings.apisError?.message ?? null);
const loading = computed(() => settings.apisLoading);
const { initialLoading: loadingFirst } = useListLoadState({
  loaded: () => settings.apisLoaded,
  loading: () => settings.apisLoading,
  error: () => loadError.value,
  count: () => total.value,
});

const filtered = computed<APIDTO[]>(() =>
  filterApis(apis.value, { search: search.value, protocol: filter.value }),
);
const shown = computed(() => filtered.value.length);
const rowsForPane = computed<readonly APIDTO[] | undefined>(() =>
  filtered.value.length > 0 ? filtered.value : undefined,
);

const filterItems = computed(() => {
  const items: Array<{ label: string; value: string }> = [
    { label: 'All protocols', value: FILTER_ALL },
  ];
  for (const protocol of API_PROTOCOLS) {
    items.push({ label: protocolLabel(protocol), value: protocol });
  }
  const current = filter.value;
  if (current && !items.some((item) => item.value.toLowerCase() === current.toLowerCase())) {
    items.push({ label: protocolLabel(current), value: current });
  }
  return items;
});
const filterModel = computed(() => filter.value || FILTER_ALL);

const scrollResetKey = computed(() => `${search.value}:${filter.value}`);

function asApi(item: unknown): APIDTO {
  return item as APIDTO;
}

function rowKey(item: unknown): string {
  return asApi(item).id;
}

function rowId(item: unknown): string {
  return asApi(item).id;
}

function rowLabel(item: unknown): string {
  return apiDisplayName(asApi(item));
}

function rowMeta(item: unknown): string {
  const api = asApi(item);
  const endpoint = apiEndpointSummary(api);
  const protocol = protocolLabel(api.protocol.trim()) || 'unknown protocol';
  return `${endpoint} - ${protocol}`;
}

function rowAccessible(item: unknown): string {
  return `API: ${rowLabel(item)}, ${rowMeta(item)}`;
}

function rowSelected(item: unknown): boolean {
  return connections.isSelected('api', rowId(item), false);
}

function onSearch(value: unknown): void {
  connections.setSearch('api', value === null || value === undefined ? '' : String(value));
}

function onFilter(value: unknown): void {
  if (value === null || value === undefined || value === FILTER_ALL) {
    connections.setFilter('api', '');
    return;
  }
  connections.setFilter('api', String(value));
}

function retry(): void {
  void settings.loadApis(true);
}
</script>

<template>
  <ListPane
    data-connections-pane="apis"
    title="APIs"
    :rows="rowsForPane"
    :row-height="64"
    :row-key="rowKey"
    :scroll-reset-key="scrollResetKey"
    :column-width="320"
    :full-width="props.fullWidth"
  >
    <template #actions>
      <UButton
        data-connections-create="api"
        :icon="icons.plus"
        label="Create"
        size="sm"
        aria-label="Create API"
        @click="emit('create')"
       class="touch-target touch-square"/>
    </template>

    <template #search>
      <div class="flex min-w-0 flex-col gap-2">
        <UAlert
          v-if="loadError"
          data-connections-error="api"
          color="error"
          variant="subtle"
          :title="loadError"
          role="alert"
        >
          <template #actions>
            <UButton
              data-connections-error-retry="api"
              label="Retry"
              size="xs"
              color="error"
              variant="outline"
              :loading="loading"
              @click="retry"
             class="touch-target touch-square"/>
          </template>
        </UAlert>
        <div class="flex min-w-0 items-center gap-2">
          <UInput
            data-connections-search="api"
            :model-value="search"
            type="search"
            placeholder="Search APIs"
            aria-label="Search APIs"
            class="min-w-0 flex-1"
            :ui="{ base: 'touch-target' }"
            @update:model-value="onSearch"
          />
          <USelect
            data-connections-filter="api"
            :items="filterItems"
            :model-value="filterModel"
            aria-label="Filter APIs by protocol"
            title="Show one kind of API"
            class="touch-target w-32 shrink-0"
            @update:model-value="onFilter"
          />
        </div>
      </div>
    </template>

    <template #rows>
      <div
        v-if="loadingFirst"
        data-connections-loading="api"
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
        data-connections-empty="api"
        class="p-2 text-sm text-muted"
      >
        No APIs yet.
      </p>
      <p
        v-else-if="!loadError && total > 0 && shown === 0"
        data-connections-filter-empty="api"
        class="p-2 text-sm text-muted"
      >
        No APIs match the current search or filters.
      </p>
      <div v-else data-connections-list-idle="api" />
    </template>

    <template #row="{ item }">
      <UButton
        data-connections-row="api"
        data-connections-row-kind="api"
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
          <span class="max-w-full truncate text-sm font-medium">{{ rowLabel(item) }}</span>
          <span class="max-w-full truncate text-xs text-muted">{{ rowMeta(item) }}</span>
        </span>
      </UButton>
    </template>
  </ListPane>
</template>
