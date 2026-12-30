<script setup lang="ts">
// Secrets list pane: write-only metadata list (name/account/updated; never a
// value), own search + account filter (view state in the connections store),
// create action, internal ListPane scroll/virtualization, and inline
// loading/error/empty/filter-empty states. Selection is owned by ConnectionsTab.
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UEmpty from '@nuxt/ui/components/Empty.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import ListPane from '@/components/container/ListPane.vue';
import { useListLoadState } from '@/composables/list-load-state';
import { formatTimestamp } from '@/components/chat/helpers';
import { icons } from '@/design/icons';
import { filterSecrets, useConnectionsStore, useSettingsStore } from '@/stores';
import type { SecretDTO } from '@/contracts/wire.generated';

const props = withDefaults(defineProps<{ fullWidth?: boolean }>(), { fullWidth: false });
const emit = defineEmits<{ select: [id: string]; create: [] }>();

const settings = useSettingsStore();
const connections = useConnectionsStore();

const FILTER_ALL = '__all__';
const FILTER_NONE = '__none__';
// The account is only a label the user may give a key; without one the key works the same.
const UNLABELED = 'Unlabeled account';

const search = computed(() => connections.filters.secret.search);
const filter = computed(() => connections.filters.secret.filter);

const secrets = computed(() => settings.secrets);
const total = computed(() => secrets.value.length);
const loadError = computed(() => settings.secretsError?.message ?? null);
const loading = computed(() => settings.secretsLoading);
const { initialLoading: loadingFirst } = useListLoadState({
  loaded: () => settings.secretsLoaded,
  loading: () => settings.secretsLoading,
  error: () => loadError.value,
  count: () => total.value,
});

const filtered = computed<SecretDTO[]>(() => {
  const term = search.value;
  const account = filter.value;
  if (account === FILTER_NONE) {
    return filterSecrets(secrets.value, { search: term }).filter(
      (secret) => secret.account.trim().length === 0,
    );
  }
  return filterSecrets(secrets.value, { search: term, account });
});
const shown = computed(() => filtered.value.length);
const rowsForPane = computed<readonly SecretDTO[] | undefined>(() =>
  filtered.value.length > 0 ? filtered.value : undefined,
);

const filterItems = computed(() => {
  const items: Array<{ label: string; value: string }> = [
    { label: 'All accounts', value: FILTER_ALL },
  ];
  const accounts = new Map<string, string>();
  let hasEmpty = false;
  for (const secret of secrets.value) {
    const account = secret.account.trim();
    if (account.length === 0) {
      hasEmpty = true;
      continue;
    }
    const key = account.toLowerCase();
    if (!accounts.has(key)) accounts.set(key, account);
  }
  for (const label of [...accounts.values()].sort((a, b) => a.localeCompare(b))) {
    items.push({ label, value: label });
  }
  if (hasEmpty || filter.value === FILTER_NONE) {
    items.push({ label: UNLABELED, value: FILTER_NONE });
  }
  const current = filter.value;
  if (current && current !== FILTER_NONE && !items.some((item) => item.value === current)) {
    items.push({ label: current, value: current });
  }
  return items;
});
const filterModel = computed(() => filter.value || FILTER_ALL);

const scrollResetKey = computed(() => `${search.value}:${filter.value}`);

function asSecret(item: unknown): SecretDTO {
  return item as SecretDTO;
}

function rowKey(item: unknown): string {
  return asSecret(item).name;
}

function rowId(item: unknown): string {
  return asSecret(item).name;
}

function rowLabel(item: unknown): string {
  const name = asSecret(item).name;
  return name.length > 0 ? name : '(unnamed secret)';
}

function rowMeta(item: unknown): string {
  const secret = asSecret(item);
  const account = secret.account.trim();
  const parts: string[] = [account.length > 0 ? `Account: ${account}` : UNLABELED];
  const updated = formatTimestamp(secret.updated_at);
  if (updated.length > 0) parts.push(`Updated ${updated}`);
  return parts.join(' - ');
}

function rowAccessible(item: unknown): string {
  const meta = rowMeta(item);
  return `Secret: ${rowLabel(item)}${meta.length > 0 ? `, ${meta}` : ''}`;
}

function rowSelected(item: unknown): boolean {
  return connections.isSelected('secret', rowId(item), false);
}

function onSearch(value: unknown): void {
  connections.setSearch('secret', value === null || value === undefined ? '' : String(value));
}

function onFilter(value: unknown): void {
  if (value === null || value === undefined || value === FILTER_ALL) {
    connections.setFilter('secret', '');
    return;
  }
  connections.setFilter('secret', String(value));
}

function retry(): void {
  void settings.loadSecrets(true);
}
</script>

<template>
  <ListPane
    data-connections-pane="secrets"
    title="Secrets"
    :rows="rowsForPane"
    :row-height="64"
    :row-key="rowKey"
    :scroll-reset-key="scrollResetKey"
    :column-width="320"
    :full-width="props.fullWidth"
  >
    <template #actions>
      <UButton
        data-connections-create="secret"
        :icon="icons.plus"
        label="Create"
        size="sm"
        aria-label="Create secret"
        @click="emit('create')"
       class="touch-target touch-square"/>
    </template>

    <template #search>
      <div class="flex min-w-0 flex-col gap-2">
        <UAlert
          v-if="loadError"
          data-connections-error="secret"
          color="error"
          variant="subtle"
          :title="loadError"
          role="alert"
        >
          <template #actions>
            <UButton
              data-connections-error-retry="secret"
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
            data-connections-search="secret"
            :model-value="search"
            type="search"
            placeholder="Search secrets"
            aria-label="Search secrets"
            class="min-w-0 flex-1"
            :ui="{ base: 'touch-target' }"
            @update:model-value="onSearch"
          />
          <USelect
            data-connections-filter="secret"
            :items="filterItems"
            :model-value="filterModel"
            aria-label="Filter secrets by account"
            title="Show the keys of one account"
            class="touch-target w-32 shrink-0"
            @update:model-value="onFilter"
          />
        </div>
      </div>
    </template>

    <template #rows>
      <div
        v-if="loadingFirst"
        data-connections-loading="secret"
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
        data-connections-empty="secret"
        :icon="icons.key"
        description="No secrets yet."
        variant="naked"
        size="sm"
      />
      <p
        v-else-if="!loadError && total > 0 && shown === 0"
        data-connections-filter-empty="secret"
        class="p-2 text-sm text-muted"
      >
        No secrets match the current search or filters.
      </p>
      <div v-else data-connections-list-idle="secret" />
    </template>

    <template #row="{ item }">
      <UButton
        data-connections-row="secret"
        data-connections-row-kind="secret"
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
