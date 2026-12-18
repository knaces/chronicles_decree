<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { onBeforeRouteLeave, useRouter } from 'vue-router';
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
  Splitter,
  SplitterPanel,
  Tag,
  ToggleSwitch,
} from 'openvue';
import {
  MAX_BULK,
  useCollectionsStore,
  useLorebookStore,
} from '@/stores';
import type {
  CollectionEntity,
  LorebookBulkAction,
  LorebookBulkResult,
  UiError,
} from '@/stores';
import type { Book, EntryRecord } from '@/contracts/wire.generated';
import {
  fieldDomId,
  formatJson,
  formatTagList,
  isPlainObject,
  parseTagList,
  selectionSummary,
} from '../collections/collection-helpers';
import type {
  RowBadge,
  RowMenuItem,
  ValidationIssue,
} from '../collections/collection-helpers';
import CollectionEditorShell from '../collections/CollectionEditorShell.vue';
import ExportResultDialog from '../collections/ExportResultDialog.vue';
import BundleImportExportDialog from '../collections/BundleImportExportDialog.vue';
import LoreEntrySpecEditor from './LoreEntrySpecEditor.vue';
import { useLorebookEntryDraft } from './useLorebookEntryDraft';
import {
  POSITION_HELP,
  bookHomeLabel,
  conditionSummary,
  effectiveRecursionOnly,
  entryHeading,
  entrySpec,
  entryTitle,
  nextEntryPosition,
  numberText,
  priorityValue,
  surfacesSummary,
  validateLoreEntryDraft,
} from './lorebook-helpers';

// Lorebook 3-pane workspace over the real server contract: profile user books
// (lorebook.Book, home=user) via the collections store, entries (EntryRecord
// { key, position, spec }) via useLorebookStore (cached per book, revision CAS,
// per-item bulk enable/disable/delete loops), and a structured per-entry spec
// editor. Bundles import/export through the shared server bundle dialog.

const collections = useCollectionsStore();
const lorebook = useLorebookStore();
const draftCtl = useLorebookEntryDraft();
const router = useRouter();

// --- Books ------------------------------------------------------------------

const selectedBookId = ref<string | null>(null);
const bookSearch = ref('');
const bookSort = ref<'name' | 'name-desc' | 'updated'>('name');
const bookDialogOpen = ref(false);
const bookDialogMode = ref<'create' | 'edit'>('create');
const editingBookId = ref<string | null>(null);
const bookForm = reactive<{ name: string; tagsText: string }>({ name: '', tagsText: '' });
const bookFormError = ref<string | null>(null);
const bookSaving = ref(false);
const bookNotice = ref('');
const bookNoticeError = ref<string | null>(null);
const bundleOpen = ref(false);

const booksAll = computed<Book[]>(() => collections.listFor('lorebooks') as unknown as Book[]);
const booksLoading = computed(() => collections.workspace('lorebooks').loading);
const booksError = computed<UiError | null>(() => collections.workspace('lorebooks').error);

function bookTitle(book: Book): string {
  return book.display_name || book.name || book.id;
}

function entryCountLabel(book: Book): string {
  if (Object.prototype.hasOwnProperty.call(lorebook.entriesByBook, book.id)) {
    const count = lorebook.getEntries(book.id).length;
    return `${count} entr${count === 1 ? 'y' : 'ies'}`;
  }
  return 'entries not loaded';
}

const filteredBooks = computed<Book[]>(() => {
  const needle = bookSearch.value.trim().toLowerCase();
  let list = booksAll.value.filter((book) => {
    if (!needle) return true;
    const haystack = [book.name, book.display_name, book.id, ...(Array.isArray(book.tags) ? book.tags : [])]
      .filter((part): part is string => typeof part === 'string')
      .join(' ')
      .toLowerCase();
    return haystack.includes(needle);
  });
  if (bookSort.value === 'name') {
    list = [...list].sort((a, b) => bookTitle(a).localeCompare(bookTitle(b)));
  } else if (bookSort.value === 'name-desc') {
    list = [...list].sort((a, b) => bookTitle(b).localeCompare(bookTitle(a)));
  } else {
    list = [...list].sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0));
  }
  return list;
});

const selectedBook = computed<Book | null>(
  () => booksAll.value.find((book) => book.id === selectedBookId.value) ?? null,
);

const selectedBookEntity = computed<CollectionEntity | null>(() =>
  selectedBook.value
    ? ({ ...(selectedBook.value as unknown as Record<string, unknown>), id: selectedBook.value.id } as unknown as CollectionEntity)
    : null,
);

function openCreateBook(): void {
  bookForm.name = '';
  bookForm.tagsText = '';
  bookDialogMode.value = 'create';
  editingBookId.value = null;
  bookFormError.value = null;
  bookDialogOpen.value = true;
}

function openRenameBook(book: Book): void {
  bookForm.name = book.display_name || book.name || '';
  bookForm.tagsText = formatTagList(book.tags);
  bookDialogMode.value = 'edit';
  editingBookId.value = book.id;
  bookFormError.value = null;
  bookDialogOpen.value = true;
}

async function submitBook(): Promise<void> {
  if (bookSaving.value) return;
  bookFormError.value = null;
  const name = bookForm.name.trim();
  if (name.length === 0) {
    bookFormError.value = 'Name is required';
    return;
  }
  bookSaving.value = true;
  try {
    const payload: Record<string, unknown> = {
      name,
      tags: parseTagList(bookForm.tagsText),
    };
    if (bookDialogMode.value === 'create') {
      if (collections.isDirty('lorebooks')) collections.discard('lorebooks');
      collections.startCreate('lorebooks', payload);
      const result = await collections.save('lorebooks');
      if (!result.ok) {
        bookFormError.value = result.error?.message ?? result.reason ?? 'Create failed';
        collections.discard('lorebooks');
        return;
      }
      const createdId = result.value?.id ?? null;
      collections.discard('lorebooks');
      collections.clearError('lorebooks');
      await collections.refresh('lorebooks');
      bookDialogOpen.value = false;
      if (createdId) requestBookSwitch(createdId);
    } else {
      const id = editingBookId.value;
      if (!id) return;
      if (!collections.beginEdit('lorebooks', id)) {
        bookFormError.value = collections.workspace('lorebooks').error?.message ?? 'Book not found';
        return;
      }
      collections.editDraft('lorebooks', payload);
      const result = await collections.save('lorebooks');
      if (!result.ok) {
        bookFormError.value = result.error?.message ?? result.reason ?? 'Save failed';
        collections.discard('lorebooks');
        return;
      }
      collections.discard('lorebooks');
      collections.clearError('lorebooks');
      await collections.refresh('lorebooks');
      bookDialogOpen.value = false;
    }
  } finally {
    bookSaving.value = false;
  }
}

// --- Book export / delete ---------------------------------------------------

const exportOpen = ref(false);
const exportTitle = ref('Export');
const exportText = ref('');
const exportFilename = ref('export.json');
const exportNote = ref('');

async function exportBook(book: Book): Promise<void> {
  bookNotice.value = '';
  bookNoticeError.value = null;
  const result = await collections.exportEntity('lorebooks', book.id);
  if (result == null) {
    bookNoticeError.value = collections.workspace('lorebooks').error?.message ?? 'Export failed';
    return;
  }
  collections.clearError('lorebooks');
  exportText.value = formatJson(result);
  exportTitle.value = `Export lorebook: ${bookTitle(book)}`;
  exportFilename.value = `lorebook-${book.id}.json`;
  exportNote.value = 'Exported by the server bundle manager.';
  exportOpen.value = true;
}

const bookDeleteTarget = ref<Book | null>(null);
const bookDeleteError = ref<string | null>(null);
const bookDeleting = ref(false);

function openDeleteBook(book: Book): void {
  bookDeleteError.value = null;
  bookDeleteTarget.value = book;
}

async function confirmDeleteBook(): Promise<void> {
  const target = bookDeleteTarget.value;
  if (!target || bookDeleting.value) return;
  bookDeleting.value = true;
  bookDeleteError.value = null;
  const result = await collections.deleteEntity('lorebooks', target.id);
  bookDeleting.value = false;
  if (!result.ok) {
    bookDeleteError.value = result.error?.message ?? result.reason ?? 'Delete failed';
    return;
  }
  bookDeleteTarget.value = null;
  const next =
    filteredBooks.value.find((book) => book.id !== target.id) ??
    booksAll.value.find((book) => book.id !== target.id);
  if (selectedBookId.value === target.id) {
    if (next) requestBookSwitch(next.id);
    else applyBookSwitch(null);
  }
}

// --- Book switch guard ------------------------------------------------------

const entryGuardOpen = ref(false);
const entryGuardLabel = ref('Switching item');
const entryGuardError = ref<string | null>(null);
const entryGuardBusy = ref(false);
let entryGuardPending: (() => void | Promise<void>) | null = null;

function entryDraftDirty(): boolean {
  return Boolean(draftCtl.draft.value?.dirty);
}

function runOrGuard(action: () => void | Promise<void>, label: string): void {
  if (!entryDraftDirty()) {
    void action();
    return;
  }
  entryGuardPending = action;
  entryGuardLabel.value = label;
  entryGuardError.value = null;
  entryGuardOpen.value = true;
}

async function guardSaveAndContinue(): Promise<void> {
  if (entryGuardBusy.value) return;
  entryGuardBusy.value = true;
  entryGuardError.value = null;
  const bookId = selectedBookId.value;
  if (!bookId) {
    entryGuardBusy.value = false;
    entryGuardError.value = 'No lorebook selected';
    return;
  }
  const result = await draftCtl.save(bookId);
  entryGuardBusy.value = false;
  if (!result.ok) {
    entryGuardError.value =
      result.error?.message ??
      draftCtl.draft.value?.error?.message ??
      result.reason ??
      'Save failed';
    return;
  }
  const action = entryGuardPending;
  entryGuardPending = null;
  entryGuardOpen.value = false;
  if (action) await action();
}

function guardDiscardAndContinue(): void {
  if (entryGuardBusy.value) return;
  draftCtl.discard();
  const action = entryGuardPending;
  entryGuardPending = null;
  entryGuardOpen.value = false;
  entryGuardError.value = null;
  if (action) void action();
}

function guardStay(): void {
  entryGuardPending = null;
  entryGuardOpen.value = false;
  entryGuardError.value = null;
}

function applyBookSwitch(id: string | null): void {
  draftCtl.discard();
  lorebook.clearBulkProgress();
  entrySelection.value = [];
  entrySearch.value = '';
  entryFilter.value = 'all';
  entrySort.value = 'default';
  entryBulkResult.value = null;
  entryCommandError.value = null;
  selectedEntryId.value = null;
  bookNotice.value = '';
  bookNoticeError.value = null;
  selectedBookId.value = id;
  if (id) void lorebook.loadEntries(id);
}

function requestBookSwitch(id: string): void {
  if (id === selectedBookId.value) return;
  runOrGuard(() => applyBookSwitch(id), 'Switching lorebook');
}

const bookMenuRef = ref<InstanceType<typeof Menu> | null>(null);
const bookMenuItems = ref<RowMenuItem[]>([]);

function openBookMenu(event: Event, book: Book): void {
  bookMenuItems.value = [
    { label: 'Rename', command: () => openRenameBook(book) },
    { label: 'Export JSON', command: () => void exportBook(book) },
    { label: '', separator: true },
    { label: 'Delete', command: () => openDeleteBook(book) },
  ];
  bookMenuRef.value?.toggle(event);
}

// --- Entries list -----------------------------------------------------------

const entrySearch = ref('');
const entryFilter = ref<'all' | 'enabled' | 'disabled'>('all');
const entrySort = ref<'default' | 'key' | 'priority'>('default');
const selectedEntryId = ref<string | null>(null);
const entrySelection = ref<string[]>([]);
const entryBulkResult = ref<LorebookBulkResult | null>(null);
const entryBulkDeleteOpen = ref(false);
const entryCommandError = ref<UiError | null>(null);

const entriesAll = computed<EntryRecord[]>(() =>
  selectedBookId.value ? lorebook.getEntries(selectedBookId.value) : [],
);
const entriesLoading = computed(() =>
  Boolean(selectedBookId.value && lorebook.loading[selectedBookId.value]),
);
const entriesStoreError = computed<UiError | null>(() =>
  selectedBookId.value ? lorebook.errors[selectedBookId.value] ?? null : null,
);
const entryBulkProgress = computed(() => {
  const progress = lorebook.bulkProgress;
  if (!progress || progress.bookId !== selectedBookId.value) return null;
  return progress;
});

function enumValue(entry: EntryRecord): string {
  return entry.spec === undefined ? '' : JSON.stringify(entry.spec);
}

function entrySpecSafe(entry: EntryRecord): Record<string, unknown> {
  return entrySpec(entry);
}

const entriesFiltered = computed<EntryRecord[]>(() => {
  const needle = entrySearch.value.trim().toLowerCase();
  let list = entriesAll.value;
  if (needle) {
    list = list.filter((entry) => {
      const spec = entrySpecSafe(entry);
      const haystack = [
        entry.key,
        typeof spec.description === 'string' ? spec.description : '',
        surfacesSummary(spec.surfaces),
        enumValue(entry),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(needle);
    });
  }
  if (entryFilter.value === 'enabled') list = list.filter((entry) => entrySpecSafe(entry).enabled !== false);
  else if (entryFilter.value === 'disabled') list = list.filter((entry) => entrySpecSafe(entry).enabled === false);
  if (entrySort.value === 'key') {
    list = [...list].sort((a, b) => a.key.localeCompare(b.key));
  } else if (entrySort.value === 'priority') {
    // Server prompt ordering: lower priority number runs earlier.
    list = [...list].sort((a, b) => priorityValue(entrySpecSafe(a)) - priorityValue(entrySpecSafe(b)));
  }
  return list;
});

const entrySelectionInfo = computed(() => selectionSummary(entrySelection.value, entriesFiltered.value));
const creatingEntry = computed(
  () => Boolean(draftCtl.draft.value && draftCtl.draft.value.entityId === null),
);

watch(
  () => entriesAll.value.map((entry) => entry.id).join(','),
  () => {
    const ids = new Set(entriesAll.value.map((entry) => entry.id));
    const next = entrySelection.value.filter((id) => ids.has(id));
    if (next.length !== entrySelection.value.length) entrySelection.value = next;
  },
);

function isEntrySelected(id: string): boolean {
  return entrySelection.value.includes(id);
}

function toggleEntrySelected(id: string): void {
  if (entrySelection.value.includes(id)) {
    entrySelection.value = entrySelection.value.filter((entry) => entry !== id);
  } else {
    entrySelection.value = [...entrySelection.value, id];
  }
}

function selectAllVisibleEntries(): void {
  const ids = new Set(entrySelection.value);
  for (const entry of entriesFiltered.value) ids.add(entry.id);
  entrySelection.value = [...ids];
}

function keepVisibleEntriesOnly(): void {
  const visible = new Set(entriesFiltered.value.map((entry) => entry.id));
  entrySelection.value = entrySelection.value.filter((id) => visible.has(id));
}

function clearEntrySelection(): void {
  entrySelection.value = [];
  entryBulkResult.value = null;
}

const entryBulkBlockedReason = computed(() => {
  if (entrySelection.value.length > MAX_BULK) {
    return `Bulk actions are limited to ${MAX_BULK} items (${entrySelection.value.length} selected).`;
  }
  if (entryBulkProgress.value?.running) return 'A bulk action is already running.';
  const draftValue = draftCtl.draft.value;
  if (draftValue?.dirty) {
    if (draftValue.entityId === null) {
      return 'Save or discard the new entry draft before running bulk actions.';
    }
    if (entrySelection.value.includes(draftValue.entityId)) {
      return 'Save or discard the dirty draft of a selected entry before running bulk actions.';
    }
  }
  return '';
});

async function executeEntryBulk(action: LorebookBulkAction, ids?: string[]): Promise<void> {
  const bookId = selectedBookId.value;
  if (!bookId) return;
  const targetIds = ids ?? [...entrySelection.value];
  if (targetIds.length === 0) return;
  const result = await lorebook.bulkEntries(bookId, action, targetIds);
  if (!result) return;
  entryBulkResult.value = result;
  if (result.overLimit) return;
  const succeeded = new Set(result.succeeded);
  entrySelection.value = entrySelection.value.filter((id) => !succeeded.has(id));
  for (const failure of result.failures) {
    if (!entrySelection.value.includes(failure.id)) {
      entrySelection.value = [...entrySelection.value, failure.id];
    }
  }
  const current = draftCtl.draft.value;
  if (action === 'delete') {
    if (current?.entityId && succeeded.has(current.entityId)) {
      draftCtl.discard();
      selectedEntryId.value = null;
      entrySelection.value = entrySelection.value.filter((id) => id !== current.entityId);
    }
    return;
  }
  for (const id of succeeded) {
    const entry = lorebook.entryById(bookId, id);
    if (current?.entityId === id && entry) {
      draftCtl.syncFromCache(entry, { enabledChanged: true });
    }
  }
}

function requestEntryBulk(action: LorebookBulkAction): void {
  if (entrySelection.value.length === 0) return;
  if (entryBulkBlockedReason.value) return;
  if (action === 'delete') {
    entryBulkDeleteOpen.value = true;
    return;
  }
  void executeEntryBulk(action);
}

function confirmEntryBulkDelete(): void {
  entryBulkDeleteOpen.value = false;
  void executeEntryBulk('delete');
}

function retryEntryBulkFailures(): void {
  const result = entryBulkResult.value;
  if (!result || result.failures.length === 0) return;
  void executeEntryBulk(result.action, result.failures.map((failure) => failure.id));
}

async function toggleEntryEnabled(entryId: string, enabled: boolean): Promise<void> {
  const bookId = selectedBookId.value;
  if (!bookId) return;
  const entry = lorebook.entryById(bookId, entryId);
  if (!entry) return;
  entryCommandError.value = null;
  const nextSpec = { ...entrySpecSafe(entry), enabled };
  const updated = await lorebook.updateEntry(bookId, entryId, {
    spec: nextSpec,
    expected_revision: entry.revision,
  });
  if (!updated) {
    entryCommandError.value = lorebook.errors[bookId] ?? {
      message: 'Could not update entry',
      code: 'error',
    };
    return;
  }
  draftCtl.syncFromCache(updated, { enabledChanged: true });
}

function openEntry(entryId: string): void {
  if (selectedEntryId.value === entryId && draftCtl.draft.value?.entityId === entryId) return;
  const bookId = selectedBookId.value;
  if (!bookId) return;
  const entry = entriesAll.value.find((candidate) => candidate.id === entryId);
  runOrGuard(() => {
    if (draftCtl.beginEdit(bookId, entryId)) {
      selectedEntryId.value = entryId;
      entryCommandError.value = null;
    } else {
      entryCommandError.value = lorebook.errors[bookId] ?? {
        message: 'The selected entry is no longer available',
        code: 'not_found',
      };
    }
  }, `Opening "${entry ? entryTitle(entry as unknown as Record<string, unknown>) : entryId}"`);
}

function startCreateEntry(): void {
  if (!selectedBookId.value) return;
  runOrGuard(() => {
    draftCtl.startCreate({ position: nextEntryPosition(entriesAll.value) });
    selectedEntryId.value = null;
    entryCommandError.value = null;
    entryBulkResult.value = null;
  }, 'Creating new entry');
}

const entryDeleteTarget = ref<EntryRecord | null>(null);
const entryDeleting = ref(false);

async function confirmDeleteEntryRow(): Promise<void> {
  const target = entryDeleteTarget.value;
  const bookId = selectedBookId.value;
  if (!target || !bookId || entryDeleting.value) return;
  entryDeleting.value = true;
  entryCommandError.value = null;
  const ok = await lorebook.deleteEntry(bookId, target.id);
  entryDeleting.value = false;
  entryDeleteTarget.value = null;
  if (!ok) {
    entryCommandError.value = lorebook.errors[bookId] ?? {
      message: 'Delete failed',
      code: 'error',
    };
    return;
  }
  entrySelection.value = entrySelection.value.filter((id) => id !== target.id);
  if (selectedEntryId.value === target.id) selectedEntryId.value = null;
  if (draftCtl.draft.value?.entityId === target.id) draftCtl.discard();
}

const entryMenuRef = ref<InstanceType<typeof Menu> | null>(null);
const entryMenuItems = ref<RowMenuItem[]>([]);

function openEntryMenu(event: Event, entry: EntryRecord): void {
  entryMenuItems.value = [
    { label: 'Open', command: () => openEntry(entry.id) },
    { label: '', separator: true },
    { label: 'Delete', command: () => { entryDeleteTarget.value = entry; } },
  ];
  entryMenuRef.value?.toggle(event);
}

function entryBadges(entry: EntryRecord): RowBadge[] {
  const spec = entrySpecSafe(entry);
  const badges: RowBadge[] = [
    spec.enabled === false
      ? { label: 'Off', severity: 'secondary' }
      : { label: 'On', severity: 'success' },
  ];
  if (effectiveRecursionOnly(spec) > 0) badges.push({ label: 'Recursion-only', severity: 'info' });
  else if (spec.transient === true) badges.push({ label: 'Transient', severity: 'info' });
  return badges.slice(0, 2);
}

function entryMeta(entry: EntryRecord): string {
  const spec = entrySpecSafe(entry);
  return `${conditionSummary(spec)} - ${surfacesSummary(spec.surfaces)}`;
}

// --- Entry editor -----------------------------------------------------------

const entryDraft = computed(() => draftCtl.draft.value);
const entryValue = computed<Record<string, unknown>>(() => entryDraft.value?.value ?? {});
const entrySpecValue = computed<Record<string, unknown>>(() =>
  isPlainObject(entryValue.value.spec) ? (entryValue.value.spec as Record<string, unknown>) : {},
);
const entryIssues = computed<ValidationIssue[]>(() => validateLoreEntryDraft(entryValue.value));
const entriesErrorVisible = computed(
  () => Boolean(entriesStoreError.value && !entryDraft.value?.error),
);

const entryEditorTitle = computed(() => {
  if (!entryDraft.value) return 'Entry';
  return entryHeading(entryValue.value, entryDraft.value.entityId === null);
});

const creatingEntryTitle = computed(() => entryHeading(entryValue.value, true));

const entryEditorBadges = computed<RowBadge[]>(() => {
  const raw = entrySpecValue.value;
  const list: RowBadge[] = [
    raw.enabled === false
      ? { label: 'Disabled', severity: 'secondary' }
      : { label: 'Enabled', severity: 'success' },
  ];
  if (effectiveRecursionOnly(raw) > 0) list.push({ label: 'Recursion-only', severity: 'info' });
  else if (raw.transient === true) list.push({ label: 'Transient', severity: 'info' });
  return list.slice(0, 3);
});

const entryDestructive = computed(() => ({
  label: 'Delete entry',
  confirmTitle: 'Delete lorebook entry',
  confirmMessage: `Delete entry "${entryEditorTitle.value}"?`,
  note: 'This removes the entry from the lorebook on the server. This cannot be undone.',
  disabled: !entryDraft.value?.entityId || entryDraft.value?.saving === true,
  disabledReason: !entryDraft.value?.entityId ? 'Save the entry before deleting it' : undefined,
}));

function setKeyField(next: string | undefined): void {
  draftCtl.setField('key', next ?? '');
}

function setPositionField(next: string | undefined): void {
  const text = (next ?? '').trim();
  if (text.length === 0) {
    draftCtl.setField('position', undefined);
    return;
  }
  const parsed = Number(text);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) return;
  draftCtl.setField('position', parsed);
}

function setSpec(next: Record<string, unknown>): void {
  draftCtl.setField('spec', next);
}

async function handleEntrySave(): Promise<void> {
  entryCommandError.value = null;
  const bookId = selectedBookId.value;
  if (!bookId) return;
  const result = await draftCtl.save(bookId);
  if (result.ok && result.value && selectedEntryId.value === null) {
    selectedEntryId.value = result.value.id;
  }
}

async function handleEntryReload(): Promise<void> {
  entryCommandError.value = null;
  const bookId = selectedBookId.value;
  if (!bookId) return;
  await draftCtl.reload(bookId);
}

async function handleEntryOverwrite(): Promise<void> {
  entryCommandError.value = null;
  const bookId = selectedBookId.value;
  if (!bookId) return;
  await draftCtl.overwrite(bookId);
}

function handleEntryDiscard(): void {
  entryCommandError.value = null;
  const bookId = selectedBookId.value;
  const id = entryDraft.value?.entityId ?? null;
  draftCtl.discard();
  if (bookId && id && draftCtl.beginEdit(bookId, id)) {
    selectedEntryId.value = id;
  } else {
    selectedEntryId.value = null;
  }
}

function handleEntryClose(): void {
  entryCommandError.value = null;
  draftCtl.discard();
  selectedEntryId.value = null;
}

async function handleEntryDelete(): Promise<void> {
  const bookId = selectedBookId.value;
  const id = entryDraft.value?.entityId;
  if (!bookId || !id) return;
  entryCommandError.value = null;
  const ok = await lorebook.deleteEntry(bookId, id);
  if (!ok) {
    entryCommandError.value = lorebook.errors[bookId] ?? {
      message: 'Delete failed',
      code: 'error',
    };
    return;
  }
  entrySelection.value = entrySelection.value.filter((entryId) => entryId !== id);
  selectedEntryId.value = null;
  draftCtl.discard();
}

// Keep a clean draft aligned when the cached entry changes externally (row
// toggle, bulk action, reload).
watch(
  () => {
    const current = draftCtl.draft.value;
    const bookId = selectedBookId.value;
    if (!current?.entityId || !bookId) return null;
    const entry = lorebook.entryById(bookId, current.entityId);
    return entry ? `${entry.id}:${entry.revision}` : null;
  },
  () => {
    const current = draftCtl.draft.value;
    const bookId = selectedBookId.value;
    if (!current?.entityId || !bookId || current.saving || current.dirty) return;
    const entry = lorebook.entryById(bookId, current.entityId);
    if (!entry) return;
    const baselineRevision =
      current.baseline && typeof current.baseline.revision === 'number'
        ? current.baseline.revision
        : undefined;
    if (entry.revision !== baselineRevision) draftCtl.syncFromCache(entry);
  },
);

function retryEntries(): void {
  if (selectedBookId.value) void lorebook.loadEntries(selectedBookId.value, true);
}

function dismissEntriesError(): void {
  if (selectedBookId.value) lorebook.clearError(selectedBookId.value);
}

watch(
  () => bundleOpen.value,
  (open, wasOpen) => {
    if (wasOpen && !open && selectedBookId.value) {
      void lorebook.loadEntries(selectedBookId.value, true);
    }
  },
);

// --- Lifecycle / prefetch / guards ------------------------------------------

function prefetchBookEntries(): void {
  for (const book of booksAll.value) {
    if (lorebook.loading[book.id]) continue;
    if (Object.prototype.hasOwnProperty.call(lorebook.entriesByBook, book.id)) continue;
    void lorebook.loadEntries(book.id);
  }
}

function onBeforeUnload(event: BeforeUnloadEvent): void {
  if (!entryDraftDirty()) return;
  event.preventDefault();
  event.returnValue = '';
}

let bypassLeaveGuard = false;

onBeforeRouteLeave((to) => {
  if (bypassLeaveGuard || !entryDraftDirty()) return true;
  runOrGuard(() => {
    bypassLeaveGuard = true;
    void router.push(to.fullPath).finally(() => {
      bypassLeaveGuard = false;
    });
  }, 'Leaving lorebook');
  return false;
});

watch(
  () => booksAll.value.map((book) => book.id).join(','),
  () => {
    if (selectedBookId.value && !booksAll.value.some((book) => book.id === selectedBookId.value)) {
      const next = filteredBooks.value[0]?.id ?? booksAll.value[0]?.id ?? null;
      applyBookSwitch(next);
    } else if (!selectedBookId.value && booksAll.value.length > 0 && !bookDialogOpen.value) {
      applyBookSwitch(booksAll.value[0]?.id ?? null);
    }
    prefetchBookEntries();
  },
);

onMounted(async () => {
  window.addEventListener('beforeunload', onBeforeUnload);
  await collections.ensureLoaded('lorebooks');
  if (!selectedBookId.value && booksAll.value.length > 0) {
    applyBookSwitch(booksAll.value[0]?.id ?? null);
  }
  prefetchBookEntries();
});

onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onBeforeUnload);
});
</script>

<template>
  <div class="lb-wrap u-col u-gap-2">
    <Message v-if="booksError && booksAll.length === 0" severity="error" :closable="false" role="alert">
      {{ booksError.message }}
      <Button label="Retry" size="small" severity="danger" outlined @click="collections.refresh('lorebooks')" />
    </Message>

    <Splitter style="height: 100%; min-height: 0; flex: 1 1 auto">
      <!-- Books -->
      <SplitterPanel :size="24" :minSize="16" class="u-col u-gap-2 lb-pane">
        <div class="u-flex u-gap-2" style="align-items: center; justify-content: space-between; flex-wrap: wrap">
          <h2 style="margin: 0; font-size: 1rem">Lorebooks</h2>
          <div class="u-flex u-gap-1">
            <Button label="Import / Export" size="small" severity="secondary" outlined @click="bundleOpen = true" />
            <Button label="New" size="small" @click="openCreateBook" />
          </div>
        </div>
        <div class="u-flex u-gap-1" style="align-items: center">
          <InputText v-model="bookSearch" size="small" placeholder="Search books" aria-label="Search lorebooks" style="flex: 1 1 auto; min-width: 0" />
        </div>
        <div class="u-flex u-gap-2" style="align-items: center">
          <label for="lb-book-sort" class="u-muted" style="font-size: 0.78rem">Sort</label>
          <Select
            input-id="lb-book-sort"
            v-model="bookSort"
            :options="[
              { label: 'Name A-Z', value: 'name' },
              { label: 'Name Z-A', value: 'name-desc' },
              { label: 'Recently updated', value: 'updated' },
            ]"
            option-label="label"
            option-value="value"
            size="small"
            style="flex: 1 1 auto; min-width: 0"
          />
        </div>

        <span class="u-muted" style="font-size: 0.8rem" role="status" aria-live="polite">
          {{ filteredBooks.length }} of {{ booksAll.length }} book{{ booksAll.length === 1 ? '' : 's' }}
        </span>

        <div v-if="booksLoading && booksAll.length === 0" class="u-col u-gap-2" aria-busy="true" aria-label="Loading lorebooks">
          <div v-for="n in 5" :key="n" class="u-flex u-gap-2" style="align-items: center; height: 3.5rem">
            <div class="u-col u-gap-1 u-grow">
              <Skeleton width="70%" height="0.9rem" />
              <Skeleton width="45%" height="0.75rem" />
            </div>
          </div>
        </div>

        <div v-else-if="filteredBooks.length === 0" class="u-col u-gap-2">
          <p style="margin: 0"><strong>{{ booksAll.length === 0 ? 'No lorebooks yet' : 'No matches' }}</strong></p>
          <p class="u-muted" style="margin: 0">
            {{ booksAll.length === 0 ? 'Create a profile lorebook (G4) to start.' : 'Adjust the search.' }}
          </p>
          <div class="u-flex u-gap-2">
            <Button v-if="booksAll.length === 0" label="New lorebook" size="small" @click="openCreateBook" />
            <Button v-else label="Clear search" size="small" severity="secondary" outlined @click="bookSearch = ''" />
          </div>
        </div>

        <div v-else class="u-col u-grow u-scroll-y" role="listbox" aria-label="Lorebooks">
          <div
            v-for="book in filteredBooks"
            :key="book.id"
            class="lb-row u-flex u-gap-1"
            :class="{ 'lb-row--active': selectedBookId === book.id }"
            role="option"
            :aria-selected="selectedBookId === book.id"
          >
            <button type="button" class="lb-row-main u-col u-gap-1 u-grow" @click="requestBookSwitch(book.id)">
              <span class="u-flex u-gap-1" style="align-items: center; flex-wrap: wrap">
                <span class="u-truncate" style="font-weight: 600; font-size: 0.88rem">{{ bookTitle(book) }}</span>
              </span>
              <span class="u-muted u-truncate" style="font-size: 0.76rem">
                {{ bookHomeLabel(book.home) }} - {{ entryCountLabel(book) }}
              </span>
            </button>
            <Button
              size="small"
              severity="secondary"
              text
              :aria-label="`Actions for ${bookTitle(book)}`"
              v-tooltip="'Book actions'"
              @click.stop="openBookMenu($event, book)"
            >
              ...
            </Button>
          </div>
        </div>

        <div
          v-if="selectedBook"
          class="u-col u-gap-1"
          style="border-top: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25)); padding-top: 0.5rem; font-size: 0.8rem"
        >
          <span><strong>Home:</strong> {{ bookHomeLabel(selectedBook.home) }}</span>
          <div v-if="selectedBook.tags && selectedBook.tags.length > 0" class="u-flex u-gap-1" style="flex-wrap: wrap">
            <Tag v-for="tag in selectedBook.tags" :key="tag" :value="tag" severity="secondary" />
          </div>
          <span class="u-muted">
            Profile user books resolve as G4 lore. Universe (G2), character (G5), and chat (G1) lore
            live with their owners.
          </span>
        </div>
        <span v-if="bookNotice" role="status" aria-live="polite" class="u-muted" style="font-size: 0.8rem">
          {{ bookNotice }}
        </span>
        <Message v-if="bookNoticeError" severity="error" :closable="false" size="small" role="alert" style="font-size: 0.8rem">
          {{ bookNoticeError }}
        </Message>
      </SplitterPanel>

      <!-- Entries -->
      <SplitterPanel :size="28" :minSize="20" class="u-col u-gap-2 lb-pane">
        <div class="u-flex u-gap-2" style="align-items: center; justify-content: space-between; flex-wrap: wrap">
          <h2 style="margin: 0; font-size: 1rem">Entries</h2>
          <Button
            label="Add entry"
            size="small"
            :disabled="!selectedBookId"
            @click="startCreateEntry"
          />
        </div>

        <Message v-if="!selectedBookId" severity="info" :closable="false" size="small">
          Select or create a lorebook to view its entries.
        </Message>

        <template v-else>
          <div class="u-flex u-gap-1" style="align-items: center">
            <InputText
              v-model="entrySearch"
              size="small"
              placeholder="Search entries"
              aria-label="Search entries"
              style="flex: 1 1 auto; min-width: 0"
            />
          </div>
          <div class="u-flex u-gap-1" role="group" aria-label="Filter entries" style="flex-wrap: wrap">
            <button
              v-for="option in [{ value: 'all', label: 'All' }, { value: 'enabled', label: 'Enabled' }, { value: 'disabled', label: 'Disabled' }]"
              :key="option.value"
              type="button"
              class="lb-chip"
              :class="{ 'lb-chip--active': entryFilter === option.value }"
              :aria-pressed="entryFilter === option.value"
              @click="entryFilter = option.value as 'all' | 'enabled' | 'disabled'"
            >
              {{ option.label }}
            </button>
            <Select
              input-id="lb-entry-sort"
              v-model="entrySort"
              :options="[
                { label: 'Default order', value: 'default' },
                { label: 'Key A-Z', value: 'key' },
                { label: 'Priority low-high', value: 'priority' },
              ]"
              option-label="label"
              option-value="value"
              aria-label="Sort entries"
              size="small"
              style="margin-left: auto; min-width: 9rem"
            />
          </div>
          <span class="u-muted" style="font-size: 0.8rem" role="status" aria-live="polite">
            {{ entriesFiltered.length }} of {{ entriesAll.length }} entr{{ entriesAll.length === 1 ? 'y' : 'ies' }}
          </span>

          <Message v-if="entriesErrorVisible && entriesStoreError" severity="error" :closable="false" size="small" role="alert">
            <div class="u-col u-gap-1">
              <span>{{ entriesStoreError.message }}</span>
              <span v-if="entriesStoreError.requestId" class="u-muted">Request id: <code>{{ entriesStoreError.requestId }}</code></span>
              <div class="u-flex u-gap-2">
                <Button label="Retry load" size="small" severity="danger" outlined @click="retryEntries" />
                <Button label="Dismiss" size="small" severity="secondary" text @click="dismissEntriesError" />
              </div>
            </div>
          </Message>

          <div v-if="entrySelection.length > 0" class="u-col u-gap-1">
            <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap" role="region" aria-label="Bulk entry actions">
              <strong style="font-size: 0.82rem">{{ entrySelection.length }} selected</strong>
              <Button
                label="Enable"
                size="small"
                severity="success"
                outlined
                :disabled="Boolean(entryBulkBlockedReason)"
                :title="entryBulkBlockedReason || undefined"
                @click="requestEntryBulk('enable')"
              />
              <Button
                label="Disable"
                size="small"
                severity="warn"
                outlined
                :disabled="Boolean(entryBulkBlockedReason)"
                :title="entryBulkBlockedReason || undefined"
                @click="requestEntryBulk('disable')"
              />
              <Button
                label="Delete"
                size="small"
                severity="danger"
                outlined
                :disabled="Boolean(entryBulkBlockedReason)"
                :title="entryBulkBlockedReason || undefined"
                @click="requestEntryBulk('delete')"
              />
              <Button label="Select visible" size="small" severity="secondary" text @click="selectAllVisibleEntries" />
              <Button label="Clear" size="small" severity="secondary" text @click="clearEntrySelection" />
            </div>
            <small v-if="entryBulkBlockedReason" class="u-muted" role="note">{{ entryBulkBlockedReason }}</small>
            <div v-if="entrySelectionInfo.hidden > 0" class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <small class="u-muted">{{ entrySelectionInfo.hidden }} selected hidden by current search or filters.</small>
              <Button label="Keep visible only" size="small" severity="secondary" text @click="keepVisibleEntriesOnly" />
            </div>
            <div v-if="entryBulkProgress && entryBulkProgress.running" class="u-col u-gap-1" aria-live="polite">
              <ProgressBar :value="entryBulkProgress.done" :max="Math.max(entryBulkProgress.total, 1)" />
              <small class="u-muted">{{ entryBulkProgress.action }}: {{ entryBulkProgress.done }} / {{ entryBulkProgress.total }}</small>
            </div>
            <div v-if="entryBulkResult" class="u-col u-gap-1">
              <Message v-if="entryBulkResult.overLimit" severity="error" :closable="false" size="small" role="alert">
                Bulk actions are limited to {{ MAX_BULK }} items; nothing ran.
              </Message>
              <Message v-else-if="entryBulkResult.failures.length === 0" severity="success" :closable="false" size="small" role="status">
                Bulk {{ entryBulkResult.action }} finished: {{ entryBulkResult.succeeded.length }} succeeded.
              </Message>
              <Message v-else severity="error" :closable="false" size="small" role="alert">
                <div class="u-col u-gap-1">
                  <span>
                    {{ entryBulkResult.succeeded.length }} succeeded, {{ entryBulkResult.failures.length }} failed.
                    Failed items stay selected for retry.
                  </span>
                  <ul style="margin: 0; padding-left: 1.1rem">
                    <li v-for="failure in entryBulkResult.failures" :key="failure.id">
                      {{ failure.id }}: {{ failure.error?.message ?? 'Bulk action failed' }}
                      <span v-if="failure.error?.requestId" class="u-muted">({{ failure.error?.requestId }})</span>
                    </li>
                  </ul>
                  <div class="u-flex u-gap-2">
                    <Button label="Retry failed" size="small" severity="danger" outlined @click="retryEntryBulkFailures" />
                    <Button label="Dismiss" size="small" severity="secondary" text @click="entryBulkResult = null; lorebook.clearBulkProgress()" />
                  </div>
                </div>
              </Message>
            </div>
          </div>

          <div v-if="creatingEntry" class="lb-row lb-row--active lb-row--new u-flex u-gap-2" role="status">
            <span class="u-grow u-truncate" style="font-weight: 600">{{ creatingEntryTitle }}</span>
            <span v-if="entryDraft?.dirty" class="dirty-dot" role="img" aria-label="Unsaved changes" />
            <span class="u-sr-only">New entry in progress</span>
          </div>

          <div v-if="entriesLoading && entriesAll.length === 0" class="u-col u-gap-2" aria-busy="true" aria-label="Loading entries">
            <div v-for="n in 5" :key="n" class="u-flex u-gap-2" style="align-items: center; height: 3.5rem">
              <Skeleton shape="circle" size="1.5rem" />
              <div class="u-col u-gap-1 u-grow">
                <Skeleton width="65%" height="0.9rem" />
                <Skeleton width="45%" height="0.75rem" />
              </div>
            </div>
          </div>

          <div v-else-if="entriesAll.length === 0 && entriesStoreError && !entriesLoading" class="u-col u-gap-2">
            <Message severity="error" :closable="false" role="alert">
              <div class="u-col u-gap-1">
                <strong>Could not load entries</strong>
                <span>{{ entriesStoreError.message }}</span>
                <span v-if="entriesStoreError.requestId" class="u-muted">Request id: <code>{{ entriesStoreError.requestId }}</code></span>
                <div>
                  <Button label="Retry" size="small" severity="danger" outlined @click="retryEntries" />
                </div>
              </div>
            </Message>
          </div>

          <div v-else-if="entriesFiltered.length === 0" class="u-col u-gap-2">
            <p style="margin: 0"><strong>{{ entriesAll.length === 0 ? 'No entries yet' : 'No matches' }}</strong></p>
            <p class="u-muted" style="margin: 0">
              {{ entriesAll.length === 0 ? 'Add the first entry to this book.' : 'Adjust the search or enabled filter.' }}
            </p>
            <div class="u-flex u-gap-2">
              <Button v-if="entriesAll.length === 0" label="Add entry" size="small" @click="startCreateEntry" />
              <Button v-else label="Clear filters" size="small" severity="secondary" outlined @click="entrySearch = ''; entryFilter = 'all'" />
            </div>
          </div>

          <div v-else class="u-col u-grow u-scroll-y" role="listbox" aria-label="Entries" aria-multiselectable="true">
            <div
              v-for="entry in entriesFiltered"
              :key="entry.id"
              class="lb-row u-flex u-gap-2"
              :class="{ 'lb-row--active': selectedEntryId === entry.id && entryDraft?.entityId === entry.id }"
              role="option"
              :aria-selected="selectedEntryId === entry.id && entryDraft?.entityId === entry.id"
            >
              <Checkbox
                :model-value="isEntrySelected(entry.id)"
                :binary="true"
                :input-id="`lb-sel-${entry.id.replace(/[^a-zA-Z0-9_-]/g, '-')}`"
                :aria-label="`Select ${entryTitle(entry as unknown as Record<string, unknown>)}`"
                @update:model-value="toggleEntrySelected(entry.id)"
              />
              <ToggleSwitch
                :model-value="entrySpecSafe(entry).enabled !== false"
                :input-id="`lb-en-${entry.id.replace(/[^a-zA-Z0-9_-]/g, '-')}`"
                :aria-label="`Enable ${entryTitle(entry as unknown as Record<string, unknown>)}`"
                @update:model-value="(next: boolean) => toggleEntryEnabled(entry.id, next)"
              />
              <button type="button" class="lb-row-main u-col u-gap-1 u-grow" @click="openEntry(entry.id)">
                <span class="u-flex u-gap-1" style="align-items: center; flex-wrap: wrap">
                  <span class="u-truncate" style="font-weight: 600; font-size: 0.88rem">
                    {{ entryTitle(entry as unknown as Record<string, unknown>) }}
                  </span>
                  <span
                    v-if="entryDraft?.dirty && entryDraft?.entityId === entry.id"
                    class="dirty-dot"
                    role="img"
                    aria-label="Unsaved changes"
                  />
                  <Tag
                    v-for="badge in entryBadges(entry)"
                    :key="badge.label"
                    :value="badge.label"
                    :severity="badge.severity ?? 'secondary'"
                  />
                </span>
                <span class="u-muted u-truncate" style="font-size: 0.76rem">{{ entryMeta(entry) }}</span>
              </button>
              <Button
                size="small"
                severity="secondary"
                text
                :aria-label="`Actions for ${entryTitle(entry as unknown as Record<string, unknown>)}`"
                v-tooltip="'Entry actions'"
                @click.stop="openEntryMenu($event, entry)"
              >
                ...
              </Button>
            </div>
          </div>
        </template>
      </SplitterPanel>

      <!-- Entry editor -->
      <SplitterPanel :size="48" :minSize="28" class="u-col u-gap-2 lb-pane">
        <Message v-if="entryCommandError" severity="error" :closable="false" role="alert">
          {{ entryCommandError.message }}
          <span v-if="entryCommandError.requestId" class="u-muted">(request id {{ entryCommandError.requestId }})</span>
        </Message>

        <div v-if="entryDraft" class="u-col u-gap-2" style="min-height: 0; height: 100%">
          <CollectionEditorShell
            :title="entryEditorTitle"
            :badges="entryEditorBadges"
            :draft="entryDraft"
            :issues="entryIssues"
            :destructive="entryDestructive"
            @save="handleEntrySave"
            @reload="handleEntryReload"
            @overwrite="handleEntryOverwrite"
            @delete="handleEntryDelete"
            @discard="handleEntryDiscard"
            @close="handleEntryClose"
          >
            <div class="u-col u-gap-3">
              <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: flex-end">
                <div class="u-col u-gap-1 u-grow" style="min-width: 10rem">
                  <label :for="fieldDomId('key')">Entry key <span aria-hidden="true">*</span></label>
                  <InputText
                    :id="fieldDomId('key')"
                    data-field="key"
                    :model-value="typeof entryValue.key === 'string' ? entryValue.key : ''"
                    placeholder="unique key"
                    @update:model-value="setKeyField"
                  />
                </div>
                <div class="u-col u-gap-1" style="width: 8rem">
                  <label :for="fieldDomId('position')">Position</label>
                  <InputText
                    :id="fieldDomId('position')"
                    data-field="position"
                    type="number"
                    size="small"
                    :placeholder="String(nextEntryPosition(entriesAll))"
                    :model-value="numberText(entryValue.position)"
                    @update:model-value="setPositionField"
                  />
                </div>
              </div>
              <small class="u-muted">
                {{ POSITION_HELP }} The key labels the entry in prompts and lists; Priority orders
                prompt placement (lower runs earlier, default 1000).
              </small>
              <LoreEntrySpecEditor
                :model-value="entrySpecValue"
                path-prefix="spec"
                @update:model-value="setSpec"
              />
            </div>
          </CollectionEditorShell>
        </div>

        <div v-else class="u-col u-gap-2" style="padding: 0.75rem 0">
          <p style="margin: 0"><strong>No entry selected</strong></p>
          <p class="u-muted" style="margin: 0">
            Select an entry from the middle pane or add a new entry to edit its triggers, placement,
            and budgets.
          </p>
          <Button v-if="selectedBookId" label="Add entry" size="small" @click="startCreateEntry" />
        </div>
      </SplitterPanel>
    </Splitter>

    <!-- Book create / rename dialog -->
    <Dialog
      :visible="bookDialogOpen"
      modal
      :header="bookDialogMode === 'create' ? 'New lorebook' : 'Rename lorebook'"
      :style="{ width: 'min(34rem, 94vw)' }"
      @update:visible="(value: boolean) => { bookDialogOpen = value; }"
    >
      <div class="u-col u-gap-3">
        <div class="u-col u-gap-1">
          <label for="lb-book-name">Name <span aria-hidden="true">*</span></label>
          <InputText id="lb-book-name" v-model="bookForm.name" />
        </div>
        <div class="u-col u-gap-1">
          <label for="lb-book-tags">Tags</label>
          <InputText id="lb-book-tags" v-model="bookForm.tagsText" placeholder="comma separated" />
        </div>
        <Message v-if="bookFormError" severity="error" :closable="false" role="alert">{{ bookFormError }}</Message>
        <small class="u-muted">
          Profile lorebooks are stored with the user home (G4). Universe (G2), character (G5), and
          chat (G1) lore live with their owning entity or chat.
        </small>
      </div>
      <template #footer>
        <div class="u-flex u-gap-2" style="justify-content: flex-end; flex-wrap: wrap">
          <Button label="Cancel" severity="secondary" text :disabled="bookSaving" @click="bookDialogOpen = false" />
          <Button
            :label="bookDialogMode === 'create' ? 'Create book' : 'Save book'"
            :loading="bookSaving"
            @click="submitBook"
          />
        </div>
      </template>
    </Dialog>

    <!-- Book delete confirm -->
    <Dialog
      :visible="bookDeleteTarget !== null"
      modal
      header="Delete lorebook"
      :style="{ width: 'min(32rem, 94vw)' }"
      @update:visible="(value: boolean) => { if (!value) bookDeleteTarget = null; }"
    >
      <div class="u-col u-gap-2">
        <p v-if="bookDeleteTarget" style="margin: 0">
          Delete "<strong>{{ bookTitle(bookDeleteTarget) }}</strong>" and its
          {{ entryCountLabel(bookDeleteTarget) }}?
        </p>
        <p class="u-muted" style="margin: 0">
          Deletion is refused while a profile default or chat lorebook attachment references this
          book. Entries in the book are removed with it once references are cleared. This cannot be
          undone.
        </p>
        <Message v-if="bookDeleteError" severity="error" :closable="false" role="alert">{{ bookDeleteError }}</Message>
      </div>
      <template #footer>
        <div class="u-flex u-gap-2" style="justify-content: flex-end; flex-wrap: wrap">
          <Button label="Cancel" severity="secondary" text :disabled="bookDeleting" @click="bookDeleteTarget = null" />
          <Button label="Delete book" severity="danger" :loading="bookDeleting" @click="confirmDeleteBook" />
        </div>
      </template>
    </Dialog>

    <!-- Entry row delete confirm -->
    <Dialog
      :visible="entryDeleteTarget !== null"
      modal
      header="Delete lorebook entry"
      :style="{ width: 'min(32rem, 94vw)' }"
      @update:visible="(value: boolean) => { if (!value) entryDeleteTarget = null; }"
    >
      <p v-if="entryDeleteTarget" style="margin: 0">
        Delete entry
        "<strong>{{ entryTitle(entryDeleteTarget as unknown as Record<string, unknown>) }}</strong>"?
        This cannot be undone.
      </p>
      <template #footer>
        <div class="u-flex u-gap-2" style="justify-content: flex-end; flex-wrap: wrap">
          <Button label="Cancel" severity="secondary" text :disabled="entryDeleting" @click="entryDeleteTarget = null" />
          <Button label="Delete entry" severity="danger" :loading="entryDeleting" @click="confirmDeleteEntryRow" />
        </div>
      </template>
    </Dialog>

    <!-- Bulk delete confirm -->
    <Dialog
      :visible="entryBulkDeleteOpen"
      modal
      header="Delete selected entries"
      :style="{ width: 'min(32rem, 94vw)' }"
      @update:visible="(value: boolean) => { entryBulkDeleteOpen = value; }"
    >
      <p style="margin: 0">
        Delete {{ entrySelection.length }} selected entr{{ entrySelection.length === 1 ? 'y' : 'ies' }}?
        This cannot be undone.
      </p>
      <template #footer>
        <div class="u-flex u-gap-2" style="justify-content: flex-end; flex-wrap: wrap">
          <Button label="Cancel" severity="secondary" text @click="entryBulkDeleteOpen = false" />
          <Button label="Delete selected" severity="danger" @click="confirmEntryBulkDelete" />
        </div>
      </template>
    </Dialog>

    <!-- Local draft guard -->
    <Dialog
      :visible="entryGuardOpen"
      modal
      :header="`${entryGuardLabel} - unsaved changes`"
      :style="{ width: 'min(30rem, 92vw)' }"
      @update:visible="(value: boolean) => { if (!value) guardStay(); }"
    >
      <div class="u-col u-gap-2">
        <p style="margin: 0">Save this entry draft before continuing, discard it, or stay here.</p>
        <Message v-if="entryGuardError" severity="error" :closable="false" role="alert">
          {{ entryGuardError }}
        </Message>
      </div>
      <template #footer>
        <div class="u-flex u-gap-2" style="justify-content: flex-end; flex-wrap: wrap">
          <Button label="Stay" severity="secondary" text :disabled="entryGuardBusy" @click="guardStay" />
          <Button label="Discard" severity="danger" outlined :disabled="entryGuardBusy" @click="guardDiscardAndContinue" />
          <Button label="Save" :loading="entryGuardBusy" :disabled="entryGuardBusy" @click="guardSaveAndContinue" />
        </div>
      </template>
    </Dialog>

    <Menu ref="bookMenuRef" :model="bookMenuItems" popup />
    <Menu ref="entryMenuRef" :model="entryMenuItems" popup />

    <ExportResultDialog
      v-model:visible="exportOpen"
      :title="exportTitle"
      :json="exportText"
      :filename="exportFilename"
      :note="exportNote"
    />

    <BundleImportExportDialog
      v-model:visible="bundleOpen"
      kind="lorebooks"
      bundle-kind="lorebook"
      :entity="selectedBookEntity"
      title="Lorebooks bundle import / export"
    />
  </div>
</template>

<style scoped>
.lb-wrap {
  min-height: 0;
  height: 100%;
}
.lb-pane {
  min-width: 0;
  min-height: 0;
  padding: 0 0.5rem;
  overflow: hidden;
}
.lb-row {
  height: 56px;
  flex: 0 0 auto;
  align-items: center;
  padding: 0 0.25rem;
  border-bottom: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.16));
  box-sizing: border-box;
}
.lb-row--active {
  background: var(--p-highlight-background, rgba(127, 127, 127, 0.12));
}
.lb-row--new {
  border: 1px dashed var(--p-content-border-color, rgba(127, 127, 127, 0.35));
  border-radius: 6px;
  padding: 0 0.5rem;
}
.lb-row-main {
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
.lb-row-main:hover {
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.08));
  border-radius: 6px;
}
.lb-chip {
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.3));
  border-radius: 999px;
  background: transparent;
  color: inherit;
  padding: 0.1rem 0.55rem;
  font-size: 0.78rem;
  cursor: pointer;
}
.lb-chip--active {
  background: var(--p-highlight-background, rgba(127, 127, 127, 0.18));
  border-color: var(--p-primary-color, currentColor);
  font-weight: 600;
}
</style>
