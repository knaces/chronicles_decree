<script setup lang="ts">
// Lorebook entries pane (middle level of the 3-level lorebook editor):
// ListPane with search/enabled filter, per-item enable/disable CAS toggle,
// single + capped multi-select delete loop with progress/partial-retry summary,
// drag-grip complete-permutation reorder with book revision CAS + inline
// conflict recovery, and create with unique key/default spec. Selection stays
// guarded through the drafts leave prompt before switching away from an open
// entry draft.
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import LoreTrigger from '@/components/library/editors/LoreTrigger.vue';
import DragGrip from '@/components/container/DragGrip.vue';
import ListPane from '@/components/container/ListPane.vue';
import LorebookSize from '@/components/panels/LorebookSize.vue';
import LorebookCompressDialog from './LorebookCompressDialog.vue';
import CompressUnavailable from '@/components/panels/CompressUnavailable.vue';
import { placeBefore, useDragOrder } from '@/composables/use-drag-order';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import { icons } from '@/design/icons';
import GuidedAddButton from '@/components/guided/GuidedAddButton.vue';
import {
  CHAT_CONNECTION_ROLE,
  useDraftsStore,
  useGuidedStore,
  useLibraryStore,
  useManualCompression,
  sortEntryRecords,
  useSettingsStore,
} from '@/stores';
import type { BookSize, EntryRecord } from '@/contracts/wire.generated';
import {
  BULK_DELETE_CAP,
  buildEntryToggleBody,
  bulkDeleteCapMessage,
  defaultNewEntrySpec,
  entryDraftKey,
  entryLabel,
  entryPreview,
  filterEntries,
  isEntryEnabled,
  nextLorebookEntryPosition,
  uniqueEntryKey,
  buildEntryRelevanceBody,
  isEntryRelevance,
} from './lorebook-helpers';
import type { EntryEnabledFilter } from './lorebook-helpers';

const props = defineProps<{
  bookId: string;
  bookLabel: string;
  bookSize?: BookSize | null;
  entries: EntryRecord[];
  selectedEntryId: string | null;
  bookRevision: number;
  loading: boolean;
  reloading: boolean;
  loadError: string | null;
  reloadBook: () => Promise<number | null>;
  bulkDeleteCap?: number;
  /** Entries list fills its host pane. */
  fullWidth?: boolean;
}>();

const emit = defineEmits<{ select: [entryId: string | null] }>();

const library = useLibraryStore();
const guided = useGuidedStore();
const drafts = useDraftsStore();
const settings = useSettingsStore();

/** The library belongs to no chat; the connection new chats use stands in for one. */
const contextSize = computed(
  () => settings.connectionById(settings.chatConnectionFor(CHAT_CONNECTION_ROLE))?.context_size,
);

const search = ref('');
const enabledFilter = ref<EntryEnabledFilter>('all');
const checkedIds = ref<string[]>([]);
const togglingId = ref<string | null>(null);
const reordering = ref(false);
const creating = ref(false);
const retrying = ref(false);
const compressOpen = ref(false);
const manualCompression = useManualCompression();
const deleteProgress = ref<{ current: number; total: number } | null>(null);
const partialFailure = ref<{ ids: string[]; message: string } | null>(null);
const localError = ref<string | null>(null);
const lastReorder = ref<{ entryId: string; beforeId: string | null } | null>(null);
const lastToggle = ref<{ entryId: string; enabled: boolean } | null>(null);

const enabledFilterItems = [
  { label: 'All entries', value: 'all' },
  { label: 'Enabled', value: 'enabled' },
  { label: 'Disabled', value: 'disabled' },
];

type PendingDelete = { ids: string[]; mode: 'single' | 'bulk' };

const checkedCount = computed(() => checkedIds.value.length);
/** Hard cap per bulk-delete run (override only for tests/hosts). */
const deleteCap = computed(() => props.bulkDeleteCap ?? BULK_DELETE_CAP);
const overCap = computed(() => checkedCount.value > deleteCap.value);

const deletion = useConfirmDelete<PendingDelete>({
  doneMessage: 'Deleted',
  fallbackMessage: 'Failed to delete entry',
  precondition: (pending) =>
    pending.ids.length > deleteCap.value
      ? bulkDeleteCapMessage(deleteCap.value)
      : '',
  run: async (pending) => {
    if (pending.ids.length > deleteCap.value) return false;
    localError.value = null;
    partialFailure.value = null;
    library.clearError();
    const result = await runDeleteLoop(pending.ids);
    if (pending.mode === 'single') {
      if (result.failed.length > 0) {
        return { ok: false, error: result.message ?? 'Failed to delete entry' };
      }
      return true;
    }
    if (result.failed.length > 0) {
      partialFailure.value = {
        ids: result.failed,
        message: result.message ?? 'One or more entries could not be deleted.',
      };
      library.clearError();
    }
    return true;
  },
});
const {
  open: deleteConfirmOpen,
  payload: pendingDelete,
  busy: deleteBusy,
  error: deleteConfirmError,
  confirmDisabled: deleteDisabled,
  disabledReason: deleteDisabledReason,
  request: requestDeleteOpen,
  cancel: cancelDelete,
  onOpen: onDeleteOpen,
  confirm: confirmDelete,
} = deletion;
const deleting = computed<boolean>(() => deleteBusy.value || retrying.value);

/** How far "Also find by relevance" got over the selected entries. */
const relevanceProgress = ref<{ current: number; total: number } | null>(null);

const controlsLocked = computed(
  () =>
    relevanceProgress.value !== null ||
    reordering.value ||
    togglingId.value !== null ||
    deleting.value ||
    creating.value,
);

const visibleEntries = computed(() =>
  filterEntries(props.entries, search.value, enabledFilter.value),
);
const rowsForPane = computed<readonly EntryRecord[] | undefined>(() =>
  visibleEntries.value.length > 0 ? visibleEntries.value : undefined,
);
const summaryText = computed(
  () => `${visibleEntries.value.length} of ${props.entries.length} entries`,
);
const scrollResetKey = computed(
  () => `${props.bookId}:${search.value}:${enabledFilter.value}:${props.entries.length}`,
);
const conflict = computed(() => library.conflict);
const operationError = computed(() =>
  library.error && !library.conflict ? library.error.message : null,
);
const toasts = useOutcomeToasts({ failed: () => operationError.value });
const loadErrorMessage = computed(() => props.loadError);
const canRetryReorder = computed(
  () => conflict.value?.action === 'reorder' && lastReorder.value !== null,
);
const canRetryToggle = computed(
  () => conflict.value?.action === 'update' && lastToggle.value !== null,
);

const deleteConfirmTitle = computed(() =>
  pendingDelete.value?.mode === 'bulk' ? 'Delete entries' : 'Delete entry',
);
const deleteConfirmLabel = computed(() =>
  pendingDelete.value?.mode === 'bulk' ? 'Delete entries' : 'Delete',
);
const deleteConfirmMessage = computed(() => {
  const pending = pendingDelete.value;
  if (!pending) return '';
  if (pending.ids.length === 1) {
    const id = pending.ids[0]!;
    const entry = props.entries.find((candidate) => candidate.id === id);
    const label = entry ? entryLabel(entry) : id;
    return `Delete entry "${label}" from "${props.bookLabel}"? This cannot be undone.`;
  }
  return `Delete ${pending.ids.length} selected entries from "${props.bookLabel}"? This cannot be undone.`;
});
const deleteProgressText = computed(() =>
  deleteProgress.value
    ? `Deleting ${deleteProgress.value.current}/${deleteProgress.value.total}`
    : '',
);
const partialFailureDescription = computed(() =>
  partialFailure.value
    ? `${partialFailure.value.message} Failed entries: ${partialFailure.value.ids.join(', ')}`
    : '',
);

function asEntry(item: unknown): EntryRecord {
  return item as EntryRecord;
}

function rowKey(item: unknown): string {
  return asEntry(item).id;
}

function isSelected(entry: EntryRecord): boolean {
  return props.selectedEntryId === entry.id;
}

function isChecked(id: string): boolean {
  return checkedIds.value.includes(id);
}

function removeChecked(id: string): void {
  if (!checkedIds.value.includes(id)) return;
  checkedIds.value = checkedIds.value.filter((candidate) => candidate !== id);
}

function setChecked(id: string, value: unknown): void {
  if (controlsLocked.value) return;
  const next = value === true;
  const has = checkedIds.value.includes(id);
  if (next === has) return;
  checkedIds.value = next
    ? [...checkedIds.value, id]
    : checkedIds.value.filter((candidate) => candidate !== id);
  if (partialFailure.value) partialFailure.value = null;
  localError.value = null;
}

function setSearch(value: unknown): void {
  search.value = value === null || value === undefined ? '' : String(value);
}

function setEnabledFilter(value: unknown): void {
  const next = String(value ?? 'all');
  enabledFilter.value =
    next === 'enabled' || next === 'disabled' ? next : 'all';
}

function dismissError(): void {
  localError.value = null;
  deletion.clearError();
  library.clearError();
}

// --- Relevance on many entries at once --------------------------------------

function selectShown(): void {
  if (controlsLocked.value) return;
  checkedIds.value = [...new Set([...checkedIds.value, ...visibleEntries.value.map((entry) => entry.id)])];
}

function clearSelection(): void {
  checkedIds.value = [];
}

async function setRelevanceOnSelected(relevance: boolean): Promise<void> {
  if (controlsLocked.value || checkedIds.value.length === 0) return;
  if (!(await leaveCurrentDraft())) return;
  const ids = [...checkedIds.value];
  let changed = 0;
  let failed = 0;
  localError.value = null;
  library.clearError();
  try {
    for (const [index, id] of ids.entries()) {
      relevanceProgress.value = { current: index + 1, total: ids.length };
      const entry = props.entries.find((candidate) => candidate.id === id);
      if (!entry) continue;
      if (isEntryRelevance(entry) === relevance) {
        removeChecked(id);
        continue;
      }
      if (await library.updateLorebookEntry(props.bookId, id, buildEntryRelevanceBody(entry, relevance))) {
        changed += 1;
        removeChecked(id);
      } else {
        failed += 1;
      }
    }
  } finally {
    relevanceProgress.value = null;
  }
  const state = relevance ? 'on' : 'off';
  if (failed > 0) {
    localError.value = `Relevance was not switched ${state} on ${failed} of ${ids.length} entries. They are still selected.`;
    toasts.failed(localError.value);
  } else {
    toasts.done(`Relevance ${state}: ${changed} ${changed === 1 ? 'entry' : 'entries'} changed`);
  }
}

// --- Entry selection (draft-guarded) ---------------------------------------

async function leaveCurrentDraft(): Promise<boolean> {
  const id = props.selectedEntryId;
  if (!id) return true;
  const key = entryDraftKey(id);
  if (!drafts.drafts[key]) return true;
  const proceed = await drafts.requestLeave([key]);
  if (!proceed) return false;
  if (drafts.drafts[key]) {
    if (drafts.isDirty(key)) return false;
    return drafts.close(key);
  }
  return true;
}

async function selectEntry(entry: EntryRecord): Promise<void> {
  if (entry.id === props.selectedEntryId || controlsLocked.value) return;
  const proceed = await leaveCurrentDraft();
  if (!proceed) return;
  emit('select', entry.id);
}

// --- Compress whole book (advanced) -----------------------------------------

async function openCompress(): Promise<void> {
  if (controlsLocked.value) return;
  const proceed = await leaveCurrentDraft();
  if (!proceed) return;
  emit('select', null);
  compressOpen.value = true;
}

// --- Enable / disable ------------------------------------------------------

async function toggleEnabled(entry: EntryRecord, value: unknown): Promise<void> {
  const next = value === true;
  if (next === isEntryEnabled(entry) || controlsLocked.value) return;
  localError.value = null;
  togglingId.value = entry.id;
  lastToggle.value = { entryId: entry.id, enabled: next };
  library.clearError();
  try {
    const updated = await library.updateLorebookEntry(
      props.bookId,
      entry.id,
      buildEntryToggleBody(entry, next),
    );
    if (updated) lastToggle.value = null;
  } finally {
    togglingId.value = null;
  }
}

// --- Create entry ----------------------------------------------------------

async function createEntry(): Promise<void> {
  if (controlsLocked.value) return;
  const proceed = await leaveCurrentDraft();
  if (!proceed) return;
  localError.value = null;
  library.clearError();
  creating.value = true;
  try {
    const key = uniqueEntryKey(props.entries);
    const spec = defaultNewEntrySpec(key);
    const position = nextLorebookEntryPosition(props.entries);
    const created = await library.createLorebookEntry(props.bookId, {
      key,
      position,
      spec,
    });
    if (!created) {
      localError.value =
        library.conflict?.message ?? library.error?.message ?? 'Failed to create entry';
      return;
    }
    emit('select', created.id);
  } finally {
    creating.value = false;
  }
}

/** The AI drafts one entry; it joins the book once the user keeps it. */
function guidedAddEntry(): void {
  void guided.openGuidedLoreEntry({
    chatId: null,
    id: props.bookId,
    name: props.bookLabel,
    entries: props.entries.map((entry) => entry.key),
  });
}

// The kept draft opens like an entry added by hand.
watch(
  () => guided.landed,
  async (now) => {
    const book = now?.host.book;
    if (!now?.entryId || !book || book.chatId !== null || book.id !== props.bookId) return;
    guided.landed = null;
    if (await leaveCurrentDraft()) emit('select', now.entryId);
  },
);

// --- Reorder (complete permutation + book revision CAS) -------------------

async function moveEntry(
  entryId: string,
  beforeId: string | null,
  revisionOverride?: number,
): Promise<void> {
  if (controlsLocked.value) return;
  const entryIds = placeBefore(sortEntryRecords(props.entries).map((entry) => entry.id), entryId, beforeId);
  const expectedRevision = revisionOverride ?? props.bookRevision;
  if (!Number.isFinite(expectedRevision)) {
    localError.value = 'Lorebook revision is unavailable.';
    return;
  }
  localError.value = null;
  library.clearError();
  reordering.value = true;
  lastReorder.value = { entryId, beforeId };
  try {
    const updated = await library.reorderLorebookEntries(props.bookId, {
      expected_revision: expectedRevision,
      entry_ids: entryIds,
    });
    if (!updated) return;
    lastReorder.value = null;
    await props.reloadBook();
  } finally {
    reordering.value = false;
  }
}

async function reloadAfterConflict(): Promise<void> {
  if (props.reloading) return;
  const revision = await props.reloadBook();
  if (revision !== null) library.clearError();
}

async function retryReorder(): Promise<void> {
  const last = lastReorder.value;
  if (!last || props.reloading || reordering.value) return;
  const revision = await props.reloadBook();
  if (revision === null) return;
  await nextTick();
  if (!props.entries.some((entry) => entry.id === last.entryId)) return;
  await moveEntry(last.entryId, last.beforeId, revision);
}

const order = useDragOrder(() => visibleEntries.value.map((entry) => entry.id), moveEntry);

async function retryToggle(): Promise<void> {
  const last = lastToggle.value;
  if (!last || props.reloading || controlsLocked.value) return;
  const revision = await props.reloadBook();
  if (revision === null) return;
  await nextTick();
  const entry = props.entries.find((candidate) => candidate.id === last.entryId);
  if (!entry) return;
  await toggleEnabled(entry, last.enabled);
}

// --- Delete (single + capped bulk loop with partial retry) -----------------

function requestDeleteEntry(entry: EntryRecord): void {
  if (controlsLocked.value) return;
  localError.value = null;
  requestDeleteOpen({ ids: [entry.id], mode: 'single' });
}

function requestBulkDelete(): void {
  if (controlsLocked.value) return;
  if (checkedIds.value.length === 0) return;
  if (overCap.value) {
    localError.value = bulkDeleteCapMessage(deleteCap.value);
    return;
  }
  localError.value = null;
  requestDeleteOpen({ ids: [...checkedIds.value], mode: 'bulk' });
}

async function runDeleteLoop(
  ids: string[],
): Promise<{ succeeded: string[]; failed: string[]; message: string | null }> {
  const succeeded: string[] = [];
  const failed: string[] = [];
  let failureMessage: string | null = null;
  deleteProgress.value = { current: 0, total: ids.length };
  for (let index = 0; index < ids.length; index += 1) {
    const id = ids[index]!;
    deleteProgress.value = { current: index + 1, total: ids.length };
    const entry = props.entries.find((candidate) => candidate.id === id);
    if (!entry) {
      failed.push(id);
      failureMessage = failureMessage ?? 'Entry is no longer available';
      continue;
    }
    const ok = await library.deleteLorebookEntry(props.bookId, id, entry.revision);
    if (ok) {
      succeeded.push(id);
      removeChecked(id);
      if (props.selectedEntryId === id) {
        const key = entryDraftKey(id);
        drafts.discard(key);
        drafts.close(key, { discard: true });
        emit('select', null);
      }
    } else {
      failed.push(id);
      failureMessage =
        library.conflict?.message ??
        library.error?.message ??
        failureMessage ??
        'Failed to delete entry';
    }
  }
  deleteProgress.value = null;
  return { succeeded, failed, message: failureMessage };
}

async function retryFailedDeletes(): Promise<void> {
  const failure = partialFailure.value;
  if (!failure || deleting.value) return;
  retrying.value = true;
  deletion.clearError();
  localError.value = null;
  try {
    const revision = await props.reloadBook();
    if (revision === null) return;
    await nextTick();
    const result = await runDeleteLoop([...failure.ids]);
    if (result.failed.length === 0) {
      partialFailure.value = null;
    } else {
      partialFailure.value = {
        ids: result.failed,
        message: result.message ?? failure.message,
      };
    }
    library.clearError();
  } finally {
    retrying.value = false;
  }
}

function dismissPartialFailure(): void {
  if (deleting.value) return;
  partialFailure.value = null;
}

// --- Lifecycle -------------------------------------------------------------

onMounted(() => {
  void settings.init();
});

watch(
  () => props.bookId,
  () => {
    search.value = '';
    enabledFilter.value = 'all';
    checkedIds.value = [];
    togglingId.value = null;
    reordering.value = false;
    creating.value = false;
    retrying.value = false;
    compressOpen.value = false;
    deletion.reset();
    deleteProgress.value = null;
    partialFailure.value = null;
    localError.value = null;
    lastReorder.value = null;
    lastToggle.value = null;
    library.clearError();
  },
);

watch(
  () => props.entries,
  (entries) => {
    const known = new Set(entries.map((entry) => entry.id));
    const filtered = checkedIds.value.filter((id) => known.has(id));
    if (filtered.length !== checkedIds.value.length) checkedIds.value = filtered;
  },
);
</script>

<template>
  <div
    data-lorebook-entries
    :data-lorebook-book-id="bookId"
    class="flex h-full min-h-0 min-w-0 flex-col"
  >
    <ListPane
      data-lorebook-entries-list
      title="Entries"
      :rows="rowsForPane"
      :row-height="64"
      :row-key="rowKey"
      :scroll-reset-key="scrollResetKey"
      :full-width="fullWidth"
    >
      <template #actions>
        <UButton
          data-lorebook-entry-create
          :icon="icons.plus"
          label="New entry"
          size="sm"
          aria-label="Create lorebook entry"
          :loading="creating"
          :disabled="controlsLocked || loading"
          class="touch-target touch-square"
          @click="createEntry"
        />
        <GuidedAddButton
          data-lorebook-entry-guided
          :disabled="controlsLocked || loading"
          @click="guidedAddEntry"
        />
      </template>

      <template #search>
        <UInput
          data-lorebook-entry-search
          :model-value="search"
          type="search"
          placeholder="Search entries"
          aria-label="Search lorebook entries"
          class="w-full"
          :ui="{ base: 'touch-target' }"
          @update:model-value="setSearch"
        />
      </template>

      <template #filters>
        <div class="flex min-w-0 flex-col gap-2">
          <UAlert
            v-if="loadErrorMessage"
            data-lorebook-entries-load-error
            color="error"
            variant="subtle"
            :title="loadErrorMessage"
            role="alert"
          >
            <template #actions>
              <UButton
                data-lorebook-entries-load-retry
                label="Retry"
                size="xs"
                color="error"
                variant="outline"
                :loading="reloading"
                :disabled="reloading"
                @click="reloadAfterConflict"
               class="touch-target touch-square"/>
            </template>
          </UAlert>
          <UAlert
            v-if="localError"
            data-lorebook-entries-local-error
            color="error"
            variant="subtle"
            :title="localError"
            role="alert"
          >
            <template #actions>
              <UButton
                data-lorebook-entries-local-dismiss
                label="Dismiss"
                size="xs"
                color="neutral"
                variant="ghost"
                @click="dismissError"
               class="touch-target touch-square"/>
            </template>
          </UAlert>
          <UAlert
            v-if="operationError"
            data-lorebook-entries-error
            color="error"
            variant="subtle"
            :title="operationError"
            role="alert"
          >
            <template #actions>
              <UButton
                data-lorebook-entries-error-dismiss
                label="Dismiss"
                size="xs"
                color="neutral"
                variant="ghost"
                @click="dismissError"
               class="touch-target touch-square"/>
            </template>
          </UAlert>
          <UAlert
            v-if="conflict"
            data-lorebook-entries-conflict
            :data-lorebook-conflict-action="conflict.action"
            color="warning"
            variant="subtle"
            :title="conflict.message"
            role="alert"
          >
            <template #actions>
              <UButton
                data-lorebook-entries-conflict-reload
                label="Reload"
                size="xs"
                color="neutral"
                variant="outline"
                :loading="reloading"
                :disabled="reloading"
                @click="reloadAfterConflict"
               class="touch-target touch-square"/>
              <UButton
                v-if="canRetryReorder"
                data-lorebook-reorder-conflict-retry
                label="Retry reorder"
                size="xs"
                color="warning"
                variant="outline"
                :disabled="reloading || reordering"
                @click="retryReorder"
               class="touch-target touch-square"/>
              <UButton
                v-if="canRetryToggle"
                data-lorebook-toggle-conflict-retry
                label="Retry toggle"
                size="xs"
                color="warning"
                variant="outline"
                :disabled="reloading || controlsLocked"
                @click="retryToggle"
               class="touch-target touch-square"/>
            </template>
          </UAlert>
          <UAlert
            v-if="partialFailure"
            data-lorebook-delete-partial
            color="error"
            variant="subtle"
            title="Some entries could not be deleted"
            :description="partialFailureDescription"
            role="alert"
          >
            <template #actions>
              <UButton
                data-lorebook-delete-partial-retry
                label="Retry remaining"
                size="xs"
                color="error"
                variant="outline"
                :loading="deleting"
                :disabled="deleting"
                @click="retryFailedDeletes"
               class="touch-target touch-square"/>
              <UButton
                data-lorebook-delete-partial-dismiss
                label="Dismiss"
                size="xs"
                color="neutral"
                variant="ghost"
                :disabled="deleting"
                @click="dismissPartialFailure"
               class="touch-target touch-square"/>
            </template>
          </UAlert>

          <USelect
            data-lorebook-entry-filter
            :items="enabledFilterItems"
            :model-value="enabledFilter"
            aria-label="Filter entries by enabled state"
            title="Show only entries that are on or off"
            class="touch-target w-full"
            @update:model-value="setEnabledFilter"
          />

          <CompressUnavailable v-if="manualCompression.method === null" what="Compressing entries" />
          <UButton
            v-else
            data-lorebook-compress-open
            label="Compress all entries..."
            size="xs"
            color="neutral"
            variant="link"
            class="touch-target self-start px-0"
            :disabled="controlsLocked || loading || entries.length === 0"
            @click="openCompress"
          />

          <LorebookSize
            v-if="bookSize && bookSize.entries > 0"
            :size="bookSize"
            :context-size="contextSize"
          />

          <div v-if="entries.length > 0" class="flex flex-wrap items-center justify-between gap-2">
            <p
              v-if="visibleEntries.length !== entries.length"
              data-lorebook-entries-summary
              class="text-xs text-muted"
            >
              {{ summaryText }}
            </p>
            <UButton
              data-lorebook-select-shown
              :label="visibleEntries.length === entries.length ? 'Select all' : 'Select all shown'"
              size="xs"
              color="neutral"
              variant="link"
              class="touch-target px-0"
              :disabled="controlsLocked || visibleEntries.length === 0"
              @click="selectShown"
            />
            <div v-if="checkedCount > 0" class="flex w-full flex-wrap items-center gap-2">
              <span data-lorebook-selected-count class="text-xs text-muted">
                {{ checkedCount }} selected
              </span>
              <UButton
                data-lorebook-bulk-relevance-on
                label="Relevance on"
                title="Switch Also find by relevance on for the selected entries"
                size="xs"
                color="neutral"
                variant="outline"
                class="touch-target touch-square"
                :disabled="controlsLocked"
                @click="setRelevanceOnSelected(true)"
              />
              <UButton
                data-lorebook-bulk-relevance-off
                label="Relevance off"
                title="Switch Also find by relevance off for the selected entries"
                size="xs"
                color="neutral"
                variant="outline"
                class="touch-target touch-square"
                :disabled="controlsLocked"
                @click="setRelevanceOnSelected(false)"
              />
              <UButton
                data-lorebook-clear-selection
                label="Clear"
                size="xs"
                color="neutral"
                variant="ghost"
                class="touch-target touch-square"
                :disabled="controlsLocked"
                @click="clearSelection"
              />
              <UButton
                data-lorebook-bulk-delete
                label="Delete selected"
                size="xs"
                color="error"
                variant="outline"
                :disabled="controlsLocked || overCap"
                :loading="deleting && pendingDelete?.mode === 'bulk'"
                @click="requestBulkDelete"
               class="touch-target touch-square"/>
            </div>
          </div>
          <p
            v-if="overCap"
            data-lorebook-bulk-cap
            class="text-xs text-muted"
          >
            To delete: {{ bulkDeleteCapMessage(deleteCap) }}
          </p>
          <p
            v-if="relevanceProgress"
            data-lorebook-relevance-progress
            class="text-xs text-muted"
            aria-live="polite"
          >
            Switching {{ relevanceProgress.current }}/{{ relevanceProgress.total }}
          </p>
          <p
            v-if="deleteProgress"
            data-lorebook-delete-progress
            class="text-xs text-muted"
            aria-live="polite"
          >
            {{ deleteProgressText }}
          </p>
        </div>
      </template>

      <template #rows>
        <div
          v-if="loading && entries.length === 0"
          data-lorebook-entries-loading
          aria-busy="true"
          aria-live="polite"
          class="flex flex-col gap-2 p-1"
        >
          <USkeleton class="h-10 w-full" />
          <USkeleton class="h-10 w-full" />
        </div>
        <p
          v-else-if="!loadErrorMessage && entries.length === 0"
          data-lorebook-entries-empty
          class="p-2 text-sm text-muted"
        >
          No entries yet. Create an entry to start building this lorebook.
        </p>
        <p
          v-else-if="!loadErrorMessage && entries.length > 0 && visibleEntries.length === 0"
          data-lorebook-entries-filter-empty
          class="p-2 text-sm text-muted"
        >
          No entries match the current search or filter.
        </p>
        <div v-else data-lorebook-entries-idle />
      </template>

      <template #row="{ item }">
        <div
          data-lorebook-entry-row
          :data-lorebook-entry-id="asEntry(item).id"
          :data-lorebook-entry-selected="isSelected(asEntry(item)) ? 'true' : 'false'"
          class="flex h-full min-w-0 items-center gap-1"
          v-bind="order.item(asEntry(item).id)"
        >
          <DragGrip
            v-if="visibleEntries.length === entries.length"
            :order="order"
            :id="asEntry(item).id"
            :label="`entry ${entryLabel(asEntry(item))}`"
            :disabled="controlsLocked"
          />
          <UCheckbox
            :data-lorebook-entry-checkbox="asEntry(item).id"
            :model-value="isChecked(asEntry(item).id)"
            :disabled="controlsLocked"
            :aria-label="`Select entry ${entryLabel(asEntry(item))}`"
            class="touch-target shrink-0 px-0.5"
            @update:model-value="setChecked(asEntry(item).id, $event)"
          />
          <UButton
            :data-lorebook-entry-select="asEntry(item).id"
            :aria-selected="isSelected(asEntry(item)) ? 'true' : 'false'"
            :aria-label="`Edit entry ${entryLabel(asEntry(item))}`"
            :color="isSelected(asEntry(item)) ? 'primary' : 'neutral'"
            :variant="isSelected(asEntry(item)) ? 'soft' : 'ghost'"
            size="xs"
            block
            :disabled="controlsLocked"
            class="h-full touch-target min-w-0 flex-1 justify-start text-left"
            @click="selectEntry(asEntry(item))"
          >
            <span class="flex min-w-0 flex-col items-start gap-0.5">
              <span data-lorebook-entry-key class="max-w-full line-clamp-2 wrap-anywhere text-sm font-medium">
                {{ entryLabel(asEntry(item)) }}
              </span>
              <span
                v-if="entryPreview(asEntry(item))"
                class="max-w-full truncate text-xs text-muted"
              >
                {{ entryPreview(asEntry(item)) }}
              </span>
            </span>
          </UButton>
          <LoreTrigger :spec="asEntry(item).spec" />
          <USwitch
            :data-lorebook-entry-enabled="asEntry(item).id"
            :model-value="isEntryEnabled(asEntry(item))"
            :disabled="controlsLocked"
            :aria-label="`Enable entry ${entryLabel(asEntry(item))}`"
            class="touch-target shrink-0"
            @update:model-value="toggleEnabled(asEntry(item), $event)"
          />
          <UButton
            :data-lorebook-entry-delete="asEntry(item).id"
            :icon="icons.trash"
            :aria-label="`Delete entry ${entryLabel(asEntry(item))}`"
            :title="`Delete entry ${entryLabel(asEntry(item))}`"
            size="xs"
            color="error"
            variant="ghost"
            square
            :disabled="controlsLocked"
            @click="requestDeleteEntry(asEntry(item))"
           class="touch-target min-w-8"/>
        </div>
      </template>
    </ListPane>

    <LorebookCompressDialog
      v-if="compressOpen"
      :book-id="bookId"
      :entries="entries"
      @close="compressOpen = false"
    />

    <ConfirmDialog
      :open="deleteConfirmOpen"
      :title="deleteConfirmTitle"
      :message="deleteConfirmMessage"
      :confirm-label="deleteConfirmLabel"
      :busy="deleting"
      :error="deleteConfirmError"
      :confirm-disabled="deleteDisabled"
      :confirm-disabled-reason="deleteDisabledReason"
      destructive
      @update:open="onDeleteOpen"
      @confirm="confirmDelete"
      @cancel="cancelDelete"
    />
  </div>
</template>
