<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import {
  Button,
  Checkbox,
  Dialog,
  InputText,
  Menu,
  Message,
  ProgressBar,
  Select,
  Skeleton,
  Tag,
} from 'openvue';
import { MAX_BULK, useCollectionsStore } from '@/stores';
import type {
  BulkRunResult,
  CollectionEntity,
  CollectionKind,
  CollectionSort,
  UiError,
} from '@/stores';
import { BarsIcon, PlusIcon, RefreshIcon, SearchIcon } from '@/design';
import {
  ROW_HEIGHT_PX,
  VIRTUALIZE_ABOVE,
  selectionSummary,
  windowRange,
} from './collection-helpers';
import type {
  BulkActionDef,
  FilterChipDef,
  RowBadge,
  RowMenuItem,
  SortOptionDef,
} from './collection-helpers';
import DirtyGuardDialog from './DirtyGuardDialog.vue';
import { useCollectionGuard } from './useCollectionGuard';

// Reusable collection workspace template:
// - left: search (debounced), filter chips, sort, count, add, pinned New row,
//   fixed-height rows (title, one meta line, <=2 badges, kebab menu), optional
//   bulk selection with hidden-selected note, virtualization above 50 rows.
// - right: `editor` slot (use CollectionEditorShell inside it).
// - states: loading/error/empty/filter-empty keep context; create mode pinned.
// Works directly against the collections store for the given `kind`; state
// overrides (items/loading/error) allow derived or non-store lists.
// Guard dialog covers row/create switches; unload guard covers dirty drafts.

const props = withDefaults(
  defineProps<{
    kind: CollectionKind;
    title: string;
    singular?: string;
    items?: CollectionEntity[] | null;
    totalCount?: number | null;
    loading?: boolean | null;
    error?: UiError | null;
    searchPlaceholder?: string;
    filterChips?: FilterChipDef[];
    sortOptions?: SortOptionDef[];
    rowMeta?: (entity: CollectionEntity) => string;
    rowBadges?: (entity: CollectionEntity) => RowBadge[];
    rowMenu?: (entity: CollectionEntity) => RowMenuItem[];
    bulkActions?: BulkActionDef[];
    createInitial?: () => Record<string, unknown>;
    canCreate?: boolean;
    emptyTitle?: string;
    emptyText?: string;
    searchEmptyText?: string;
    createLabel?: string;
    deleteNote?: (entity: CollectionEntity) => string;
  }>(),
  {
    singular: '',
    items: null,
    totalCount: null,
    loading: null,
    error: null,
    searchPlaceholder: 'Search',
    filterChips: () => [],
    sortOptions: () => [],
    rowMeta: undefined,
    rowBadges: undefined,
    rowMenu: undefined,
    bulkActions: () => [],
    createInitial: undefined,
    canCreate: true,
    emptyTitle: '',
    emptyText: '',
    searchEmptyText: 'No items match the current search or filters.',
    createLabel: '',
    deleteNote: undefined,
  },
);

const collections = useCollectionsStore();
const guard = useCollectionGuard();

const ws = computed(() => collections.workspace(props.kind));
const filteredItems = computed<CollectionEntity[]>(
  () => props.items ?? collections.filtered(props.kind),
);
const allCount = computed<number>(() => props.totalCount ?? collections.listFor(props.kind).length);
const isLoading = computed<boolean>(() => props.loading ?? ws.value.loading);
const listError = computed<UiError | null>(() => props.error ?? ws.value.error);
const draft = computed(() => ws.value.draft);
const selectedId = computed(() => ws.value.selectedId);
// Clean surfaces adopt external changes from the records mirror; dirty drafts hold.
const selectedRecord = computed(() => {
  const current = ws.value.draft;
  if (!current || !current.entityId) return null;
  return collections.listFor(props.kind).find((entity) => entity.id === current.entityId) ?? null;
});
watch(
  () => selectedRecord.value?.updated_at,
  (updatedAt) => {
    const current = ws.value.draft;
    if (!current || !current.entityId || current.dirty || current.saving) return;
    if (typeof updatedAt !== 'number') return;
    if (updatedAt === current.baseline?.updated_at) return;
    collections.beginEdit(props.kind, current.entityId);
  },
);
const creating = computed(() => ws.value.creating && ws.value.draft?.entityId === null);
const selection = computed<string[]>(() => ws.value.selection);
const selectionInfo = computed(() => selectionSummary(selection.value, filteredItems.value));
const singular = computed(() => props.singular || props.title.replace(/s$/, '').toLowerCase());
const newLabel = computed(() => props.createLabel || `New ${singular.value}`);

const searchText = ref(ws.value.search);
let searchTimer: ReturnType<typeof setTimeout> | null = null;

function clearSearchTimer(): void {
  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
}

watch(
  () => ws.value.search,
  (value) => {
    if (value === searchText.value) {
      clearSearchTimer();
      return;
    }
    // External search changes replace any pending debounce so the stale
    // local value never overwrites the incoming one.
    clearSearchTimer();
    searchText.value = value;
  },
);
watch(searchText, (value) => {
  clearSearchTimer();
  if (value === ws.value.search) return;
  searchTimer = setTimeout(() => {
    searchTimer = null;
    collections.setSearch(props.kind, value);
  }, 250);
});

onBeforeUnmount(() => {
  clearSearchTimer();
});

const hasFilters = computed(
  () =>
    ws.value.search.trim().length > 0 || Object.keys(ws.value.filters).length > 0,
);

function rowTitle(entity: CollectionEntity): string {
  for (const key of ['display_name', 'name', 'title', 'filename']) {
    const value = entity[key];
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return entity.id;
}

function rowMetaText(entity: CollectionEntity): string {
  if (props.rowMeta) return props.rowMeta(entity);
  if (typeof entity.description === 'string' && entity.description.trim().length > 0) {
    return entity.description.trim();
  }
  return entity.id;
}

function rowBadgesFor(entity: CollectionEntity): RowBadge[] {
  const badges = props.rowBadges ? props.rowBadges(entity) : [];
  return badges.slice(0, 2);
}

function isRowDirty(entity: CollectionEntity): boolean {
  const current = draft.value;
  return Boolean(current && current.dirty && current.entityId === entity.id);
}

// --- Filters / sort ---------------------------------------------------------

function activeFilterValue(key: string): string | undefined {
  return ws.value.filters[key];
}

function setFilterValue(key: string, value: string | null): void {
  collections.setFilter(props.kind, key, value);
}

function clearFilters(): void {
  clearSearchTimer();
  searchText.value = '';
  collections.setSearch(props.kind, '');
  for (const key of Object.keys(ws.value.filters)) collections.setFilter(props.kind, key, null);
}

interface SortSelectOption {
  label: string;
  value: string;
}

const sortSelectOptions = computed<SortSelectOption[]>(() =>
  props.sortOptions.map((option) => ({
    label: option.label,
    value: `${option.key}:${option.dir}`,
  })),
);

const sortValue = computed<string | null>(() => {
  const sort = ws.value.sort;
  return sort ? `${sort.key}:${sort.dir}` : null;
});

function onSortChange(value: string | null | undefined): void {
  if (!value) {
    collections.setSort(props.kind, null);
    return;
  }
  const option = props.sortOptions.find((candidate) => `${candidate.key}:${candidate.dir}` === value);
  if (!option) {
    collections.setSort(props.kind, null);
    return;
  }
  const sort: CollectionSort = { key: option.key, dir: option.dir };
  collections.setSort(props.kind, sort);
}

// --- Selection / bulk -------------------------------------------------------

function isSelected(id: string): boolean {
  return selection.value.includes(id);
}

function toggleSelected(id: string): void {
  collections.toggleSelection(props.kind, id);
}

function selectVisible(): void {
  for (const entity of filteredItems.value) {
    if (!selection.value.includes(entity.id)) collections.toggleSelection(props.kind, entity.id);
  }
}

function keepVisibleOnly(): void {
  const visibleIds = new Set(filteredItems.value.map((entity) => entity.id));
  const keep = selection.value.filter((id) => visibleIds.has(id));
  collections.clearSelection(props.kind);
  for (const id of keep) collections.toggleSelection(props.kind, id);
}

function clearSelection(): void {
  collections.clearSelection(props.kind);
}

const bulkBlockedByDirty = computed(() => {
  const current = draft.value;
  if (!current || !current.dirty) return false;
  if (current.entityId === null) return true;
  return selection.value.includes(current.entityId);
});

const bulkBlockedReason = computed(() => {
  if (bulkBlockedByDirty.value) {
    return 'Save or discard the dirty draft of a selected row before running bulk actions.';
  }
  if (selection.value.length > MAX_BULK) {
    return `Bulk actions are limited to ${MAX_BULK} items (${selection.value.length} selected).`;
  }
  if (collections.bulkProgress?.running) return 'A bulk action is already running.';
  return '';
});

const bulkRunning = computed(
  () => Boolean(collections.bulkProgress?.running && collections.bulkProgress.kind === props.kind),
);
const bulkProgress = computed(() =>
  collections.bulkProgress && collections.bulkProgress.kind === props.kind
    ? collections.bulkProgress
    : null,
);
const bulkResult = ref<BulkRunResult | null>(null);
const bulkLastAction = ref<string | null>(null);
const bulkConfirmAction = ref<BulkActionDef | null>(null);

async function executeBulk(actionId: string, ids: string[]): Promise<void> {
  bulkLastAction.value = actionId;
  bulkResult.value = await collections.bulk(props.kind, actionId, ids);
}

function requestBulk(action: BulkActionDef): void {
  if (bulkBlockedReason.value || selection.value.length === 0) return;
  if (action.confirm) {
    bulkConfirmAction.value = action;
    return;
  }
  void executeBulk(action.id, [...selection.value]);
}

function confirmBulk(): void {
  const action = bulkConfirmAction.value;
  bulkConfirmAction.value = null;
  if (!action) return;
  void executeBulk(action.id, [...selection.value]);
}

function retryBulkFailures(): void {
  const result = bulkResult.value;
  const actionId = bulkLastAction.value;
  if (!result || !actionId || result.failures.length === 0) return;
  void executeBulk(actionId, result.failures.map((failure) => failure.id));
}

const failures = computed(() => bulkResult.value?.failures ?? []);

// --- Virtualization ---------------------------------------------------------

const listScroll = ref<HTMLElement | null>(null);
const scrollTop = ref(0);
const viewportHeight = ref(600);

function onListScroll(): void {
  const el = listScroll.value;
  if (!el) return;
  scrollTop.value = el.scrollTop;
  if (el.clientHeight > 0) viewportHeight.value = el.clientHeight;
}

const virtual = computed(() => filteredItems.value.length > VIRTUALIZE_ABOVE);
const range = computed(() =>
  windowRange(filteredItems.value.length, scrollTop.value, ROW_HEIGHT_PX, viewportHeight.value),
);
const visibleRows = computed(() => {
  if (!virtual.value) return filteredItems.value;
  return filteredItems.value.slice(range.value.start, range.value.end);
});
const trailingSpacer = computed(() => {
  if (!virtual.value) return 0;
  return Math.max(0, filteredItems.value.length - range.value.end) * ROW_HEIGHT_PX;
});

function rowPosition(index: number): number {
  return (virtual.value ? range.value.start : 0) + index + 1;
}

// --- Row operations ---------------------------------------------------------

function startCreate(): void {
  if (!props.canCreate) return;
  void guard.request(() => {
    const initial = props.createInitial ? props.createInitial() : {};
    collections.startCreate(props.kind, initial);
    bulkResult.value = null;
  }, `Creating new ${singular.value}`);
}

function openRow(entity: CollectionEntity): void {
  if (selectedId.value === entity.id && draft.value?.entityId === entity.id) return;
  void guard.request(() => {
    const opened = collections.beginEdit(props.kind, entity.id);
    if (opened) bulkResult.value = null;
  }, `Opening "${rowTitle(entity)}"`);
}

const rowMenuRef = ref<InstanceType<typeof Menu> | null>(null);
const rowMenuItems = ref<RowMenuItem[]>([]);

function menuForRow(entity: CollectionEntity): RowMenuItem[] {
  const items: RowMenuItem[] = props.rowMenu ? [...props.rowMenu(entity)] : [];
  if (items.length > 0) items.push({ label: '', separator: true });
  items.push({ label: 'Open', command: () => openRow(entity) });
  items.push({ label: '', separator: true });
  items.push({ label: 'Delete', command: () => openDelete(entity) });
  return items;
}

function openRowMenu(event: Event, entity: CollectionEntity): void {
  rowMenuItems.value = menuForRow(entity);
  rowMenuRef.value?.toggle(event);
}

const deleteTarget = ref<CollectionEntity | null>(null);
const deleteError = ref<string | null>(null);
const deleting = ref(false);

function openDelete(entity: CollectionEntity): void {
  deleteError.value = null;
  deleteTarget.value = entity;
}

function deleteMessage(entity: CollectionEntity): string {
  if (props.deleteNote) return props.deleteNote(entity);
  return `Delete "${rowTitle(entity)}" (${entity.id})? This cannot be undone.`;
}

async function confirmDelete(): Promise<void> {
  const target = deleteTarget.value;
  if (!target || deleting.value) return;
  deleting.value = true;
  deleteError.value = null;
  const result = await collections.deleteEntity(props.kind, target.id);
  deleting.value = false;
  if (!result.ok) {
    deleteError.value = result.error?.message ?? result.reason ?? 'Delete failed';
    return;
  }
  if (bulkResult.value) bulkResult.value = null;
  deleteTarget.value = null;
}

function retryLoad(): void {
  void collections.refresh(props.kind);
}

function dismissError(): void {
  collections.clearError(props.kind);
}

function clearResult(): void {
  bulkResult.value = null;
  collections.clearBulkProgress();
}
</script>

<template>
  <div class="cw">
    <aside class="cw-list u-col u-gap-2">
      <div class="u-flex u-gap-2" style="align-items: center; justify-content: space-between; flex-wrap: wrap">
        <div class="u-flex u-gap-2" style="align-items: baseline; flex-wrap: wrap">
          <h2 style="margin: 0; font-size: 1.05rem">{{ title }}</h2>
          <span class="u-muted" style="font-size: 0.85rem" role="status" aria-live="polite">
            <template v-if="hasFilters">{{ filteredItems.length }} of {{ allCount }}</template>
            <template v-else>{{ allCount }} item{{ allCount === 1 ? '' : 's' }}</template>
          </span>
        </div>
        <div class="u-flex u-gap-1" style="align-items: center">
          <slot name="toolbar" />
          <Button
            v-if="canCreate"
            size="small"
            :aria-label="newLabel"
            v-tooltip="newLabel"
            @click="startCreate"
          >
            <PlusIcon aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div class="u-flex u-gap-1" style="align-items: center">
        <InputText
          v-model="searchText"
          size="small"
          :placeholder="searchPlaceholder"
          aria-label="Search items"
          style="flex: 1 1 auto; min-width: 0"
        />
        <Button
          v-if="searchText.length > 0"
          size="small"
          severity="secondary"
          text
          aria-label="Clear search"
          v-tooltip="'Clear search'"
          @click="clearFilters"
        >
          <SearchIcon aria-hidden="true" />
        </Button>
        <Button
          size="small"
          severity="secondary"
          text
          aria-label="Refresh list"
          v-tooltip="'Refresh list'"
          :loading="isLoading"
          @click="retryLoad"
        >
          <RefreshIcon aria-hidden="true" />
        </Button>
      </div>

      <div v-if="filterChips.length > 0" class="u-col u-gap-1">
        <div
          v-for="chip in filterChips"
          :key="chip.key"
          class="u-flex u-gap-1"
          style="align-items: center; flex-wrap: wrap"
          role="group"
          :aria-label="`Filter by ${chip.label}`"
        >
          <span class="u-muted" style="font-size: 0.78rem">{{ chip.label }}</span>
          <button
            type="button"
            class="cw-chip"
            :class="{ 'cw-chip--active': !activeFilterValue(chip.key) }"
            :aria-pressed="!activeFilterValue(chip.key)"
            @click="setFilterValue(chip.key, null)"
          >
            All
          </button>
          <button
            v-for="option in chip.options"
            :key="option.value"
            type="button"
            class="cw-chip"
            :class="{ 'cw-chip--active': activeFilterValue(chip.key) === option.value }"
            :aria-pressed="activeFilterValue(chip.key) === option.value"
            @click="setFilterValue(chip.key, option.value)"
          >
            {{ option.label }}
          </button>
        </div>
      </div>

      <div v-if="sortOptions.length > 0" class="u-flex u-gap-2" style="align-items: center">
        <label for="cw-sort" class="u-muted" style="font-size: 0.78rem">Sort</label>
        <Select
          input-id="cw-sort"
          :model-value="sortValue"
          :options="sortSelectOptions"
          option-label="label"
          option-value="value"
          placeholder="Default order"
          show-clear
          size="small"
          style="flex: 1 1 auto; min-width: 0"
          @update:model-value="onSortChange"
        />
      </div>

      <Message v-if="listError && filteredItems.length > 0" severity="error" :closable="false" role="alert">
        <div class="u-col u-gap-1">
          <span>{{ listError.message }}</span>
          <span v-if="listError.requestId" class="u-muted">Request id: <code>{{ listError.requestId }}</code></span>
          <div class="u-flex u-gap-2">
            <Button label="Retry" size="small" severity="danger" outlined @click="retryLoad" />
            <Button label="Dismiss" size="small" severity="secondary" text @click="dismissError" />
          </div>
        </div>
      </Message>

      <div v-if="bulkActions.length > 0 && selection.length > 0" class="u-col u-gap-1">
        <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap" role="region" aria-label="Bulk actions">
          <strong style="font-size: 0.85rem">{{ selection.length }} selected</strong>
          <Button
            v-for="action in bulkActions"
            :key="action.id"
            :label="action.label"
            size="small"
            :severity="action.severity ?? 'secondary'"
            outlined
            :disabled="Boolean(bulkBlockedReason)"
            :title="bulkBlockedReason || undefined"
            @click="requestBulk(action)"
          />
          <Button label="Clear" size="small" severity="secondary" text @click="clearSelection" />
          <Button label="Select visible" size="small" severity="secondary" text @click="selectVisible" />
        </div>
        <small v-if="bulkBlockedReason" class="u-muted" role="note">{{ bulkBlockedReason }}</small>
        <div v-if="selectionInfo.hidden > 0" class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
          <small class="u-muted">{{ selectionInfo.hidden }} selected hidden by current search or filters.</small>
          <Button label="Keep visible only" size="small" severity="secondary" text @click="keepVisibleOnly" />
        </div>
        <div v-if="bulkProgress && bulkRunning" class="u-col u-gap-1" aria-live="polite">
          <ProgressBar :value="bulkProgress.done" :max="Math.max(bulkProgress.total, 1)" />
          <small class="u-muted">{{ bulkProgress.action }}: {{ bulkProgress.done }} / {{ bulkProgress.total }}</small>
        </div>
        <div v-if="bulkResult" class="u-col u-gap-1">
          <Message
            v-if="failures.length === 0"
            severity="success"
            :closable="false"
            size="small"
            role="status"
          >
            Bulk action finished: {{ bulkResult.succeeded.length }} succeeded.
          </Message>
          <Message v-else severity="error" :closable="false" size="small" role="alert">
            <div class="u-col u-gap-1">
              <span>
                {{ bulkResult.succeeded.length }} succeeded, {{ failures.length }} failed. Failed items
                stay selected for retry.
              </span>
              <ul style="margin: 0; padding-left: 1.1rem">
                <li v-for="failure in failures" :key="failure.id">
                  {{ failure.id }}: {{ failure.error.message }}
                  <span v-if="failure.error.requestId" class="u-muted">({{ failure.error.requestId }})</span>
                </li>
              </ul>
              <div class="u-flex u-gap-2">
                <Button label="Retry failed" size="small" severity="danger" outlined @click="retryBulkFailures" />
                <Button label="Dismiss" size="small" severity="secondary" text @click="clearResult" />
              </div>
            </div>
          </Message>
        </div>
      </div>

      <div v-if="creating" class="cw-row cw-row--active cw-row--new u-flex u-gap-2" role="status">
        <span class="u-grow u-truncate" style="font-weight: 600">{{ newLabel }}</span>
        <span
          v-if="draft?.dirty"
          class="dirty-dot"
          role="img"
          aria-label="Unsaved changes"
        />
        <span class="u-sr-only">New item in progress</span>
      </div>

      <div
        v-if="isLoading && filteredItems.length === 0"
        class="u-col u-gap-2"
        aria-busy="true"
        aria-label="Loading items"
      >
        <div v-for="n in 6" :key="n" class="u-flex u-gap-2" style="align-items: center; height: 3.5rem">
          <Skeleton shape="circle" size="1.5rem" />
          <div class="u-col u-gap-1 u-grow">
            <Skeleton width="60%" height="0.9rem" />
            <Skeleton width="40%" height="0.75rem" />
          </div>
        </div>
      </div>

      <div v-else-if="listError && filteredItems.length === 0" class="u-col u-gap-2">
        <Message severity="error" :closable="false" role="alert">
          <div class="u-col u-gap-1">
            <strong>Could not load {{ title.toLowerCase() }}</strong>
            <span>{{ listError.message }}</span>
            <span v-if="listError.requestId" class="u-muted">Request id: <code>{{ listError.requestId }}</code></span>
            <div>
              <Button label="Retry" size="small" severity="danger" outlined @click="retryLoad" />
            </div>
          </div>
        </Message>
      </div>

      <div
        v-else-if="filteredItems.length === 0"
        class="u-col u-gap-2"
        style="padding: 0.5rem 0"
      >
        <slot name="empty">
          <p v-if="hasFilters" style="margin: 0">
            <strong>No matches</strong>
          </p>
          <p v-if="hasFilters" class="u-muted" style="margin: 0">{{ searchEmptyText }}</p>
          <template v-else>
            <p style="margin: 0"><strong>{{ emptyTitle || `No ${title.toLowerCase()} yet` }}</strong></p>
            <p v-if="emptyText" class="u-muted" style="margin: 0">{{ emptyText }}</p>
          </template>
          <div class="u-flex u-gap-2">
            <Button
              v-if="hasFilters"
              label="Clear search and filters"
              size="small"
              severity="secondary"
              outlined
              @click="clearFilters"
            />
            <Button v-else-if="canCreate" :label="newLabel" size="small" @click="startCreate" />
          </div>
        </slot>
      </div>

      <div
        v-else
        ref="listScroll"
        class="u-grow u-scroll-y"
        role="listbox"
        :aria-label="`${title} list`"
        aria-multiselectable="true"
        @scroll.passive="onListScroll"
      >
        <div :style="{ height: `${range.offset}px` }" aria-hidden="true" />
        <div
          v-for="(row, index) in visibleRows"
          :key="row.id"
          class="cw-row u-flex u-gap-2"
          :class="{ 'cw-row--active': selectedId === row.id && draft?.entityId === row.id }"
          role="option"
          :aria-selected="selectedId === row.id && draft?.entityId === row.id"
          :aria-setsize="filteredItems.length"
          :aria-posinset="rowPosition(index)"
        >
          <Checkbox
            v-if="bulkActions.length > 0"
            :model-value="isSelected(row.id)"
            :binary="true"
            :input-id="`cw-sel-${kind}-${row.id.replace(/[^a-zA-Z0-9_-]/g, '-')}`"
            :aria-label="`Select ${rowTitle(row)}`"
            @update:model-value="toggleSelected(row.id)"
          />
          <button
            type="button"
            class="cw-row-main u-col u-gap-1 u-grow"
            :aria-current="selectedId === row.id && draft?.entityId === row.id ? 'true' : undefined"
            @click="openRow(row)"
          >
            <span class="u-flex u-gap-1" style="align-items: center; min-width: 0; flex-wrap: wrap">
              <span class="u-truncate" style="font-weight: 600; font-size: 0.9rem">{{ rowTitle(row) }}</span>
              <span
                v-if="isRowDirty(row)"
                class="dirty-dot"
                role="img"
                aria-label="Unsaved changes"
              />
              <Tag
                v-for="badge in rowBadgesFor(row)"
                :key="badge.label"
                :value="badge.label"
                :severity="badge.severity ?? 'secondary'"
              />
            </span>
            <span class="u-muted u-truncate" style="font-size: 0.78rem">{{ rowMetaText(row) }}</span>
          </button>
          <Button
            size="small"
            severity="secondary"
            text
            :aria-label="`Actions for ${rowTitle(row)}`"
            v-tooltip="'Row actions'"
            @click.stop="openRowMenu($event, row)"
          >
            <BarsIcon aria-hidden="true" />
          </Button>
        </div>
        <div :style="{ height: `${trailingSpacer}px` }" aria-hidden="true" />
      </div>
    </aside>

    <section class="cw-detail u-col u-grow" aria-label="Editor">
      <slot name="editor" :draft="draft" :selected-id="selectedId">
        <div class="u-col u-gap-2" style="align-items: flex-start; padding: 1rem 0">
          <p style="margin: 0"><strong>No selection</strong></p>
          <p class="u-muted" style="margin: 0">
            Select an item from the list or create a new one to edit it here.
          </p>
          <Button v-if="canCreate" :label="newLabel" size="small" @click="startCreate" />
        </div>
      </slot>
    </section>

    <Menu ref="rowMenuRef" :model="rowMenuItems" popup />

    <Dialog
      :visible="deleteTarget !== null"
      modal
      header="Delete item"
      :style="{ width: 'min(32rem, 92vw)' }"
      @update:visible="(value: boolean) => { if (!value) deleteTarget = null; }"
    >
      <div class="u-col u-gap-2">
        <p v-if="deleteTarget" style="margin: 0">{{ deleteMessage(deleteTarget) }}</p>
        <Message v-if="deleteError" severity="error" :closable="false" role="alert">
          {{ deleteError }}
        </Message>
      </div>
      <template #footer>
        <div class="u-flex u-gap-2" style="justify-content: flex-end; flex-wrap: wrap">
          <Button label="Cancel" severity="secondary" text :disabled="deleting" @click="deleteTarget = null" />
          <Button label="Delete" severity="danger" :loading="deleting" @click="confirmDelete" />
        </div>
      </template>
    </Dialog>

    <Dialog
      :visible="bulkConfirmAction !== null"
      modal
      header="Confirm bulk action"
      :style="{ width: 'min(32rem, 92vw)' }"
      @update:visible="(value: boolean) => { if (!value) bulkConfirmAction = null; }"
    >
      <p style="margin: 0">
        {{ bulkConfirmAction ? bulkConfirmAction.confirm?.(selection.length) : '' }}
      </p>
      <template #footer>
        <div class="u-flex u-gap-2" style="justify-content: flex-end; flex-wrap: wrap">
          <Button label="Cancel" severity="secondary" text @click="bulkConfirmAction = null" />
          <Button
            :label="bulkConfirmAction?.label ?? 'Confirm'"
            severity="danger"
            @click="confirmBulk"
          />
        </div>
      </template>
    </Dialog>

    <DirtyGuardDialog
      :visible="guard.open.value"
      :summaries="guard.summaries.value"
      :action-label="guard.actionLabel.value"
      :busy="guard.busy.value"
      :error="guard.error.value"
      @save="guard.saveAndContinue()"
      @discard="guard.discardAndContinue()"
      @stay="guard.stay()"
    />
  </div>
</template>

<style scoped>
.cw {
  display: grid;
  grid-template-columns: minmax(14rem, 20rem) minmax(0, 1fr);
  gap: 0.75rem;
  min-height: 0;
  height: 100%;
}
@media (max-width: 760px) {
  .cw {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(11rem, 38%) minmax(0, 1fr);
  }
}
.cw-list {
  min-height: 0;
  min-width: 0;
  border-right: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  padding-right: 0.75rem;
}
.cw-detail {
  min-height: 0;
  min-width: 0;
}
.cw-row {
  height: 56px;
  flex: 0 0 auto;
  align-items: center;
  padding: 0 0.25rem;
  border-bottom: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.16));
  box-sizing: border-box;
}
.cw-row--active {
  background: var(--p-highlight-background, rgba(127, 127, 127, 0.12));
}
.cw-row--new {
  border: 1px dashed var(--p-content-border-color, rgba(127, 127, 127, 0.35));
  border-radius: 6px;
  padding: 0 0.5rem;
}
.cw-row-main {
  background: transparent;
  border: none;
  padding: 0.25rem;
  text-align: left;
  color: inherit;
  cursor: pointer;
  font: inherit;
  min-width: 0;
  height: 100%;
  justify-content: center;
}
.cw-row-main:hover {
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.08));
  border-radius: 6px;
}
.cw-chip {
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.3));
  border-radius: 999px;
  background: transparent;
  color: inherit;
  padding: 0.1rem 0.55rem;
  font-size: 0.78rem;
  cursor: pointer;
}
.cw-chip--active {
  background: var(--p-highlight-background, rgba(127, 127, 127, 0.18));
  border-color: var(--p-primary-color, currentColor);
  font-weight: 600;
}
</style>
