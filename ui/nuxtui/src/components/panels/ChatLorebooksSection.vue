<script setup lang="ts">
// `chat.lore` Chat lorebooks section: chat-scoped lorebooks (ordered from the
// store mirror) -> selected book entries ordered `(position, id)` -> shared
// EntryEditor (`lorebook` variant) for add/edit. Entries support enable/disable
// (full PUT body with normalized spec preserving unknown keys), delete confirm,
// and entry editing; books support create and delete (entries cascade, starred
// pins resolve missing server-side). No entry reorder (server has no chat entry
// reorder route) and no profile book editing.
import { computed, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import EntryEditor from './EntryEditor.vue';
import { useEntryLeaveGuard } from '@/composables/use-entry-leave-guard';
import { icons } from '@/design/icons';
import { downloadJson, safeExportSlug } from '@/components/library/editors/download';
import { useChatLoreStore } from '@/stores';
import type { ChatLorebook, ChatLorebookEntry } from '@/contracts/wire.generated';
import { variantDefaults } from '@/composables/entry-form';
import type { EntryEditorOutput, EntryEditorValue } from '@/composables/entry-form';
import {
  buildEntryCreateBody,
  buildEntryToggleUpdateBody,
  ENTRY_CONFLICT_MESSAGE,
  buildEntryUpdateBody,
  entryBadges,
  entryDescription,
  entrySpecFlags,
  nextEntryPosition,
  selectBookId,
  sortBookEntries,
} from './lore-helpers';
import type { LoreBadgeKind } from './lore-helpers';

type EditorMode = 'create' | 'edit' | null;

const props = withDefaults(
  defineProps<{
    chatId: string;
    showError?: boolean;
    locked?: boolean;
  }>(),
  { showError: true, locked: false },
);

const emit = defineEmits<{ 'update:editing': [open: boolean] }>();

const lore = useChatLoreStore();

// --- Derivations ------------------------------------------------------------

const books = computed<ChatLorebook[]>(() => lore.books ?? []);
const selectedId = ref<string | null>(null);
const selectedBook = computed<ChatLorebook | null>(() => {
  const id = selectBookId(books.value, selectedId.value);
  if (!id) return null;
  return books.value.find((book) => book.id === id) ?? null;
});
const bookEntries = computed<ChatLorebookEntry[]>(() =>
  selectedBook.value ? sortBookEntries(lore.entries ?? [], selectedBook.value.id) : [],
);
const entriesBusy = computed<boolean>(() => selectedBook.value !== null && lore.loading === true);

async function exportBook(book: ChatLorebook): Promise<void> {
  const bundle = await lore.exportBook(book.id);
  if (bundle) downloadJson(bundle, `${safeExportSlug(bookLabel(book), 'lorebook')}.json`);
}

// --- Local state ------------------------------------------------------------

const creatingBook = ref(false);
const refreshing = ref(false);
const togglingId = ref<string | null>(null);
const deletingBook = ref(false);
const deletingEntry = ref(false);
const savingEntry = ref(false);
const creatingEntry = ref(false);

const editorMode = ref<EditorMode>(null);
const editorEntryId = ref<string | null>(null);
const editorBookId = ref<string | null>(null);
const editorValue = ref<EntryEditorValue | null>(null);
/** Revision the open editor started from; null once its user chose to replace a newer one. */
const editorRevision = ref<number | null>(null);
const editorError = ref<string | null>(null);

const newBookName = ref('');
const bookFormError = ref<string | null>(null);

const pendingBookDelete = ref<ChatLorebook | null>(null);
const deleteBookError = ref<string | null>(null);
const pendingEntryDelete = ref<ChatLorebookEntry | null>(null);
const deleteEntryError = ref<string | null>(null);

const localError = ref<string | null>(null);

const busy = computed(
  () =>
    creatingBook.value ||
    refreshing.value ||
    togglingId.value !== null ||
    deletingBook.value ||
    deletingEntry.value ||
    savingEntry.value ||
    creatingEntry.value,
);

const editorOpen = computed(() => editorMode.value !== null);
const interactionLocked = computed(() => busy.value || editorOpen.value);
// Other-section lock disables mutations (viewing/selection stays available);
// interactionLocked still covers this section's own in-flight work/editor.
const mutationLocked = computed(() => interactionLocked.value || props.locked);

const displayError = computed<{ message: string; requestId: string | null } | null>(() => {
  if (localError.value) return { message: localError.value, requestId: null };
  const storeError = props.showError ? lore.error : null;
  if (storeError) return { message: storeError.message, requestId: storeError.requestId ?? null };
  return null;
});

// --- Badges / labels --------------------------------------------------------

function bookLabel(book: ChatLorebook): string {
  return book.name || book.id;
}

function entryLabel(entry: ChatLorebookEntry): string {
  return entry.key || entry.id;
}

function isEntryEnabled(entry: ChatLorebookEntry): boolean {
  return entrySpecFlags(entry).enabled;
}

function badgeColor(kind: LoreBadgeKind): 'success' | 'neutral' | 'info' | 'warning' {
  if (kind === 'transient') return 'info';
  if (kind === 'ignore-budget') return 'warning';
  return 'neutral';
}

function badgeAttrs(kind: LoreBadgeKind): Record<string, string> {
  return { [`data-entry-badge-${kind}`]: 'true' };
}

function bookEntryCount(book: ChatLorebook): number {
  return (lore.entries ?? []).filter((entry) => entry.book_id === book.id).length;
}

// --- Book actions -----------------------------------------------------------

function setNewBookName(value: unknown): void {
  if (creatingBook.value) return;
  newBookName.value = value === null || value === undefined ? '' : String(value);
}

function selectBook(bookId: string): void {
  if (interactionLocked.value) return;
  selectedId.value = bookId;
}

async function createBook(): Promise<void> {
  if (creatingBook.value || mutationLocked.value) return;
  const name = newBookName.value.trim();
  if (name.length === 0) {
    bookFormError.value = 'Book name is required';
    return;
  }
  bookFormError.value = null;
  localError.value = null;
  creatingBook.value = true;
  try {
    const created = await lore.createBook(name);
    if (!created) {
      if (!lore.error) localError.value = 'Failed to create lorebook';
      return;
    }
    newBookName.value = '';
    selectedId.value = created.id;
  } finally {
    creatingBook.value = false;
  }
}

async function refreshSelectedBook(): Promise<void> {
  if (interactionLocked.value) return;
  const book = selectedBook.value;
  if (!book) return;
  localError.value = null;
  refreshing.value = true;
  try {
    const res = await lore.load(props.chatId);
    if (!res && !lore.error) localError.value = 'Failed to reload lorebook entries';
  } finally {
    refreshing.value = false;
  }
}

const bookDeleteMessage = computed<string>(() => {
  const book = pendingBookDelete.value;
  if (!book) return '';
  const count = bookEntryCount(book);
  return `Delete lorebook "${bookLabel(book)}" and its ${count} entr${count === 1 ? 'y' : 'ies'}? Entries are removed with the book and starred pins over them resolve missing. This cannot be undone.`;
});

function requestDeleteBook(book: ChatLorebook): void {
  if (mutationLocked.value) return;
  pendingBookDelete.value = book;
  deleteBookError.value = null;
}

function cancelDeleteBook(): void {
  if (deletingBook.value) return;
  pendingBookDelete.value = null;
  deleteBookError.value = null;
}

function onBookDeleteOpen(open: boolean): void {
  if (!open) cancelDeleteBook();
}

async function confirmDeleteBook(): Promise<void> {
  const book = pendingBookDelete.value;
  if (!book || deletingBook.value) return;
  deletingBook.value = true;
  deleteBookError.value = null;
  localError.value = null;
  try {
    const ok = await lore.deleteBook(book.id, book.revision);
    if (!ok) {
      deleteBookError.value = lore.error?.message ?? 'Failed to delete lorebook';
      return;
    }
    if (editorMode.value && editorBookId.value === book.id) closeEditor();
    if (selectedId.value === book.id || selectedBook.value?.id === book.id) {
      const list = books.value;
      const index = list.findIndex((item) => item.id === book.id);
      const remaining = list.filter((item) => item.id !== book.id);
      const next = remaining[index] ?? remaining[index - 1] ?? remaining[0] ?? null;
      selectedId.value = next ? next.id : null;
    }
    pendingBookDelete.value = null;
  } finally {
    deletingBook.value = false;
  }
}

// --- Entry toggle / delete --------------------------------------------------

async function toggleEntry(entry: ChatLorebookEntry, value: unknown): Promise<void> {
  if (mutationLocked.value) return;
  const next = value === true;
  if (next === isEntryEnabled(entry)) return;
  localError.value = null;
  togglingId.value = entry.id;
  try {
    const updated = await lore.updateEntry(
      entry.book_id,
      entry.id,
      buildEntryToggleUpdateBody(entry, next),
    );
    if (!updated && !lore.error) localError.value = 'Failed to update entry';
  } finally {
    togglingId.value = null;
  }
}

const entryDeleteMessage = computed<string>(() => {
  const entry = pendingEntryDelete.value;
  if (!entry) return '';
  const book = books.value.find((item) => item.id === entry.book_id);
  const bookName = book ? bookLabel(book) : entry.book_id;
  return `Delete entry "${entryLabel(entry)}" from "${bookName}"? This cannot be undone.`;
});

function requestDeleteEntry(entry: ChatLorebookEntry): void {
  if (mutationLocked.value) return;
  pendingEntryDelete.value = entry;
  deleteEntryError.value = null;
}

function cancelDeleteEntry(): void {
  if (deletingEntry.value) return;
  pendingEntryDelete.value = null;
  deleteEntryError.value = null;
}

function onEntryDeleteOpen(open: boolean): void {
  if (!open) cancelDeleteEntry();
}

async function confirmDeleteEntry(): Promise<void> {
  const entry = pendingEntryDelete.value;
  if (!entry || deletingEntry.value) return;
  deletingEntry.value = true;
  deleteEntryError.value = null;
  localError.value = null;
  try {
    const ok = await lore.deleteEntry(entry.book_id, entry.id, entry.revision);
    if (!ok) {
      deleteEntryError.value = lore.error?.message ?? 'Failed to delete entry';
      return;
    }
    if (editorMode.value === 'edit' && editorEntryId.value === entry.id) closeEditor();
    pendingEntryDelete.value = null;
  } finally {
    deletingEntry.value = false;
  }
}

// --- Entry editor (`lorebook` variant) --------------------------------------

const leaveGuard = useEntryLeaveGuard('lorebook', () => closeEditor());

function trackEditor(id: string, value: EntryEditorValue): void {
  leaveGuard.track(id, value, async (output) => {
    await saveEntry(output);
    if (editorMode.value !== null) {
      throw { message: editorError.value ?? lore.error?.message ?? 'Failed to save entry', code: 'save_failed' };
    }
  });
}

function openEditEntry(entry: ChatLorebookEntry): void {
  if (mutationLocked.value) return;
  localError.value = null;
  editorError.value = null;
  editorMode.value = 'edit';
  editorEntryId.value = entry.id;
  editorBookId.value = entry.book_id;
  editorRevision.value = entry.revision;
  editorValue.value = { ...entry };
  trackEditor(entry.id, editorValue.value);
  emit('update:editing', true);
}

function openAddEntry(): void {
  const book = selectedBook.value;
  if (!book || mutationLocked.value || entriesBusy.value) return;
  localError.value = null;
  editorError.value = null;
  editorMode.value = 'create';
  editorEntryId.value = null;
  editorBookId.value = book.id;
  editorValue.value = { key: '', spec: variantDefaults('lorebook') };
  trackEditor(`new:${book.id}`, editorValue.value);
  emit('update:editing', true);
}

function closeEditor(): void {
  if (savingEntry.value || creatingEntry.value) return;
  const wasOpen = editorMode.value !== null;
  editorMode.value = null;
  editorEntryId.value = null;
  editorBookId.value = null;
  editorValue.value = null;
  editorError.value = null;
  leaveGuard.release();
  if (wasOpen) emit('update:editing', false);
}

async function saveEntry(output: EntryEditorOutput): Promise<void> {
  if (savingEntry.value || creatingEntry.value) return;
  const mode = editorMode.value;
  if (!mode) return;
  const bookId = editorBookId.value;
  if (!bookId) return;
  editorError.value = null;
  localError.value = null;
  if (mode === 'edit') {
    const entryId = editorEntryId.value;
    if (!entryId) return;
    const entry = (lore.entries ?? []).find(
      (item) => item.id === entryId && item.book_id === bookId,
    );
    if (!entry) {
      editorError.value = 'Entry is no longer available';
      return;
    }
    savingEntry.value = true;
    try {
      const updated = await lore.updateEntry(
        bookId,
        entryId,
        buildEntryUpdateBody(entry, output, editorRevision.value ?? entry.revision),
      );
      if (!updated) {
        if (lore.error?.code === 'conflict') {
          lore.clearError();
          editorRevision.value = null; // the next save knows about the other change
          editorError.value = ENTRY_CONFLICT_MESSAGE;
        } else if (!lore.error) editorError.value = 'Failed to save entry';
        return;
      }
      savingEntry.value = false;
      closeEditor();
    } finally {
      savingEntry.value = false;
    }
    return;
  }
  const existing = sortBookEntries(lore.entries ?? [], bookId);
  const position = nextEntryPosition(existing);
  creatingEntry.value = true;
  try {
    const created = await lore.createEntry(bookId, buildEntryCreateBody(output, position));
    if (!created) {
      if (!lore.error) editorError.value = 'Failed to add entry';
      return;
    }
    creatingEntry.value = false;
    closeEditor();
  } finally {
    creatingEntry.value = false;
  }
}

// --- Error recovery ---------------------------------------------------------

async function retry(): Promise<void> {
  localError.value = null;
  lore.clearError();
  refreshing.value = true;
  try {
    const res = await lore.load(props.chatId);
    if (!res && !lore.error) localError.value = 'Failed to load chat lorebooks';
  } finally {
    refreshing.value = false;
  }
}

function dismissError(): void {
  localError.value = null;
  lore.clearError();
}
</script>

<template>
  <section
    data-lorebooks-section
    class="flex min-w-0 flex-col gap-3"
    aria-label="Chat lorebooks"
  >
    <h2 class="text-sm font-semibold text-highlighted">Chat lorebooks</h2>

    <UAlert
      v-if="displayError"
      data-lorebooks-error
      color="error"
      variant="subtle"
      :title="displayError.message"
      :description="displayError.requestId ? `Request ID: ${displayError.requestId}` : undefined"
      role="alert"
    >
      <template #actions>
        <UButton
          data-lorebooks-error-retry
          label="Retry"
          size="xs"
          color="error"
          variant="outline"
          :disabled="busy"
          @click="retry"
         class="touch-target touch-square"/>
        <UButton
          data-lorebooks-error-dismiss
          label="Dismiss"
          size="xs"
          color="neutral"
          variant="ghost"
          @click="dismissError"
         class="touch-target touch-square"/>
      </template>
    </UAlert>

    <form
      data-lorebooks-create-form
      class="flex flex-wrap items-start gap-2"
      novalidate
      @submit.prevent="createBook"
    >
      <div class="flex min-w-0 flex-1 basis-48 flex-col gap-1">
        <UInput
          data-lorebooks-new-name
          :model-value="newBookName"
          :disabled="mutationLocked"
          placeholder="New lorebook name"
          aria-label="New lorebook name"
          class="w-full"
          @update:model-value="setNewBookName"
        />
        <p
          v-if="bookFormError"
          data-lorebooks-create-error
          class="text-xs text-error"
          role="alert"
        >
          {{ bookFormError }}
        </p>
      </div>
      <UButton
        data-lorebooks-create
        label="Create book"
        size="sm"
        :disabled="mutationLocked"
        :loading="creatingBook"
        @click="createBook"
       class="touch-target touch-square"/>
    </form>

    <div
      v-if="lore.loading && books.length === 0"
      data-lorebooks-loading
      aria-busy="true"
      class="flex flex-col gap-2"
    >
      <USkeleton class="h-8 w-2/3" />
      <USkeleton class="h-24 w-full" />
    </div>
    <p v-else-if="books.length === 0" data-lorebooks-empty class="text-sm text-muted">
      No chat lorebooks yet. Create a lorebook to add chat-scoped lore entries.
    </p>
    <template v-else>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-xs font-medium text-muted">Books</span>
        <UButton
          data-lorebooks-refresh
          :icon="icons.refreshCw"
          label="Reload entries"
          size="xs"
          color="neutral"
          variant="ghost"
          :disabled="!selectedBook || interactionLocked"
          :loading="refreshing"
          @click="refreshSelectedBook"
         class="touch-target touch-square"/>
      </div>

      <ul data-lorebooks-books class="flex min-w-0 flex-col gap-1">
        <li
          v-for="book in books"
          :key="book.id"
          :data-lorebook-book="book.id"
          :data-book-selected="selectedBook?.id === book.id ? 'true' : 'false'"
          class="flex min-w-0 items-center gap-1"
        >
          <UButton
            :data-lorebooks-select="book.id"
            :label="bookLabel(book)"
            size="sm"
            :color="selectedBook?.id === book.id ? 'primary' : 'neutral'"
            :variant="selectedBook?.id === book.id ? 'soft' : 'ghost'"
            class="touch-target min-w-0 flex-1 justify-start"
            :disabled="interactionLocked"
            :aria-pressed="selectedBook?.id === book.id ? 'true' : 'false'"
            @click="selectBook(book.id)"
          />
          <UButton
            :data-lorebooks-book-export="book.id"
            :icon="icons.download"
            :aria-label="`Export lorebook ${bookLabel(book)}`"
            size="xs"
            color="neutral"
            variant="ghost"
            square
            class="min-h-11 min-w-11 justify-center"
            @click="exportBook(book)"
          />
          <UButton
            :data-lorebooks-book-delete="book.id"
            :icon="icons.trash"
            :aria-label="`Delete lorebook ${bookLabel(book)}`"
            size="xs"
            color="error"
            variant="ghost"
            square
            :disabled="mutationLocked"
            @click="requestDeleteBook(book)"
           class="touch-target touch-square"/>
        </li>
      </ul>

      <div
        v-if="selectedBook"
        :data-lorebooks-selected="selectedBook.id"
        class="flex min-w-0 flex-col gap-2"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="break-words text-sm font-semibold text-highlighted">
            {{ bookLabel(selectedBook) }}
          </h3>
          <UButton
            data-lorebooks-add-entry
            :icon="icons.plus"
            label="Add entry"
            size="xs"
            :disabled="mutationLocked || entriesBusy"
            @click="openAddEntry"
           class="touch-target touch-square"/>
        </div>

        <UCard
          v-if="editorMode"
          data-lorebooks-editor
          :ui="{ body: 'flex min-w-0 flex-col gap-3 p-3 sm:p-3' }"
          class="min-w-0"
        >
          <h3 class="text-sm font-semibold text-highlighted">
            {{ editorMode === 'create' ? 'New lorebook entry' : 'Edit lorebook entry' }}
          </h3>
          <UAlert
            v-if="editorError"
            data-lorebooks-editor-error
            color="error"
            variant="subtle"
            :title="editorError"
            role="alert"
          />
          <EntryEditor
            v-if="editorValue"
            :key="`${editorMode}:${editorEntryId ?? 'new'}:${editorBookId ?? ''}`"
            :value="editorValue"
            variant="lorebook"
            :saving="savingEntry || creatingEntry"
            @save="leaveGuard.save"
            @change="leaveGuard.change"
            @cancel="closeEditor"
          />
        </UCard>

        <div
          v-if="entriesBusy && bookEntries.length === 0"
          data-lorebooks-entries-loading
          aria-busy="true"
          class="flex flex-col gap-2"
        >
          <USkeleton class="h-12 w-full" />
          <USkeleton class="h-12 w-full" />
        </div>
        <p
          v-else-if="bookEntries.length === 0"
          data-lorebooks-entries-empty
          class="text-sm text-muted"
        >
          No entries in this lorebook yet. Add an entry to define chat-scoped lore.
        </p>
        <ul v-else data-lorebooks-entries class="flex min-w-0 flex-col gap-2">
          <li
            v-for="entry in bookEntries"
            :key="entry.id"
            class="min-w-0"
          >
            <UCard
            :data-lorebook-entry="entry.id"
            :ui="{ body: 'flex min-w-0 flex-col gap-2 p-2 sm:p-2' }"
            class="min-w-0 bg-elevated"
          >
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div class="flex min-w-0 flex-col gap-1">
                <h4 class="break-words text-sm font-medium text-highlighted">
                  {{ entryLabel(entry) }}
                </h4>
                <div
                  v-if="entryBadges(entry).length > 0"
                  class="flex flex-wrap items-center gap-1"
                >
                  <UBadge
                    v-for="badge in entryBadges(entry)"
                    :key="badge.kind"
                    v-bind="badgeAttrs(badge.kind)"
                    :data-entry-badge="badge.kind"
                    :label="badge.label"
                    :color="badgeColor(badge.kind)"
                    variant="subtle"
                    size="sm"
                  />
                </div>
              </div>
              <USwitch
                :data-entry-toggle="entry.id"
                :model-value="isEntryEnabled(entry)"
                :disabled="mutationLocked"
                :aria-label="`Enable ${entryLabel(entry)}`"
                @update:model-value="toggleEntry(entry, $event)"
              />
            </div>
            <p
              v-if="entryDescription(entry)"
              data-entry-description
              class="line-clamp-2 whitespace-pre-wrap break-words text-xs text-muted"
            >
              {{ entryDescription(entry) }}
            </p>
            <div class="flex flex-wrap items-center gap-1">
              <UButton
                :data-entry-edit="entry.id"
                :icon="icons.pencil"
                label="Edit"
                size="xs"
                color="neutral"
                variant="outline"
                :disabled="mutationLocked"
                @click="openEditEntry(entry)"
               class="touch-target touch-square"/>
              <UButton
                :data-entry-delete="entry.id"
                :icon="icons.trash"
                label="Delete"
                size="xs"
                color="error"
                variant="ghost"
                :disabled="mutationLocked"
                @click="requestDeleteEntry(entry)"
               class="touch-target touch-square"/>
            </div>
            </UCard>
          </li>
        </ul>
      </div>
    </template>

    <ConfirmDialog
      :open="pendingBookDelete !== null"
      title="Delete lorebook"
      :message="bookDeleteMessage"
      confirm-label="Delete book"
      cancel-label="Cancel"
      destructive
      :busy="deletingBook"
      :error="deleteBookError"
      @confirm="confirmDeleteBook"
      @cancel="cancelDeleteBook"
      @update:open="onBookDeleteOpen"
    />
    <ConfirmDialog
      :open="pendingEntryDelete !== null"
      title="Delete entry"
      :message="entryDeleteMessage"
      confirm-label="Delete entry"
      cancel-label="Cancel"
      destructive
      :busy="deletingEntry"
      :error="deleteEntryError"
      @confirm="confirmDeleteEntry"
      @cancel="cancelDeleteEntry"
      @update:open="onEntryDeleteOpen"
    />
  </section>
</template>
