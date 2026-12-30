<script setup lang="ts">
// Per-kind Library collection list pane driven by one adapter registry:
// search/filter/sort (persisted per kind in the library store view state),
// virtualized selectable rows via ListPane's rows + scoped row slot, inline
// loading/error/empty/filter-empty states (the empty state offers Create and
// Import), and the Create action + shared create dialog. Selection/navigation routing is owned by LibraryView.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import UToggle from '@nuxt/ui/components/Toggle.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import CreatorsNotes from '@/components/container/CreatorsNotes.vue';
import DragGrip from '@/components/container/DragGrip.vue';
import ListPane from '@/components/container/ListPane.vue';
import { placeBefore, useDragOrder } from '@/composables/use-drag-order';
import { useListLoadState } from '@/composables/list-load-state';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue';
import GuidedAddButton from '@/components/guided/GuidedAddButton.vue';
import { libraryImportFlowTitle } from '@/surfaces/library-import';
import type { LibraryImportFlow } from '@/surfaces/library-import';
import { icons } from '@/design/icons';
import { openLibraryImport } from '@/surfaces/openers';
import EntityAvatar from '@/components/media/EntityAvatar.vue';
import { creatorsNotes } from '@/shared/entities';
import { imageKindForEntityKind } from '@/shared/entity-kinds';
import {
  useAvatarsStore,
  useCollectionsStore,
  useGuidedStore,
  useLibraryStore,
  useUiStateStore,
} from '@/stores';
import type { LibrarySort } from '@/stores';
import LibraryCreateDialog from './LibraryCreateDialog.vue';
import TagFilter from './TagFilter.vue';
import {
  LIBRARY_ADAPTERS,
  libraryEntitiesForKind,
  libraryEntityId,
  libraryKindImports,
  libraryListItems,
  sortQuickRepliesForReorder,
  tagsInUse,
} from './library-helpers';
import type { LibraryEntity, LibraryRouteKind } from './library-helpers';

const props = withDefaults(
  defineProps<{
    kind: LibraryRouteKind;
    selectedId: string | null;
    /** List fills its host pane. */
    fullWidth?: boolean;
    /** A record is open next to the list. */
    besideRecord?: boolean;
  }>(),
  { fullWidth: false, besideRecord: false },
);

/** Least width of one record as a card. */
const CARD_WIDTH = 360;

const emit = defineEmits<{
  showAll: [];
  select: [id: string];
}>();

const collections = useCollectionsStore();
const uiState = useUiStateStore();
const library = useLibraryStore();

// Reka Select forbids an empty-string item value; map "all" through a sentinel.
const FILTER_ALL_VALUE = '__all__';

const guided = useGuidedStore();
/** Kinds the AI can draft from a description. */
const GUIDED_KINDS: Partial<Record<LibraryRouteKind, string>> = {
  universes: 'universe',
  characters: 'character',
  lorebooks: 'lorebook',
};
const guidedKind = computed(() => GUIDED_KINDS[props.kind] ?? '');

const MORE_FLOWS: Record<LibraryRouteKind, readonly LibraryImportFlow[]> = {
  universes: ['export', 'templates', 'sillytavern'],
  characters: ['export', 'templates'],
  lorebooks: ['export', 'templates', 'sillytavern'],
  promptbook: ['export'],
  'quick-replies': ['export'],
};
const moreItems = computed<DropdownMenuItem[]>(() =>
  MORE_FLOWS[props.kind].map((flow) => ({
    label: libraryImportFlowTitle(flow),
    onSelect: () =>
      openLibraryImport(
        flow,
        flow === 'export'
          ? {
              entityKind: adapter.value.entityKind,
              ...(props.selectedId ? { entityId: props.selectedId } : {}),
            }
          : undefined,
      ),
  })),
);

const createOpen = ref(false);
const reorderingQuickReplies = ref(false);
const reorderError = ref<string | null>(null);
useOutcomeToasts({ failed: () => reorderError.value });

const adapter = computed(() => LIBRARY_ADAPTERS[props.kind]);
const avatars = useAvatarsStore();
/** Universes and characters have pictures. */
const imageKind = computed(() => imageKindForEntityKind(adapter.value.entityKind));
const collectionKind = computed(() => adapter.value.collectionKind);
const view = computed(() => library.viewFor(props.kind));
const entities = computed(() => libraryEntitiesForKind(props.kind, collections));
const duplicating = ref(false);
const selectedShown = computed(() =>
  entities.value.some((entity) => libraryEntityId(entity) === props.selectedId),
);

async function duplicateSelected(): Promise<void> {
  const id = props.selectedId;
  if (!id || duplicating.value) return;
  duplicating.value = true;
  try {
    const copy = await collections.duplicate(collectionKind.value, id);
    if (copy) emit('select', copy);
  } finally {
    duplicating.value = false;
  }
}

// Quick replies have no favorite mark.
const canFavorite = computed(() => adapter.value.entityKind !== 'quick_reply');
const favorites = computed(() => collections.favoriteIds(collectionKind.value));

function isFavorite(item: unknown): boolean {
  return favorites.value.has(rowEntityId(item));
}

function toggleFavorite(item: unknown): void {
  void collections.setFavorite(collectionKind.value, rowEntityId(item), !isFavorite(item));
}
const listItems = computed(() =>
  libraryListItems(props.kind, entities.value, {
    search: view.value.search,
    filter: view.value.filter,
    tags: view.value.tags,
    tagMenu: uiState.prefs.tagMenu,
    favoritesOnly: canFavorite.value && view.value.favoritesOnly,
    sort: view.value.sort,
    favorites: favorites.value,
  }),
);

const loading = computed(() => collections.loading[collectionKind.value]);
const loadError = computed(() => collections.errors[collectionKind.value]?.message ?? null);

const total = computed(() => entities.value.length);
const shown = computed(() => listItems.value.length);
const { initialLoading: loadingFirst, refreshing } = useListLoadState({
  loaded: () => collections.loaded[collectionKind.value] === true,
  loading: () => loading.value,
  error: () => loadError.value,
  count: () => total.value,
});

const rowsForPane = computed<readonly LibraryEntity[] | undefined>(() =>
  listItems.value.length > 0 ? listItems.value : undefined,
);

const scrollResetKey = computed(
  () => JSON.stringify([props.kind, { ...view.value, selectedId: null, selectedEntryId: null }]),
);

const allTags = computed(() => tagsInUse(entities.value, uiState.prefs.tagMenu));

function clearFilters(): void {
  library.setSearch(props.kind, '');
  library.setFilter(props.kind, '');
  library.setTags(props.kind, []);
  library.setFavoritesOnly(props.kind, false);
}

const sortItems = computed(() => [
  ...adapter.value.sortOptions.map((option) => ({ label: option.label, value: option.value })),
  ...(canFavorite.value ? [{ label: 'Favorites first', value: 'favorite' }] : []),
]);
const filterItems = computed(() => {
  const options = adapter.value.filterOptions(entities.value);
  const current = view.value.filter;
  if (current && !options.some((option) => option.value === current)) {
    options.unshift({ label: current, value: current });
  }
  if (options.length === 0) return [];
  return [{ label: 'All', value: FILTER_ALL_VALUE }, ...options];
});
const filterModel = computed(() => view.value.filter || FILTER_ALL_VALUE);

const summaryText = computed(() => {
  if (shown.value === total.value) return adapter.value.countText(total.value);
  return `Showing ${shown.value} of ${total.value}`;
});
const createLabel = computed(() => `New ${adapter.value.singularLabel}`);

watch(
  collectionKind,
  (kind) => {
    if (!collections.loaded[kind] && !collections.loading[kind]) {
      void collections.ensureLoaded(kind);
    }
  },
  { immediate: true },
);

function asEntity(item: unknown): LibraryEntity {
  return item as LibraryEntity;
}

function rowEntityId(item: unknown): string {
  return libraryEntityId(asEntity(item));
}

function rowSelected(item: unknown): boolean {
  return props.selectedId === rowEntityId(item);
}

function rowKey(item: unknown): string {
  return rowEntityId(item);
}

function onSearch(value: unknown): void {
  library.setSearch(props.kind, value === null || value === undefined ? '' : String(value));
}

function onSort(value: unknown): void {
  library.setSort(props.kind, String(value) as LibrarySort);
}

function onFilter(value: unknown): void {
  if (value === null || value === undefined || value === FILTER_ALL_VALUE) {
    library.setFilter(props.kind, '');
    return;
  }
  library.setFilter(props.kind, String(value));
}

function retry(): void {
  const kind = collectionKind.value;
  collections.clearError(kind);
  void collections.refresh(kind);
}

function onCreated(entity: LibraryEntity): void {
  emit('select', libraryEntityId(entity));
}

const isQuickReplyList = computed(() => adapter.value.entityKind === 'quick_reply');
/** Dragging means something only while the list shows the whole order. */
const orderShown = computed(
  () => isQuickReplyList.value && view.value.sort === 'position' && shown.value === total.value,
);
const order = useDragOrder(() => listItems.value.map(libraryEntityId), moveQuickReply);

async function moveQuickReply(id: string, beforeId: string | null): Promise<void> {
  if (reorderingQuickReplies.value) return;
  const ids = placeBefore(sortQuickRepliesForReorder(collections.quickReplies).map((reply) => reply.id), id, beforeId);
  reorderError.value = null;
  library.clearError();
  reorderingQuickReplies.value = true;
  try {
    const entries = await library.reorderQuickReplies({ ids });
    if (!entries) {
      reorderError.value =
        library.conflict?.message ??
        library.error?.message ??
        'Failed to reorder quick replies';
      library.clearError();
    }
  } finally {
    reorderingQuickReplies.value = false;
  }
}
</script>

<template>
  <ListPane
    data-library-list
    :data-library-kind="adapter.entityKind"
    :title="adapter.pluralLabel"
    :rows="rowsForPane"
    :row-height="64"
    :row-key="rowKey"
    :scroll-reset-key="scrollResetKey"
    :column-width="CARD_WIDTH"
    :current-key="selectedId"
    :full-width="fullWidth"
    :narrow-title="false"
  >
    <template #actions>
      <UButton
        v-if="besideRecord"
        data-library-show-all
        :icon="icons.grid"
        color="neutral"
        variant="soft"
        size="sm"
        square
        class="touch-target touch-square"
        title="Back to the whole list"
        aria-label="Back to the whole list"
        @click="emit('showAll')"
      />
      <UButton
        v-if="selectedShown"
        data-library-duplicate
        :icon="icons.copy"
        square
        title="Duplicate"
        size="sm"
        color="neutral"
        variant="outline"
        class="touch-target touch-square"
        :aria-label="`Duplicate selected ${adapter.singularLabel}`"
        :loading="duplicating"
        @click="duplicateSelected"
      />
    </template>

    <template #search>
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <UButton
          data-library-create
          :icon="icons.plus"
          :aria-label="createLabel"
          size="sm"
          class="touch-target"
          @click="createOpen = true"
        >New<span class="-ms-0.5 max-md:hidden">{{ adapter.singularLabel }}</span></UButton>
        <GuidedAddButton
          v-if="guidedKind"
          data-library-guided-add
          @click="guided.openGuidedNew(guidedKind)"
        />
        <UButton
          v-if="libraryKindImports(kind)"
          data-library-import-open
          :icon="icons.upload"
          label="Import"
          size="sm"
          color="neutral"
          variant="outline"
          class="touch-target"
          @click="openLibraryImport('import')"
        />
        <UDropdownMenu v-if="moreItems.length > 0" :items="moreItems">
          <UButton
            data-library-overflow-trigger
            :icon="icons.ellipsis"
            color="neutral"
            variant="ghost"
            size="sm"
            square
            class="touch-target touch-square"
            title="Export, templates and other imports"
            aria-label="Export, templates and other imports"
          />
        </UDropdownMenu>
        <UInput
          data-library-search
          :model-value="view.search"
          type="search"
          :icon="icons.search"
          placeholder="Search"
          title="Searches name, tag and text"
          aria-label="Search library records"
          class="min-w-0 max-w-md flex-1 basis-48"
          :ui="{ base: 'touch-target' }"
          @update:model-value="onSearch"
        />
        <UToggle
          v-if="canFavorite"
          data-library-favorites-only
          :model-value="view.favoritesOnly"
          :icon="icons.star"
          label="Favorites"
          title="Show only favorites"
          variant="outline"
          active-color="warning"
          class="touch-target"
          :ui="{ label: 'max-md:sr-only' }"
          @update:model-value="library.setFavoritesOnly(kind, $event === true)"
        />
        <USelect
          data-library-sort
          :items="sortItems"
          :model-value="view.sort"
          aria-label="Sort by"
          title="Sort the list"
          class="touch-target min-w-0 max-w-48 flex-1 basis-32"
          @update:model-value="onSort"
        />
        <USelect
          v-if="filterItems.length > 0"
          data-library-filter
          :items="filterItems"
          :model-value="filterModel"
          aria-label="Filter"
          title="Show only some of the list"
          class="touch-target min-w-0 max-w-48 flex-1 basis-32"
          @update:model-value="onFilter"
        />
        <TagFilter
          :tags="allTags"
          :model-value="view.tags"
          @update:model-value="library.setTags(kind, $event)"
        />
        <p data-library-summary class="m-0 text-xs text-muted">{{ summaryText }}</p>
        <p v-if="refreshing" data-library-refreshing class="m-0 text-xs text-muted" aria-live="polite">
          Refreshing...
        </p>
      </div>
    </template>

    <template v-if="loadError || reorderError" #filters>
      <div class="flex min-w-0 flex-col gap-2">
        <UAlert
          v-if="loadError"
          data-library-error
          color="error"
          variant="subtle"
          :title="loadError"
          role="alert"
        >
          <template #actions>
            <UButton
              data-library-error-retry
              label="Retry"
              size="xs"
              color="error"
              variant="outline"
              @click="retry"
             class="touch-target touch-square"/>
          </template>
        </UAlert>
        <UAlert
          v-if="reorderError"
          data-library-reorder-error
          color="error"
          variant="subtle"
          :title="reorderError"
          role="alert"
        >
          <template #actions>
            <UButton
              data-library-reorder-error-dismiss
              label="Dismiss"
              size="xs"
              color="neutral"
              variant="ghost"
              @click="reorderError = null"
             class="touch-target touch-square"/>
          </template>
        </UAlert>
      </div>
    </template>

    <template #rows>
      <div
        v-if="loadingFirst"
        data-library-loading
        aria-busy="true"
        aria-live="polite"
        class="flex flex-col gap-2 p-1"
      >
        <USkeleton class="h-10 w-full" />
        <USkeleton class="h-10 w-full" />
        <USkeleton class="h-10 w-full" />
      </div>
      <div
        v-else-if="!loadError && total === 0"
        data-library-empty
        class="flex flex-col items-start gap-2 p-2"
      >
        <p class="text-sm text-muted">No {{ adapter.countText(0).slice(2) }} yet.</p>
      </div>
      <div
        v-else-if="!loadError && total > 0 && shown === 0"
        data-library-filter-empty
        class="flex flex-col items-start gap-2 p-2"
      >
        <p class="m-0 text-sm text-muted">
          No {{ adapter.countText(0).slice(2) }} match the current search or filters.
        </p>
        <UButton
          data-library-clear-filters
          label="Clear search and filters"
          size="xs"
          color="neutral"
          variant="outline"
          class="touch-target"
          @click="clearFilters"
        />
      </div>
      <div v-else data-library-list-idle />
    </template>

    <template #row="{ item }">
      <div class="flex h-full min-w-0 items-center gap-1" v-bind="orderShown ? order.item(rowEntityId(item)) : {}">
        <DragGrip
          v-if="orderShown"
          :order="order"
          :id="rowEntityId(item)"
          :label="adapter.label(asEntity(item))"
          :disabled="reorderingQuickReplies"
        />
        <UButton
          :data-library-row="rowEntityId(item)"
          :data-library-kind="adapter.entityKind"
          :data-library-selected="rowSelected(item) ? 'true' : 'false'"
          :data-library-row-id="rowEntityId(item)"
          :aria-selected="rowSelected(item) ? 'true' : 'false'"
          :aria-label="adapter.rowAccessibleLabel(asEntity(item))"
          :aria-description="creatorsNotes(asEntity(item)) || undefined"
          :color="rowSelected(item) ? 'primary' : 'neutral'"
          :variant="rowSelected(item) ? 'soft' : 'ghost'"
          block
          size="sm"
          class="h-full touch-target min-w-0 flex-1 justify-start text-left"
          @click="emit('select', rowEntityId(item))"
        >
          <EntityAvatar
            v-if="imageKind"
            :src="avatars.urlFor(imageKind, rowEntityId(item))"
            :name="adapter.label(asEntity(item))"
            class="size-11"
          />
          <span class="flex min-w-0 flex-col items-start gap-0.5">
            <span data-library-row-label class="max-w-full line-clamp-2 wrap-anywhere text-sm font-medium">
              {{ adapter.label(asEntity(item)) }}
            </span>
            <span
              v-if="adapter.metaText(asEntity(item))"
              class="max-w-full line-clamp-2 wrap-anywhere text-xs text-muted max-md:line-clamp-1"
            >
              {{ adapter.metaText(asEntity(item)) }}
            </span>
            <CreatorsNotes class="text-xs text-muted" :text="creatorsNotes(asEntity(item))" />
          </span>
        </UButton>
        <UButton
          v-if="canFavorite"
          :data-library-favorite="rowEntityId(item)"
          :icon="icons.star"
          :aria-label="`${isFavorite(item) ? 'Remove from' : 'Add to'} favorites: ${adapter.label(asEntity(item))}`"
          :title="`${isFavorite(item) ? 'Remove from' : 'Add to'} favorites: ${adapter.label(asEntity(item))}`"
          :aria-pressed="isFavorite(item) ? 'true' : 'false'"
          :color="isFavorite(item) ? 'warning' : 'neutral'"
          :variant="isFavorite(item) ? 'soft' : 'ghost'"
          size="xs"
          square
          class="touch-target touch-square justify-center"
          @click.stop="toggleFavorite(item)"
        />
      </div>
    </template>
  </ListPane>

  <LibraryCreateDialog v-model:open="createOpen" :kind="kind" @created="onCreated" />
</template>
