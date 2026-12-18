<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Button, Dialog, InputText, Listbox, Message, Skeleton, Tag } from 'openvue';
import { chatBookKey, useChatLorebooksStore } from '@/stores';
import type { UiError } from '@/stores';
import type { EntryRecord } from '@/contracts/wire.generated';
import type { SurfaceContext } from '@/surfaces';
import { isPlainObject } from '../collections/collection-helpers';
import LoreEntrySpecEditor from '../lorebook/LoreEntrySpecEditor.vue';
import { useLorebookEntryDraft } from '../lorebook/useLorebookEntryDraft';
import type { LorebookEntryDraftBackend } from '../lorebook/useLorebookEntryDraft';
import {
  conditionSummary,
  entrySpec,
  entryTitle,
  isEntryConflictError,
  parseOptionalInt,
  specRecord,
  validateLoreEntryDraft,
} from '../lorebook/lorebook-helpers';
import LorePanel from './LorePanel.vue';
import { useSurfaceChat } from './useSurfaceChat';

// Lorebook surface for chat lorebook context: exposes chat-scoped lorebook
// book/entry management (list/create/rename/delete books, entry draft editor
// over the chat lorebook store with revision CAS + conflict recovery) and
// reuses the shared read-only lore quick view. Profile library lorebooks stay
// in the library workspace.

const props = defineProps<{ context?: SurfaceContext }>();

const router = useRouter();
const { resolvedChatId, activeMatches } = useSurfaceChat(props.context);
const chatLorebooks = useChatLorebooksStore();

/**
 * Adapts the chat lorebook store to the shared entry-draft backend contract:
 * entries are EntryRecord-compatible; create fills required position; update
 * always sends the full strict body `{expected_revision,key,position,spec}`.
 */
function createChatEntryBackend(
  chatId: () => string | null,
  store: ReturnType<typeof useChatLorebooksStore>,
): LorebookEntryDraftBackend {
  return {
    entryById: (bookId, entryId) => {
      const id = chatId();
      return id ? store.entryById(id, bookId, entryId) : undefined;
    },
    loadEntries: (bookId, force) => {
      const id = chatId();
      return id ? store.loadBook(id, bookId, force) : Promise.resolve(null);
    },
    getError: (bookId) => {
      const id = chatId();
      return id ? store.bookError(id, bookId) : null;
    },
    createEntry: (bookId, body) => {
      const id = chatId();
      if (!id) return Promise.resolve(null);
      const existing = store.entriesFor(id, bookId);
      const nextPosition = existing.reduce((max, entry) => Math.max(max, entry.position), -1) + 1;
      const position =
        typeof body.position === 'number' && Number.isFinite(body.position)
          ? Math.trunc(body.position)
          : nextPosition;
      return store.createEntry(id, bookId, { key: body.key, position, spec: body.spec });
    },
    updateEntry: (bookId, entryId, body) => {
      const id = chatId();
      if (!id) return Promise.resolve(null);
      const existing = store.entryById(id, bookId, entryId);
      return store.updateEntry(id, bookId, entryId, {
        expected_revision: body.expected_revision ?? existing?.revision ?? 0,
        key: body.key ?? existing?.key ?? '',
        position: body.position ?? existing?.position ?? 0,
        spec: body.spec ?? existing?.spec ?? {},
      });
    },
  };
}

const draftCtl = useLorebookEntryDraft(
  createChatEntryBackend(() => resolvedChatId.value, chatLorebooks),
);

const readOnly = computed(() => !activeMatches.value);

// --- Chat books ------------------------------------------------------------

const selectedBookId = ref<string | null>(null);
const createBookName = ref('');
const renameText = ref('');
const actionError = ref<string | null>(null);
const bookBusy = ref(false);
const bookDeleteArmed = ref(false);

const books = computed(() => {
  const chatId = resolvedChatId.value;
  return chatId ? chatLorebooks.booksFor(chatId) : [];
});

const selectedBook = computed(() => {
  const chatId = resolvedChatId.value;
  const bookId = selectedBookId.value;
  return chatId && bookId ? chatLorebooks.bookById(chatId, bookId) : undefined;
});

const listLoading = computed(() => {
  const chatId = resolvedChatId.value;
  return Boolean(chatId && chatLorebooks.listLoading[chatId] === true);
});
const listError = computed<UiError | null>(() => {
  const chatId = resolvedChatId.value;
  return chatId ? chatLorebooks.listError(chatId) : null;
});
const bookLoading = computed(() => {
  const chatId = resolvedChatId.value;
  const bookId = selectedBookId.value;
  return Boolean(chatId && bookId && chatLorebooks.bookLoading[chatBookKey(chatId, bookId)] === true);
});
const bookError = computed<UiError | null>(() => {
  const chatId = resolvedChatId.value;
  const bookId = selectedBookId.value;
  return chatId && bookId ? chatLorebooks.bookError(chatId, bookId) : null;
});
const bookErrorConflict = computed(() => isEntryConflictError(bookError.value));

const entries = computed<EntryRecord[]>(() => {
  const chatId = resolvedChatId.value;
  const bookId = selectedBookId.value;
  if (!chatId || !bookId) return [];
  return chatLorebooks.entriesFor(chatId, bookId);
});

function setCreateBookName(value: string | null | undefined): void {
  createBookName.value = value ?? '';
}
function setRenameText(value: string | null | undefined): void {
  renameText.value = value ?? '';
}

function dismissActionError(): void {
  actionError.value = null;
}
function dismissEntryActionError(): void {
  entryActionError.value = null;
}

function retryList(): void {
  const chatId = resolvedChatId.value;
  if (!chatId) return;
  chatLorebooks.clearError(chatId);
  void chatLorebooks.loadBooks(chatId, true);
}
function dismissListError(): void {
  const chatId = resolvedChatId.value;
  if (chatId) chatLorebooks.clearError(chatId);
}
function retryBook(): void {
  const chatId = resolvedChatId.value;
  const bookId = selectedBookId.value;
  if (!chatId || !bookId) return;
  chatLorebooks.clearError(chatId, bookId);
  void chatLorebooks.loadBook(chatId, bookId, true);
}
function dismissBookError(): void {
  const chatId = resolvedChatId.value;
  const bookId = selectedBookId.value;
  if (chatId && bookId) chatLorebooks.clearError(chatId, bookId);
}

// --- Dirty draft guard -----------------------------------------------------

const guardOpen = ref(false);
const guardLabel = ref('');
const guardError = ref<string | null>(null);
const guardBusy = ref(false);
let guardPending: (() => void | Promise<void>) | null = null;

const draft = computed(() => draftCtl.draft.value);
const draftValue = computed<Record<string, unknown>>(() => {
  const value = draft.value?.value;
  return isPlainObject(value) ? value : {};
});
const draftKey = computed(() =>
  typeof draftValue.value.key === 'string' ? draftValue.value.key : '',
);
const draftPosition = computed(() => {
  const position = draftValue.value.position;
  return typeof position === 'number' && Number.isFinite(position) ? String(position) : '';
});
const draftSpec = computed<Record<string, unknown>>(() => {
  const spec = draftValue.value.spec;
  return isPlainObject(spec) ? spec : {};
});
const draftError = computed<UiError | null>(() => draft.value?.error ?? null);
const draftConflict = computed(
  () => Boolean(draft.value?.conflict) || isEntryConflictError(draftError.value),
);
const draftIssues = computed(() =>
  draft.value ? validateLoreEntryDraft(draftValue.value).slice(0, 4) : [],
);

function draftDirty(): boolean {
  return Boolean(draft.value?.dirty);
}

function runOrGuard(action: () => void | Promise<void>, label: string): void {
  if (!draftDirty()) {
    void action();
    return;
  }
  guardPending = action;
  guardLabel.value = label;
  guardError.value = null;
  guardOpen.value = true;
}

async function guardSaveAndContinue(): Promise<void> {
  const bookId = selectedBookId.value;
  if (!bookId || guardBusy.value) return;
  guardBusy.value = true;
  guardError.value = null;
  try {
    const result = await draftCtl.save(bookId);
    if (!result.ok) {
      guardError.value = result.error?.message ?? result.reason ?? 'Save failed';
      return;
    }
    const action = guardPending;
    guardPending = null;
    guardOpen.value = false;
    if (action) await action();
  } finally {
    guardBusy.value = false;
  }
}

function guardDiscardAndContinue(): void {
  if (guardBusy.value) return;
  draftCtl.discard();
  const action = guardPending;
  guardPending = null;
  guardOpen.value = false;
  guardError.value = null;
  if (action) void action();
}

function guardStay(): void {
  guardPending = null;
  guardOpen.value = false;
  guardError.value = null;
}

function onGuardVisible(visible: boolean): void {
  if (!visible) guardStay();
}

// --- Entry draft actions ---------------------------------------------------

const entryDeleteArmed = ref(false);
const entryActionError = ref<string | null>(null);

function setDraftKey(value: string | null | undefined): void {
  draftCtl.setField('key', value ?? '');
}
function setDraftPosition(value: string | null | undefined): void {
  const parsed = parseOptionalInt(value ?? '');
  draftCtl.setField('position', parsed === null ? undefined : parsed);
}
function setDraftSpec(value: Record<string, unknown>): void {
  draftCtl.setField('spec', value);
}

function draftBookId(): string | null {
  return selectedBookId.value;
}

async function saveDraft(): Promise<void> {
  const bookId = draftBookId();
  if (!bookId) return;
  entryActionError.value = null;
  const result = await draftCtl.save(bookId);
  if (!result.ok) {
    entryActionError.value = result.error?.message ?? result.reason ?? 'Save failed';
  }
}

function cancelDraft(): void {
  draftCtl.discard();
  entryDeleteArmed.value = false;
  entryActionError.value = null;
  actionError.value = null;
}

async function reloadDraft(): Promise<void> {
  const bookId = draftBookId();
  if (!bookId) return;
  entryActionError.value = null;
  const ok = await draftCtl.reload(bookId);
  if (!ok) entryActionError.value = 'The entry could not be reloaded';
}

async function overwriteDraft(): Promise<void> {
  const bookId = draftBookId();
  if (!bookId) return;
  entryActionError.value = null;
  const result = await draftCtl.overwrite(bookId);
  if (!result.ok) {
    entryActionError.value = result.error?.message ?? result.reason ?? 'Overwrite failed';
  }
}

function armDeleteEntry(): void {
  if (readOnly.value || bookBusy.value) return;
  entryDeleteArmed.value = true;
}
function cancelDeleteEntry(): void {
  entryDeleteArmed.value = false;
}

async function deleteDraftEntry(): Promise<void> {
  const chatId = resolvedChatId.value;
  const bookId = selectedBookId.value;
  const entryId = draft.value?.entityId ?? null;
  if (!chatId || !bookId || !entryId || readOnly.value || bookBusy.value) return;
  bookBusy.value = true;
  entryActionError.value = null;
  try {
    const ok = await chatLorebooks.deleteEntry(chatId, bookId, entryId);
    if (ok) {
      entryDeleteArmed.value = false;
      draftCtl.discard();
    }
  } finally {
    bookBusy.value = false;
  }
}

// --- Book actions ----------------------------------------------------------

function applyBookSwitch(bookId: string | null): void {
  selectedBookId.value = bookId;
  renameText.value = '';
  bookDeleteArmed.value = false;
  draftCtl.discard();
  entryDeleteArmed.value = false;
  entryActionError.value = null;
  actionError.value = null;
  const chatId = resolvedChatId.value;
  if (chatId && bookId) void chatLorebooks.ensureBook(chatId, bookId);
}

function bookLabel(book: { id: string; name?: string }): string {
  return book.name || book.id;
}

function onBookListSelect(value: unknown): void {
  if (typeof value === 'string') selectBook(value);
}

function selectBook(bookId: string): void {
  if (bookId === selectedBookId.value) return;
  actionError.value = null;
  runOrGuard(() => applyBookSwitch(bookId), 'Switching lorebook');
}

async function loadChatBooks(chatId: string): Promise<void> {
  const loaded = await chatLorebooks.ensureBooks(chatId);
  if (resolvedChatId.value !== chatId) return;
  const list = loaded ?? chatLorebooks.booksFor(chatId);
  if (selectedBookId.value && !list.some((book) => book.id === selectedBookId.value)) {
    applyBookSwitch(null);
  }
}

async function createBook(): Promise<void> {
  const chatId = resolvedChatId.value;
  if (!chatId || readOnly.value || bookBusy.value) return;
  const name = createBookName.value.trim();
  actionError.value = null;
  if (name.length === 0) {
    actionError.value = 'Book name is required';
    return;
  }
  bookBusy.value = true;
  try {
    const created = await chatLorebooks.createBook(chatId, name);
    if (!created) return;
    createBookName.value = '';
    applyBookSwitch(created.id);
  } finally {
    bookBusy.value = false;
  }
}

async function renameSelectedBook(): Promise<void> {
  const chatId = resolvedChatId.value;
  const book = selectedBook.value;
  if (!chatId || !book || readOnly.value || bookBusy.value) return;
  const name = renameText.value.trim();
  actionError.value = null;
  if (name.length === 0) {
    actionError.value = 'Book name is required';
    return;
  }
  if (name === book.name) return;
  bookBusy.value = true;
  try {
    const updated = await chatLorebooks.updateBook(chatId, book.id, {
      name,
      expected_revision: book.revision,
    });
    if (updated) renameText.value = updated.name;
  } finally {
    bookBusy.value = false;
  }
}

function armDeleteBook(): void {
  if (readOnly.value || bookBusy.value) return;
  bookDeleteArmed.value = true;
}
function cancelDeleteBook(): void {
  bookDeleteArmed.value = false;
}

async function confirmDeleteBook(): Promise<void> {
  const chatId = resolvedChatId.value;
  const book = selectedBook.value;
  if (!chatId || !book || readOnly.value || bookBusy.value) return;
  bookBusy.value = true;
  actionError.value = null;
  try {
    const ok = await chatLorebooks.deleteBook(chatId, book.id, book.revision);
    if (ok) {
      bookDeleteArmed.value = false;
      applyBookSwitch(null);
    }
  } finally {
    bookBusy.value = false;
  }
}

function openEntry(entryId: string): void {
  const bookId = selectedBookId.value;
  if (!bookId) return;
  entryActionError.value = null;
  runOrGuard(() => {
    entryDeleteArmed.value = false;
    if (!draftCtl.beginEdit(bookId, entryId)) {
      const chatId = resolvedChatId.value;
      entryActionError.value =
        (chatId ? chatLorebooks.bookError(chatId, bookId)?.message : null) ??
        'The selected entry is no longer available';
    }
  }, 'Opening entry');
}

function startCreateEntry(): void {
  if (!selectedBookId.value || readOnly.value) return;
  entryActionError.value = null;
  runOrGuard(() => {
    entryDeleteArmed.value = false;
    draftCtl.startCreate();
  }, 'Creating new entry');
}

function entryDisplayTitle(entry: EntryRecord): string {
  return entryTitle(entry as unknown as Record<string, unknown>);
}
function entryEnabled(entry: EntryRecord): boolean {
  return entrySpec(entry).enabled !== false;
}
function entryCondition(entry: EntryRecord): string {
  return conditionSummary(specRecord(entry.spec));
}

// --- Lifecycle -------------------------------------------------------------

watch(
  resolvedChatId,
  (next, prev) => {
    if (next === prev) return;
    applyBookSwitch(null);
    if (next) void loadChatBooks(next);
  },
);

watch(
  () => `${selectedBook.value?.id ?? ''}:${selectedBook.value?.name ?? ''}`,
  () => {
    renameText.value = selectedBook.value?.name ?? '';
  },
  { immediate: true },
);

onMounted(() => {
  if (resolvedChatId.value) void loadChatBooks(resolvedChatId.value);
});

function openLibrary(): void {
  void router.push('/library/lorebook');
}
</script>

<template>
  <div class="lorebook-surface u-col u-gap-2 u-grow u-scroll-y" style="padding: 0.55rem">
    <header class="u-flex u-gap-2" style="align-items: center; justify-content: space-between; flex-wrap: wrap">
      <strong style="font-size: 0.9rem">Lorebook</strong>
      <Button label="Open lorebook library" size="small" text @click="openLibrary" />
    </header>

    <section class="u-col u-gap-2 chat-lore-section" aria-label="Chat lorebooks">
      <div class="u-flex u-gap-2" style="align-items: center; justify-content: space-between; flex-wrap: wrap">
        <h3 class="chat-lore-heading">Chat lorebooks</h3>
        <span v-if="resolvedChatId" class="u-muted chat-lore-hint">chat {{ resolvedChatId }}</span>
      </div>

      <Message v-if="!resolvedChatId" severity="info" :closable="false">
        Open a chat to manage its lorebooks.
      </Message>

      <template v-else>
        <Message v-if="readOnly" severity="info" :closable="false">
          This view is pinned to chat {{ resolvedChatId }}, which is not the active chat in this
          window. Chat lorebooks are read-only here; open that chat to edit them.
        </Message>

        <Message v-if="actionError" severity="error" :closable="false">
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <span>{{ actionError }}</span>
            <Button label="Dismiss" size="small" text @click="dismissActionError" />
          </div>
        </Message>

        <Message v-if="listError" severity="error" :closable="false">
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <span>{{ listError.message }}</span>
            <Button label="Retry" size="small" text @click="retryList" />
            <Button label="Dismiss" size="small" text @click="dismissListError" />
          </div>
        </Message>

        <div class="u-flex u-gap-2" style="align-items: flex-end; flex-wrap: wrap">
          <div class="u-col u-gap-1" style="flex: 1 1 12rem; min-width: 0">
            <label class="chat-lore-label" for="surface-chat-lorebook-new-name">New chat lorebook</label>
            <InputText
              id="surface-chat-lorebook-new-name"
              :model-value="createBookName"
              aria-label="New chat lorebook name"
              placeholder="New lorebook name"
              :disabled="readOnly || bookBusy"
              fluid
              @update:model-value="setCreateBookName"
            />
          </div>
          <Button
            label="Create book"
            size="small"
            :disabled="readOnly || bookBusy"
            :loading="bookBusy"
            @click="createBook"
          />
        </div>

        <div v-if="listLoading && books.length === 0" class="u-col u-gap-1">
          <Skeleton width="55%" height="1.1rem" />
          <Skeleton width="70%" height="1.1rem" />
        </div>
        <div v-else-if="books.length === 0" class="u-muted chat-lore-hint">
          No chat lorebooks yet.
        </div>
        <Listbox
          v-else
          class="chat-lore-books"
          :model-value="selectedBookId"
          :options="books"
          :option-label="bookLabel"
          option-value="id"
          data-key="id"
          :meta-key-selection="true"
          aria-label="Chat lorebook list"
          scroll-height="14rem"
          @update:model-value="onBookListSelect"
        >
          <template #option="{ option: book }">
            <div
              class="chat-lore-book u-flex u-gap-2"
              style="align-items: center; flex-wrap: wrap; width: 100%"
            >
              <Button
                :label="book.name || book.id"
                size="small"
                :severity="book.id === selectedBookId ? 'primary' : 'secondary'"
                :text="book.id !== selectedBookId"
                @click.stop="selectBook(book.id)"
              />
              <span class="u-muted chat-lore-hint">rev {{ book.revision }}</span>
            </div>
          </template>
        </Listbox>

        <div
          v-if="selectedBook"
          class="u-col u-gap-2 chat-lore-book-detail"
          :aria-label="`Manage lorebook ${selectedBook.name}`"
        >
          <div class="u-flex u-gap-2" style="align-items: flex-end; flex-wrap: wrap">
            <div class="u-col u-gap-1" style="flex: 1 1 12rem; min-width: 0">
              <label class="chat-lore-label" for="surface-chat-lorebook-rename">Rename lorebook</label>
              <InputText
                id="surface-chat-lorebook-rename"
                :model-value="renameText"
                aria-label="Rename chat lorebook"
                :disabled="readOnly || bookBusy"
                fluid
                @update:model-value="setRenameText"
              />
            </div>
            <Button
              label="Save name"
              size="small"
              :disabled="readOnly || bookBusy"
              @click="renameSelectedBook"
            />
            <Button
              v-if="!bookDeleteArmed"
              label="Delete book"
              size="small"
              severity="danger"
              text
              :disabled="readOnly || bookBusy"
              @click="armDeleteBook"
            />
          </div>

          <Message v-if="bookDeleteArmed" severity="warn" :closable="false">
            <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <span>Delete "{{ selectedBook.name }}" and all of its entries?</span>
              <Button
                label="Confirm delete book"
                size="small"
                severity="danger"
                :disabled="readOnly || bookBusy"
                @click="confirmDeleteBook"
              />
              <Button label="Cancel" size="small" text @click="cancelDeleteBook" />
            </div>
          </Message>

          <div class="u-flex u-gap-2" style="align-items: center; justify-content: space-between; flex-wrap: wrap">
            <strong class="chat-lore-subheading">Entries</strong>
            <Button
              label="New entry"
              size="small"
              :disabled="readOnly || bookBusy"
              @click="startCreateEntry"
            />
          </div>

          <Message v-if="bookError" severity="error" :closable="false">
            <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <span>{{ bookError.message }}</span>
              <Button
                :label="bookErrorConflict ? 'Reload' : 'Retry'"
                size="small"
                text
                @click="retryBook"
              />
              <Button label="Dismiss" size="small" text @click="dismissBookError" />
            </div>
          </Message>

          <div v-if="bookLoading && entries.length === 0" class="u-col u-gap-1">
            <Skeleton width="45%" height="1rem" />
            <Skeleton width="70%" height="1rem" />
          </div>
          <div v-else-if="entries.length === 0" class="u-muted chat-lore-hint">
            No entries in this lorebook.
          </div>
          <ul v-else class="u-col u-gap-1" style="list-style: none; margin: 0; padding: 0" aria-label="Chat lorebook entries">
            <li
              v-for="entry in entries"
              :key="entry.id"
              class="chat-lore-entry u-flex u-gap-2"
              style="align-items: center; flex-wrap: wrap"
            >
              <strong class="u-truncate" style="font-size: 0.82rem">{{ entryDisplayTitle(entry) }}</strong>
              <Tag
                :value="entryEnabled(entry) ? 'Enabled' : 'Disabled'"
                :severity="entryEnabled(entry) ? 'success' : 'secondary'"
              />
              <Tag :value="`pos ${entry.position}`" severity="secondary" />
              <span class="u-muted chat-lore-hint">{{ entryCondition(entry) }}</span>
              <Button
                label="Edit"
                size="small"
                text
                :aria-label="`Edit ${entryDisplayTitle(entry)}`"
                @click="openEntry(entry.id)"
              />
            </li>
          </ul>

          <div v-if="draft" class="u-col u-gap-2 chat-lore-editor">
            <div class="u-flex u-gap-2" style="align-items: center; justify-content: space-between; flex-wrap: wrap">
              <strong class="chat-lore-subheading">
                {{ draft.entityId ? `Edit entry ${draft.entityId}` : 'New entry' }}
              </strong>
              <Tag v-if="draft.dirty" value="Unsaved changes" severity="warn" />
            </div>

            <Message v-if="entryActionError" severity="error" :closable="false">
              <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                <span>{{ entryActionError }}</span>
                <Button label="Dismiss" size="small" text @click="dismissEntryActionError" />
              </div>
            </Message>

            <Message v-if="draftError" severity="error" :closable="false">
              <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                <span>{{ draftError.message }}</span>
                <template v-if="draftConflict">
                  <Button label="Reload" size="small" @click="reloadDraft" />
                  <Button label="Overwrite" size="small" severity="danger" @click="overwriteDraft" />
                </template>
              </div>
            </Message>

            <div class="u-flex u-gap-2" style="align-items: flex-end; flex-wrap: wrap">
              <div class="u-col u-gap-1" style="flex: 1 1 12rem; min-width: 0">
                <label class="chat-lore-label" for="surface-chat-entry-key">Key</label>
                <InputText
                  id="surface-chat-entry-key"
                  :model-value="draftKey"
                  aria-label="Entry key"
                  :disabled="readOnly || !draft || draft.saving"
                  fluid
                  @update:model-value="setDraftKey"
                />
              </div>
              <div class="u-col u-gap-1" style="flex: 0 1 7rem; min-width: 0">
                <label class="chat-lore-label" for="surface-chat-entry-position">Position (optional)</label>
                <InputText
                  id="surface-chat-entry-position"
                  type="number"
                  :model-value="draftPosition"
                  aria-label="Entry position"
                  :disabled="readOnly || !draft || draft.saving"
                  fluid
                  @update:model-value="setDraftPosition"
                />
              </div>
            </div>

            <Message v-if="draft.dirty && draftIssues.length > 0" severity="warn" :closable="false">
              <ul class="chat-lore-issues">
                <li v-for="(issue, index) in draftIssues" :key="`${issue.path}:${index}`">
                  {{ issue.message }}
                </li>
              </ul>
            </Message>

            <LoreEntrySpecEditor
              :model-value="draftSpec"
              :disabled="readOnly || !draft || draft.saving"
              @update:model-value="setDraftSpec"
            />

            <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <Button
                label="Save entry"
                size="small"
                :disabled="readOnly || !draft || !draft.dirty || draft.saving"
                :loading="draft.saving"
                @click="saveDraft"
              />
              <Button label="Cancel" size="small" text :disabled="draft.saving" @click="cancelDraft" />
              <Button
                v-if="draft.entityId && !entryDeleteArmed"
                label="Delete entry"
                size="small"
                severity="danger"
                text
                :disabled="readOnly || bookBusy || draft.saving"
                @click="armDeleteEntry"
              />
            </div>

            <Message v-if="entryDeleteArmed && draft.entityId" severity="warn" :closable="false">
              <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                <span>Delete this entry from the chat lorebook?</span>
                <Button
                  label="Confirm delete entry"
                  size="small"
                  severity="danger"
                  :disabled="readOnly || bookBusy"
                  @click="deleteDraftEntry"
                />
                <Button label="Cancel" size="small" text @click="cancelDeleteEntry" />
              </div>
            </Message>
          </div>
        </div>
      </template>
    </section>

    <LorePanel :context="context" :hide-surface-links="true" />

    <Dialog
      :visible="guardOpen"
      :header="guardLabel || 'Unsaved entry changes'"
      :modal="true"
      :dismissable-mask="false"
      :draggable="false"
      :style="{ width: 'min(28rem, 95vw)' }"
      @update:visible="onGuardVisible"
    >
      <div class="u-col u-gap-2">
        <Message severity="warn" :closable="false">
          This entry has unsaved changes.
        </Message>
        <Message v-if="guardError" severity="error" :closable="false">{{ guardError }}</Message>
        <div class="u-flex u-gap-2" style="justify-content: flex-end; flex-wrap: wrap">
          <Button label="Stay" size="small" text @click="guardStay" />
          <Button
            label="Discard and continue"
            size="small"
            severity="danger"
            @click="guardDiscardAndContinue"
          />
          <Button
            label="Save and continue"
            size="small"
            :loading="guardBusy"
            @click="guardSaveAndContinue"
          />
        </div>
      </div>
    </Dialog>
  </div>
</template>

<style scoped>
.lorebook-surface {
  min-width: 0;
  min-height: 0;
}
.chat-lore-section,
.chat-lore-book-detail,
.chat-lore-editor {
  min-width: 0;
}
.chat-lore-heading {
  margin: 0;
  font-size: 0.78rem;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.chat-lore-subheading {
  font-size: 0.8rem;
}
.chat-lore-label {
  font-size: 0.76rem;
  font-weight: 600;
}
.chat-lore-hint {
  font-size: 0.73rem;
}
.chat-lore-book-detail,
.chat-lore-editor {
  padding: 0.5rem 0.6rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.22));
  border-radius: 8px;
}
.chat-lore-entry {
  padding: 0.35rem 0.45rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.18));
  border-radius: 6px;
  min-width: 0;
}
.chat-lore-issues {
  margin: 0;
  padding-left: 1.1rem;
  font-size: 0.75rem;
}
</style>
