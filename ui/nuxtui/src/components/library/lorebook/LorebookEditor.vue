<script setup lang="ts">
// Lorebook 3-level editor body (library.editor for entityKind='lorebook'):
// inner SplitPaneLayout entries ListPane (middle level) + flex entry detail
// (EntryEditor via LorebookEntryDetail), or a single-pane entries -> entry
// flow with Back below the container breakpoint. The narrow entries list stays
// mounted (stacked grid cell, inert + aria-hidden while the entry detail is
// open) so its search/filter/scroll state survives. Loads book detail + entries
// through the library store (mirror filtered by book_id); book title shows in
// the entries ListPane title; book metadata/delete live in the entries pane
// header action -> LorebookBookDialog (draft/CAS/guard/confirm); no
// page/container chrome of its own.
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import UButton from '@nuxt/ui/components/Button.vue';
import DetailEmpty from '@/components/container/DetailEmpty.vue';
import SplitPaneLayout from '@/components/container/SplitPaneLayout.vue';
import type { PaneDescriptor } from '@/components/container/types';
import { useContainerWidth } from '@/composables/use-container-width';
import {
  findElementByAttributes,
  useNarrowDetailFocus,
} from '@/composables/use-narrow-detail-focus';
import { icons } from '@/design/icons';
import { useCollectionsStore, useDraftsStore, useLibraryStore } from '@/stores';
import type { Book, EntryRecord } from '@/contracts/wire.generated';
import { entityDisplayName } from '@/shared/entities';
import type { SurfaceContext } from '@/surfaces/types';
import LorebookBookDialog from './LorebookBookDialog.vue';
import LorebookEntriesPane from './LorebookEntriesPane.vue';
import LorebookEntryDetail from './LorebookEntryDetail.vue';
import { entryDraftKey } from './lorebook-helpers';

const props = withDefaults(
  defineProps<{ context?: SurfaceContext; bulkDeleteCap?: number; narrow?: boolean }>(),
  { bulkDeleteCap: undefined, narrow: undefined },
);

const library = useLibraryStore();
const collections = useCollectionsStore();
const drafts = useDraftsStore();
const router = useRouter();

const bookId = computed(() => {
  const id = props.context?.entityId;
  return typeof id === 'string' ? id : '';
});

const { target: layoutEl, narrow: detectedNarrow } = useContainerWidth();
const narrowActive = computed<boolean>(() => props.narrow ?? detectedNarrow.value);

const bookDetail = ref<Book | null>(null);
const bookDialogOpen = ref(false);
const bookDeleted = ref(false);
const loading = ref(false);
const reloading = ref(false);
const loadError = ref<string | null>(null);

const collectionBook = computed<Book | null>(() => {
  const id = bookId.value;
  if (!id) return null;
  return collections.lorebooks.find((book) => book.id === id) ?? null;
});
const book = computed<Book | null>(() => {
  const detail = bookDetail.value;
  const mirror = collectionBook.value;
  if (!detail) return mirror;
  if (!mirror) return detail;
  return detail.revision >= mirror.revision ? detail : mirror;
});
const bookLabel = computed(
  () => entityDisplayName(book.value ?? {}) || bookId.value,
);
const bookRevision = computed(() => book.value?.revision ?? 0);

const entries = computed<EntryRecord[]>(() =>
  bookId.value ? library.entriesForBook(bookId.value) : [],
);
const selectedEntryId = computed(() => library.viewFor('lorebooks').selectedEntryId);
const selectedEntry = computed<EntryRecord | null>(() => {
  const id = selectedEntryId.value;
  if (!id) return null;
  return entries.value.find((entry) => entry.id === id) ?? null;
});

const panes = computed<PaneDescriptor[]>(() => [
  { id: 'entries', title: 'Entries', minWidth: 300, maxWidth: 420 },
  { id: 'entry', title: 'Entry', minWidth: 320, flex: true },
]);
const paneWidths = ref<number[]>([380, 900]);

const detailEl = ref<HTMLElement | null>(null);
let lastOpenedEntryId: string | null = null;

function fallbackEntryRowOrCreate(): HTMLElement | null {
  const root = layoutEl.value;
  if (!root) return null;
  if (lastOpenedEntryId) {
    const row = findElementByAttributes(root, '[data-lorebook-entry-select]', {
      'data-lorebook-entry-select': lastOpenedEntryId,
    });
    if (row) return row;
  }
  return findElementByAttributes(root, '[data-lorebook-entry-create]');
}

const narrowDetailFocus = useNarrowDetailFocus({
  narrow: () => narrowActive.value,
  open: () => selectedEntry.value !== null,
  detail: detailEl,
  scope: () => layoutEl.value,
  fallback: () => fallbackEntryRowOrCreate(),
});

function onResize(payload: { index: number; widths: number[] }): void {
  paneWidths.value = payload.widths;
}

async function loadBook(id: string, quiet = false): Promise<Book | null> {
  if (!id || bookId.value !== id) return null;
  if (!quiet) loading.value = true;
  loadError.value = null;
  try {
    const detail = await library.loadLorebook(id);
    if (bookId.value !== id) return null;
    if (!detail) {
      const message = library.error?.message ?? 'Failed to load lorebook';
      library.clearError();
      loadError.value = message;
      return null;
    }
    bookDetail.value = detail.lorebook;
    const listed = await library.loadLorebookEntries(id);
    if (bookId.value !== id) return null;
    if (!listed) {
      const message = library.error?.message ?? 'Failed to load lorebook entries';
      library.clearError();
      loadError.value = message;
      return null;
    }
    loadError.value = null;
    return detail.lorebook;
  } finally {
    if (bookId.value === id && !quiet) loading.value = false;
  }
}

async function reloadBook(): Promise<number | null> {
  const id = bookId.value;
  if (!id || reloading.value) return null;
  reloading.value = true;
  try {
    const loaded = await loadBook(id, true);
    return loaded ? loaded.revision : null;
  } finally {
    reloading.value = false;
  }
}

watch(
  bookId,
  (id) => {
    if (id) {
      const current = library.viewFor('lorebooks').selectedEntryId;
      if (current && !library.entriesForBook(id).some((entry) => entry.id === current)) {
        library.selectEntry('lorebooks', null);
      }
    } else {
      library.selectEntry('lorebooks', null);
    }
    bookDetail.value = null;
    bookDialogOpen.value = false;
    bookDeleted.value = false;
    loadError.value = null;
    library.clearError();
    if (id) void loadBook(id);
  },
  { immediate: true },
);

function openBookDialog(): void {
  if (!book.value || bookDeleted.value) return;
  library.clearError();
  bookDialogOpen.value = true;
}

function onBookDialogOpen(open: boolean): void {
  if (!open) bookDialogOpen.value = false;
}

function onBookSaved(updated: Book): void {
  bookDetail.value = updated;
}

function onBookDeleted(deletedId: string): void {
  bookDialogOpen.value = false;
  bookDetail.value = null;
  bookDeleted.value = true;
  library.selectEntry('lorebooks', null);
  library.selectRecord('lorebooks', null);
  for (const entry of library.entriesForBook(deletedId)) {
    const key = entryDraftKey(entry.id);
    if (drafts.drafts[key]) drafts.close(key, { discard: true });
  }
  try {
    void Promise.resolve(
      router.push({ name: 'library', params: { kind: 'lorebooks' } }),
    ).catch(() => undefined);
  } catch {
    // Navigation is best-effort when the host window has no library route.
  }
}

function onSelectEntry(entryId: string | null): void {
  if (entryId !== null) {
    lastOpenedEntryId = entryId;
    narrowDetailFocus.activate();
  }
  library.selectEntry('lorebooks', entryId);
}

async function onCancelEntry(): Promise<void> {
  const id = selectedEntryId.value;
  if (id) {
    const key = entryDraftKey(id);
    if (drafts.drafts[key]) {
      const proceed = await drafts.requestLeave([key]);
      if (!proceed) return;
      if (drafts.drafts[key]) {
        if (drafts.isDirty(key)) return;
        drafts.close(key);
      }
    }
  }
  library.selectEntry('lorebooks', null);
}
</script>

<template>
  <DetailEmpty v-if="!bookId" text="Select a lorebook to open its editor." />
  <DetailEmpty
    v-else-if="bookDeleted"
    data-lorebook-book-deleted
    text="Lorebook was deleted. Select another lorebook."
  />
  <div
    v-else
    ref="layoutEl"
    data-lorebook-editor
    :data-lorebook-id="bookId"
    :data-lorebook-layout="narrowActive ? 'narrow' : 'split'"
    class="flex min-h-0 min-w-0 flex-1 flex-col"
  >
    <template v-if="narrowActive">
      <div class="grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-1">
        <div
          data-lorebook-narrow-list
          class="col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col"
          :inert="selectedEntry ? true : undefined"
          :aria-hidden="selectedEntry ? 'true' : undefined"
        >
          <LorebookEntriesPane
            :book-id="bookId"
            :book-label="bookLabel"
            :entries="entries"
            :selected-entry-id="selectedEntryId"
            :book-revision="bookRevision"
            :loading="loading"
            :reloading="reloading"
            :load-error="loadError"
            :reload-book="reloadBook"
            :bulk-delete-cap="bulkDeleteCap"
            full-width
            @select="onSelectEntry"
            @edit-book="openBookDialog"
          />
        </div>
        <div
          v-if="selectedEntry"
          ref="detailEl"
          data-lorebook-narrow-detail
          tabindex="-1"
          class="relative z-10 col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col bg-default"
        >
          <div class="flex shrink-0 items-center gap-2 border-b border-default px-2 py-1">
            <UButton
              data-lorebook-entry-back
              :icon="icons.chevronLeft"
              label="Back to entries"
              color="neutral"
              variant="ghost"
              size="sm"
              class="min-h-11"
              @click="onCancelEntry"
            />
          </div>
          <div class="min-h-0 min-w-0 flex-1 overflow-hidden">
            <LorebookEntryDetail
              :key="selectedEntry.id"
              :book-id="bookId"
              :entry="selectedEntry"
              @cancel="onCancelEntry"
            />
          </div>
        </div>
      </div>
    </template>
    <SplitPaneLayout v-else :panes="panes" :widths="paneWidths" @resize="onResize">
      <template #pane-0>
        <LorebookEntriesPane
          :book-id="bookId"
          :book-label="bookLabel"
          :entries="entries"
          :selected-entry-id="selectedEntryId"
          :book-revision="bookRevision"
          :loading="loading"
          :reloading="reloading"
          :load-error="loadError"
          :reload-book="reloadBook"
          :bulk-delete-cap="bulkDeleteCap"
          full-width
          @select="onSelectEntry"
          @edit-book="openBookDialog"
        />
      </template>
      <template #pane-1>
        <LorebookEntryDetail
          v-if="selectedEntry"
          :key="selectedEntry.id"
          :book-id="bookId"
          :entry="selectedEntry"
          @cancel="onCancelEntry"
        />
        <DetailEmpty v-else text="Select an entry to edit." />
      </template>
    </SplitPaneLayout>
  </div>

  <LorebookBookDialog
    v-if="bookDialogOpen && book && !bookDeleted"
    :open="bookDialogOpen"
    :book="book"
    :entry-count="entries.length"
    @update:open="onBookDialogOpen"
    @saved="onBookSaved"
    @deleted="onBookDeleted"
  />
</template>
