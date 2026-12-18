<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import {
  Button,
  Dialog,
  Fieldset,
  InputText,
  Message,
  Panel,
  Select,
  Skeleton,
  Tag,
  Textarea,
  ToggleSwitch,
  useConfirm,
  useToast,
} from 'openvue';
import {
  chatBookKey,
  useChatLorebooksStore,
  useChatStore,
  useCollectionsStore,
  useLorebookStore,
} from '@/stores';
import type { StarredPatchInput } from '@/stores';
import type {
  EntryRecord,
  StarredCreateRequestStrict,
  StarredNote,
} from '@/contracts/wire.generated';
import type { SurfaceContext } from '@/surfaces';
import { openOverlay, openSurfaceWindow } from '@/surfaces';
import { formatTimestamp, prettyJson, truncateText } from './surface-utils';
import { loreEntryPreview, loreEntryTitle, loreSpecView } from './lore-helpers';
import { useSurfaceChat } from './useSurfaceChat';

// Starred lorebook notes surface: pins over chat G1 lorebook entries (no fixed
// cap; no second content store). Quick-create makes a transient, ignore-budget,
// always-on tail entry in the chat Notes lorebook (editable scratchpad that
// never affects the prefix cache) promotable to normal lore by clearing those
// overrides. Dangling pins resolve `missing` and are remove-only. Attach/scope
// label chat and profile book entries; edit/reorder/toggle/remove pins and open
// the lorebook surface. All writes go through chat store starred actions.

const props = defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const collections = useCollectionsStore();
const lorebook = useLorebookStore();
const chatLorebooks = useChatLorebooksStore();
const confirm = useConfirm();
const toast = useToast();
const { resolvedChatId, activeMatches, ensureChat } = useSurfaceChat(props.context);

const loading = ref(false);
const busy = ref(false);
const actionError = ref<string | null>(null);
const localNotes = ref<StarredNote[] | null>(null);

const readOnly = computed(() => !activeMatches.value);

function sortNotes(list: readonly StarredNote[]): StarredNote[] {
  return [...list].sort(
    (a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

const notes = computed<StarredNote[]>(() => {
  const list = activeMatches.value ? chat.starred : (localNotes.value ?? []);
  return sortNotes(list);
});
const error = computed(() => chat.starredError);

// --- Add quick note ---------------------------------------------------------

const newTitle = ref('');
const newText = ref('');
const newComment = ref('');

function setNewTitle(value: string | null | undefined): void {
  newTitle.value = value ?? '';
}
function setNewText(value: string | null | undefined): void {
  newText.value = value ?? '';
}
function setNewComment(value: string | null | undefined): void {
  newComment.value = value ?? '';
}

async function addNote(): Promise<void> {
  if (readOnly.value || busy.value) return;
  const title = newTitle.value.trim();
  const text = newText.value.trim();
  if (title.length === 0) {
    actionError.value = 'Add a note title first';
    return;
  }
  if (text.length === 0) {
    actionError.value = 'Add note text first';
    return;
  }
  busy.value = true;
  actionError.value = null;
  try {
    const payload: StarredCreateRequestStrict = {
      entry_id: '',
      lorebook_id: '',
      book_scope: '',
      title,
      text,
      comment: newComment.value.trim(),
      enabled: true,
    };
    const note = await chat.createStarred(payload);
    if (!note) {
      actionError.value = chat.starredError?.message ?? 'Failed to add starred note';
      return;
    }
    newTitle.value = '';
    newText.value = '';
    newComment.value = '';
    await refreshChatLorebooks();
    toast.add({
      severity: 'success',
      summary: 'Starred note added',
      detail: note.title || note.id,
      life: 2200,
      group: 'starred',
    });
  } finally {
    busy.value = false;
  }
}

// --- Attach existing lorebook entry ----------------------------------------

type AttachScope = 'profile' | 'chat';

const attachBookValue = ref<string | null>(null);
const attachScope = ref<AttachScope | null>(null);
const attachBookId = ref<string | null>(null);
const attachEntryId = ref<string | null>(null);
const attachComment = ref('');

function encodeBookOption(scope: AttachScope, bookId: string): string {
  return `${scope}:${encodeURIComponent(bookId)}`;
}

function decodeBookOption(value: string): { scope: AttachScope; bookId: string } | null {
  const index = value.indexOf(':');
  if (index <= 0) return null;
  const scope = value.slice(0, index);
  if (scope !== 'profile' && scope !== 'chat') return null;
  try {
    const bookId = decodeURIComponent(value.slice(index + 1));
    return bookId.length > 0 ? { scope, bookId } : null;
  } catch {
    return null;
  }
}

const bookOptions = computed(() => {
  const options: Array<{ value: string; label: string }> = [];
  const chatId = resolvedChatId.value;
  if (chatId) {
    for (const book of chatLorebooks.booksFor(chatId)) {
      options.push({
        value: encodeBookOption('chat', book.id),
        label: `${book.name || book.id} (chat)`,
      });
    }
  }
  for (const book of collections.listFor('lorebooks')) {
    const name = String(book.name ?? book.id);
    const home = typeof book.home === 'string' && book.home ? ` [${book.home}]` : '';
    options.push({
      value: encodeBookOption('profile', book.id),
      label: `${name}${home} (profile)`,
    });
  }
  return options;
});

const attachLoading = computed<boolean>(() => {
  const scope = attachScope.value;
  const bookId = attachBookId.value;
  const chatId = resolvedChatId.value;
  if (!scope || !bookId) return false;
  if (scope === 'chat') {
    return Boolean(chatId && chatLorebooks.bookLoading[chatBookKey(chatId, bookId)] === true);
  }
  return lorebook.loading[bookId] === true;
});
const attachError = computed<{ message: string } | null>(() => {
  const scope = attachScope.value;
  const bookId = attachBookId.value;
  const chatId = resolvedChatId.value;
  if (!scope || !bookId) return null;
  if (scope === 'chat') return chatId ? chatLorebooks.bookError(chatId, bookId) : null;
  return lorebook.errors[bookId] ?? null;
});
const attachEntryOptions = computed(() => {
  const scope = attachScope.value;
  const bookId = attachBookId.value;
  if (!scope || !bookId) return [];
  const entries: EntryRecord[] =
    scope === 'chat'
      ? resolvedChatId.value
        ? chatLorebooks.entriesFor(resolvedChatId.value, bookId)
        : []
      : lorebook.getEntries(bookId);
  return entries.map((entry) => ({
    value: entry.id,
    label: `${loreEntryTitle(entry)} (${entry.id})`,
  }));
});

function onAttachBookChange(value: unknown): void {
  const raw = typeof value === 'string' && value.length > 0 ? value : null;
  const parsed = raw ? decodeBookOption(raw) : null;
  attachBookValue.value = raw;
  attachScope.value = parsed?.scope ?? null;
  attachBookId.value = parsed?.bookId ?? null;
  attachEntryId.value = null;
  actionError.value = null;
  if (!parsed) return;
  if (parsed.scope === 'chat') {
    const chatId = resolvedChatId.value;
    if (chatId) void chatLorebooks.ensureBook(chatId, parsed.bookId);
    return;
  }
  void lorebook.loadEntries(parsed.bookId);
}
function onAttachEntrySelect(value: unknown): void {
  attachEntryId.value = typeof value === 'string' && value.length > 0 ? value : null;
}
function setAttachComment(value: string | null | undefined): void {
  attachComment.value = value ?? '';
}

function reloadAttachBook(): void {
  const scope = attachScope.value;
  const bookId = attachBookId.value;
  if (!scope || !bookId) return;
  if (scope === 'chat') {
    const chatId = resolvedChatId.value;
    if (chatId) void chatLorebooks.loadBook(chatId, bookId, true);
    return;
  }
  void lorebook.loadEntries(bookId, true);
}

function lookupEntry(
  scope: AttachScope,
  bookId: string,
  entryId: string,
): EntryRecord | undefined {
  if (scope === 'chat') {
    const chatId = resolvedChatId.value;
    return chatId ? chatLorebooks.entryById(chatId, bookId, entryId) : undefined;
  }
  return lorebook.entryById(bookId, entryId);
}

function resolvedEntry(note: StarredNote): EntryRecord | undefined {
  if (!note.lorebook_id || !note.entry_id) return undefined;
  if (note.book_scope === 'chat') {
    return lookupEntry('chat', note.lorebook_id, note.entry_id);
  }
  if (note.book_scope === 'profile') {
    return lookupEntry('profile', note.lorebook_id, note.entry_id);
  }
  return undefined;
}

async function refreshChatLorebooks(): Promise<void> {
  const id = resolvedChatId.value;
  if (!id) return;
  await chatLorebooks.loadBooks(id, true);
  const bookIds = new Set<string>();
  for (const note of notes.value) {
    if (note.book_scope === 'chat' && note.lorebook_id) bookIds.add(note.lorebook_id);
  }
  await Promise.all([...bookIds].map((bookId) => chatLorebooks.loadBook(id, bookId, true)));
}

async function attachEntry(): Promise<void> {
  if (readOnly.value || busy.value) return;
  const scope = attachScope.value;
  const bookId = attachBookId.value;
  const entryId = attachEntryId.value;
  if (!scope || !bookId || !entryId) {
    actionError.value = 'Pick a lorebook and entry to attach';
    return;
  }
  const entry = lookupEntry(scope, bookId, entryId);
  busy.value = true;
  actionError.value = null;
  try {
    const payload: StarredCreateRequestStrict = {
      entry_id: entryId,
      lorebook_id: bookId,
      book_scope: scope,
      title: entry ? loreEntryTitle(entry) : '',
      text: '',
      comment: attachComment.value.trim(),
      enabled: true,
    };
    const note = await chat.createStarred(payload);
    if (!note) {
      actionError.value = chat.starredError?.message ?? 'Failed to attach lore entry';
      return;
    }
    attachEntryId.value = null;
    attachComment.value = '';
    await refreshChatLorebooks();
    toast.add({
      severity: 'success',
      summary: 'Lore entry attached',
      detail: note.title || entryId,
      life: 2200,
      group: 'starred',
    });
  } finally {
    busy.value = false;
  }
}

// --- Edit dialog ------------------------------------------------------------

const editOpen = ref(false);
const editingId = ref<string | null>(null);
const editTitle = ref('');
const editText = ref('');
const editComment = ref('');
const editSaving = ref(false);
const editError = ref<string | null>(null);

const editingNote = computed<StarredNote | null>(
  () => notes.value.find((note) => note.id === editingId.value) ?? null,
);
const canEditContent = computed(() => editingNote.value?.book_scope === 'chat');

function isMissing(note: StarredNote | null): boolean {
  return note?.missing === true;
}

function setEditTitle(value: string | null | undefined): void {
  editTitle.value = value ?? '';
}
function setEditText(value: string | null | undefined): void {
  editText.value = value ?? '';
}
function setEditComment(value: string | null | undefined): void {
  editComment.value = value ?? '';
}

function openEdit(note: StarredNote): void {
  if (isMissing(note)) return;
  editingId.value = note.id;
  editTitle.value = note.title ?? '';
  editText.value = note.text ?? '';
  editComment.value = note.comment ?? '';
  editError.value = null;
  editOpen.value = true;
}

function onEditVisible(visible: boolean): void {
  if (!visible) editOpen.value = false;
}

async function saveEdit(): Promise<void> {
  const id = editingId.value;
  if (!id || editSaving.value) return;
  const original = notes.value.find((note) => note.id === id);
  if (!original) {
    editError.value = 'This note is no longer available';
    return;
  }
  const patch: StarredPatchInput = { expected_revision: original.revision };
  if (original.book_scope === 'chat') {
    const title = editTitle.value.trim();
    const text = editText.value.trim();
    if (title !== (original.title ?? '').trim()) {
      if (title.length === 0) {
        editError.value = 'Title must not be blank';
        return;
      }
      patch.title = title;
    }
    if (text !== (original.text ?? '').trim()) {
      if (text.length === 0) {
        editError.value = 'Text must not be blank';
        return;
      }
      patch.text = text;
    }
  }
  const comment = editComment.value;
  if (comment !== (original.comment ?? '')) patch.comment = comment;
  if (Object.keys(patch).length === 1) {
    editOpen.value = false;
    return;
  }
  editSaving.value = true;
  editError.value = null;
  try {
    const updated = await chat.updateStarred(id, patch);
    if (!updated) {
      editError.value = chat.starredError?.message ?? 'Failed to save starred note';
      return;
    }
    editOpen.value = false;
    await refreshChatLorebooks();
    toast.add({
      severity: 'success',
      summary: 'Starred note saved',
      detail: updated.title || updated.id,
      life: 2200,
      group: 'starred',
    });
  } finally {
    editSaving.value = false;
  }
}

// --- Row actions ------------------------------------------------------------

async function onToggleEnabled(note: StarredNote, value: boolean | string): Promise<void> {
  if (readOnly.value || busy.value || isMissing(note)) return;
  const enabled = value === true;
  if (enabled === note.enabled) return;
  actionError.value = null;
  const updated = await chat.updateStarred(note.id, {
    enabled,
    expected_revision: note.revision,
  });
  if (!updated) actionError.value = chat.starredError?.message ?? 'Failed to update note';
  else await refreshChatLorebooks();
}

function removeNote(note: StarredNote): void {
  const label = note.title || note.id;
  confirm.require({
    header: 'Remove starred note',
    message: `Remove "${label}" from starred notes? The underlying lorebook entry stays in its lorebook.`,
    acceptLabel: 'Remove',
    rejectLabel: 'Cancel',
    accept: () => {
      void (async () => {
        const ok = await chat.deleteStarred(note.id, note.revision);
        if (!ok) {
          actionError.value = chat.starredError?.message ?? 'Failed to remove note';
          return;
        }
        await refreshChatLorebooks();
        toast.add({
          severity: 'success',
          summary: 'Starred note removed',
          detail: label,
          life: 2200,
          group: 'starred',
        });
      })();
    },
  });
}

function canPromote(note: StarredNote): boolean {
  if (note.book_scope !== 'chat' || isMissing(note)) return false;
  const entry = resolvedEntry(note);
  if (!entry) return false;
  const view = loreSpecView(entry.spec);
  return view.transient || view.ignoreBudget;
}

async function promoteNote(note: StarredNote): Promise<void> {
  if (readOnly.value || busy.value || !canPromote(note)) return;
  busy.value = true;
  actionError.value = null;
  try {
    const updated = await chat.updateStarred(note.id, {
      promote: true,
      expected_revision: note.revision,
    });
    if (!updated) {
      actionError.value = chat.starredError?.message ?? 'Failed to promote note';
      return;
    }
    await refreshChatLorebooks();
    toast.add({
      severity: 'success',
      summary: 'Promoted to normal lore',
      detail: updated.title || updated.id,
      life: 2200,
      group: 'starred',
    });
  } finally {
    busy.value = false;
  }
}

async function moveNote(note: StarredNote, delta: -1 | 1): Promise<void> {
  if (readOnly.value || busy.value || isMissing(note)) return;
  const ids = notes.value.map((entry) => entry.id);
  const index = ids.indexOf(note.id);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= ids.length) return;
  const next = [...ids];
  const [moved] = next.splice(index, 1);
  if (moved === undefined) return;
  next.splice(target, 0, moved);
  busy.value = true;
  actionError.value = null;
  try {
    const result = await chat.reorderStarred(next);
    if (!result) actionError.value = chat.starredError?.message ?? 'Failed to reorder notes';
    else await refreshChatLorebooks();
  } finally {
    busy.value = false;
  }
}

// --- Underlying entry fields dialog -----------------------------------------

const fieldsOpen = ref(false);
const fieldsNote = ref<StarredNote | null>(null);

function openFields(note: StarredNote): void {
  fieldsNote.value = note;
  fieldsOpen.value = true;
}

function onFieldsVisible(visible: boolean): void {
  if (!visible) fieldsOpen.value = false;
}

const fieldsJson = computed(() => {
  const note = fieldsNote.value;
  if (!note) return '';
  return prettyJson({
    note: {
      id: note.id,
      entry_id: note.entry_id,
      lorebook_id: note.lorebook_id,
      book_scope: note.book_scope,
      position: note.position,
      enabled: note.enabled,
      title: note.title,
      text: note.text,
      missing: note.missing,
      comment: note.comment,
      revision: note.revision,
      created_at: note.created_at,
      updated_at: note.updated_at,
    },
    entry: resolvedEntry(note) ?? null,
  });
});

function lorebookContextFor(note: StarredNote): SurfaceContext {
  const ctx: SurfaceContext = { surfaceId: 'lorebook' };
  if (resolvedChatId.value) ctx.chatId = resolvedChatId.value;
  const extra: Record<string, string> = {};
  if (note.entry_id) extra.entryId = note.entry_id;
  if (note.lorebook_id) extra.lorebookId = note.lorebook_id;
  if (Object.keys(extra).length > 0) ctx.extra = extra;
  return ctx;
}

function openLorebook(note: StarredNote, host: 'overlay' | 'window'): void {
  const ctx = lorebookContextFor(note);
  if (host === 'overlay') openOverlay('lorebook', ctx);
  else openSurfaceWindow('lorebook', ctx);
}

function openChatLorebook(host: 'overlay' | 'window'): void {
  const ctx: SurfaceContext = { surfaceId: 'lorebook' };
  if (resolvedChatId.value) ctx.chatId = resolvedChatId.value;
  if (host === 'overlay') openOverlay('lorebook', ctx);
  else openSurfaceWindow('lorebook', ctx);
}

// --- Lifecycle --------------------------------------------------------------

async function refresh(): Promise<void> {
  const id = resolvedChatId.value;
  if (!id) return;
  loading.value = true;
  actionError.value = null;
  try {
    const opened = await ensureChat();
    const [notesResult] = await Promise.all([
      chat.loadStarred(id),
      chatLorebooks.ensureBooks(id),
    ]);
    if (!opened) localNotes.value = notesResult;
  } finally {
    loading.value = false;
  }
}

async function loadNoteEntries(): Promise<void> {
  const chatId = resolvedChatId.value;
  const profileIds = new Set<string>();
  const chatBookIds = new Set<string>();
  for (const note of notes.value) {
    if (!note.lorebook_id) continue;
    if (note.book_scope === 'profile' && !resolvedEntry(note)) {
      profileIds.add(note.lorebook_id);
    } else if (note.book_scope === 'chat' && chatId && !resolvedEntry(note)) {
      chatBookIds.add(note.lorebook_id);
    }
  }
  const tasks: Promise<unknown>[] = [...profileIds].map((bookId) => lorebook.loadEntries(bookId));
  if (chatId && chatBookIds.size > 0) {
    tasks.push(chatLorebooks.ensureBooks(chatId));
    for (const bookId of chatBookIds) tasks.push(chatLorebooks.ensureBook(chatId, bookId));
  }
  await Promise.all(tasks);
}

watch(
  () =>
    notes.value
      .map(
        (note) =>
          `${note.id}:${note.book_scope}:${note.lorebook_id}:${note.entry_id}:${note.updated_at}:${note.revision}`,
      )
      .join('|'),
  () => {
    void loadNoteEntries();
  },
);

watch(resolvedChatId, (next, prev) => {
  if (next !== prev) void refresh();
});

onMounted(async () => {
  await refresh();
  await collections.ensureLoaded('lorebooks');
  await loadNoteEntries();
});

function noteEntrySummary(note: StarredNote): string {
  const parts: string[] = [];
  if (isMissing(note)) {
    parts.push('missing lorebook entry');
    parts.push('remove-only');
    parts.push(`updated ${formatTimestamp(note.updated_at)}`);
    return parts.join(' - ');
  }
  const scope = note.book_scope || 'entry';
  if (note.book_scope === 'chat' || note.book_scope === 'profile') {
    const entry = resolvedEntry(note);
    if (entry) {
      const view = loreSpecView(entry.spec);
      parts.push(view.transient ? 'transient' : 'normal');
      parts.push(view.ignoreBudget ? 'ignores budget' : 'budgeted');
      parts.push(view.enabled === false ? 'disabled' : 'enabled');
      if (view.priority !== null) parts.push(`priority ${view.priority}`);
      const keywords = view.keywords;
      if (keywords.length > 0) parts.push(`keywords: ${keywords.join(', ')}`);
    } else {
      parts.push(`${note.book_scope} lorebook entry`);
    }
  } else {
    parts.push(scope);
  }
  parts.push(`updated ${formatTimestamp(note.updated_at)}`);
  return parts.join(' - ');
}

function noteSpecTags(note: StarredNote): { transient: boolean; ignoreBudget: boolean } {
  const entry = resolvedEntry(note);
  if (!entry) return { transient: false, ignoreBudget: false };
  const view = loreSpecView(entry.spec);
  return { transient: view.transient, ignoreBudget: view.ignoreBudget };
}

function noteTextPreview(note: StarredNote): string {
  if (isMissing(note)) return 'Underlying lorebook entry is missing. Remove this pin to clean it up.';
  const entry = resolvedEntry(note);
  const body = note.text.length > 0 ? note.text : entry ? loreEntryPreview(entry) : '';
  return truncateText(body, 180);
}
</script>

<template>
  <section class="starred-panel u-col u-gap-3 u-grow u-scroll-y" style="padding: 0.55rem" aria-label="Starred notes panel">
    <header class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap; justify-content: space-between">
      <div class="u-flex u-gap-2" style="align-items: center; min-width: 0">
        <strong class="u-truncate">Starred notes</strong>
        <span v-if="resolvedChatId" class="u-muted" style="font-size: 0.78rem">
          chat {{ resolvedChatId }}
        </span>
      </div>
      <div class="u-flex u-gap-1" style="align-items: center">
        <Button
          label="Open lorebook"
          size="small"
          text
          @click="openChatLorebook('overlay')"
        />
        <Button
          label="Pop out lorebook"
          size="small"
          text
          @click="openChatLorebook('window')"
        />
        <Button
          label="Refresh"
          size="small"
          text
          :loading="loading || chat.starredLoading"
          :disabled="!resolvedChatId"
          @click="refresh"
        />
      </div>
    </header>

    <Message v-if="!resolvedChatId" severity="info" :closable="false">
      Open a chat to manage its starred notes.
    </Message>

    <template v-else>
      <Message v-if="readOnly" severity="info" :closable="false">
        This view is pinned to chat {{ resolvedChatId }}, which is not the active chat in this
        window. Notes are read-only here; open that chat to edit them.
      </Message>

      <Message v-if="actionError" severity="error" :closable="false">{{ actionError }}</Message>
      <Message v-if="error" severity="error" :closable="false">{{ error.message }}</Message>

      <div v-if="(loading || chat.starredLoading) && notes.length === 0" class="u-col u-gap-2">
        <Skeleton width="100%" height="3.5rem" />
        <Skeleton width="100%" height="3.5rem" />
      </div>

      <div v-else-if="notes.length === 0" class="u-muted starred-empty">
        No starred notes yet. Quick notes are transient, ignore-budget, always-on tail lore entries
        attached to this chat; promote them to normal lore by clearing those overrides.
      </div>

      <div v-else class="u-col u-gap-2">
        <Panel
          v-for="(note, index) in notes"
          :key="note.id"
          class="starred-note"
          role="article"
          :header="note.title || 'Quick Note'"
        >
          <template #header>
            <div class="u-col" style="min-width: 0; gap: 0.1rem">
              <strong class="u-truncate" style="font-size: 0.84rem">
                {{ note.title || 'Quick Note' }}
              </strong>
              <span class="u-muted" style="font-size: 0.72rem">
                {{ noteEntrySummary(note) }}
              </span>
            </div>
          </template>
          <template #icons>
            <ToggleSwitch
              :model-value="note.enabled"
              :disabled="readOnly || busy || isMissing(note)"
              :aria-label="`Enable ${note.title || note.id}`"
              @update:model-value="onToggleEnabled(note, $event)"
            />
          </template>
          <div class="u-col u-gap-2">
            <p v-if="noteTextPreview(note)" class="starred-text">{{ noteTextPreview(note) }}</p>
            <p v-if="note.comment" class="u-muted starred-comment">{{ note.comment }}</p>

            <div class="u-flex u-gap-1" style="flex-wrap: wrap; align-items: center">
              <Tag
                :value="note.enabled ? 'Enabled' : 'Disabled'"
                :severity="note.enabled ? 'success' : 'secondary'"
              />
              <Tag v-if="isMissing(note)" value="Missing" severity="danger" />
              <Tag :value="note.book_scope || 'entry'" severity="secondary" />
              <Tag
                v-if="note.entry_id"
                :value="`entry ${note.entry_id}`"
                severity="secondary"
              />
              <Tag
                v-if="noteSpecTags(note).transient"
                value="Transient"
                severity="info"
              />
              <Tag
                v-if="noteSpecTags(note).ignoreBudget"
                value="Ignore budget"
                severity="warn"
              />
            </div>

            <div class="u-flex u-gap-1" style="flex-wrap: wrap; align-items: center">
              <Button
                v-if="canPromote(note)"
                label="Promote to lore"
                size="small"
                text
                :disabled="readOnly || busy"
                :aria-label="`Promote ${note.title || note.id} to normal lore`"
                @click="promoteNote(note)"
              />
              <Button
                label="Edit"
                size="small"
                text
                :disabled="readOnly || busy || isMissing(note)"
                :aria-label="`Edit ${note.title || note.id}`"
                @click="openEdit(note)"
              />
              <Button
                label="Fields"
                size="small"
                text
                :aria-label="`Show lorebook fields for ${note.title || note.id}`"
                @click="openFields(note)"
              />
              <Button
                label="Move up"
                size="small"
                text
                :disabled="readOnly || busy || isMissing(note) || index === 0"
                :aria-label="`Move ${note.title || note.id} up`"
                @click="moveNote(note, -1)"
              />
              <Button
                label="Move down"
                size="small"
                text
                :disabled="readOnly || busy || isMissing(note) || index === notes.length - 1"
                :aria-label="`Move ${note.title || note.id} down`"
                @click="moveNote(note, 1)"
              />
              <Button
                label="Remove"
                size="small"
                text
                severity="danger"
                :disabled="readOnly || busy"
                :aria-label="`Remove ${note.title || note.id}`"
                @click="removeNote(note)"
              />
            </div>
          </div>
        </Panel>
      </div>

      <Fieldset legend="Add note" :toggleable="true">
        <div class="u-col u-gap-2">
          <label class="starred-label" for="starred-new-title">Title</label>
          <InputText
            id="starred-new-title"
            :model-value="newTitle"
            aria-label="Note title"
            :disabled="readOnly || busy"
            fluid
            @update:model-value="setNewTitle"
          />
          <label class="starred-label" for="starred-new-text">Text</label>
          <Textarea
            id="starred-new-text"
            :model-value="newText"
            aria-label="Note text"
            :auto-resize="true"
            rows="3"
            :disabled="readOnly || busy"
            fluid
            @update:model-value="setNewText"
          />
          <label class="starred-label" for="starred-new-comment">Comment (optional)</label>
          <InputText
            id="starred-new-comment"
            :model-value="newComment"
            aria-label="Note comment"
            :disabled="readOnly || busy"
            fluid
            @update:model-value="setNewComment"
          />
          <div>
            <Button
              label="Add note"
              size="small"
              :disabled="readOnly || busy"
              :loading="busy"
              @click="addNote"
            />
          </div>
          <span class="u-muted starred-hint">
            New notes create a transient, ignore-budget, always-on tail entry in this chat's Notes
            lorebook. Promote to normal lore to clear the transient/ignore-budget overrides.
          </span>
        </div>
      </Fieldset>

      <Fieldset legend="Attach existing lorebook entry" :toggleable="true" :collapsed="true">
        <div class="u-col u-gap-2">
          <label class="starred-label" for="starred-attach-book">Lorebook</label>
          <Select
            input-id="starred-attach-book"
            :model-value="attachBookValue"
            :options="bookOptions"
            option-label="label"
            option-value="value"
            placeholder="Pick a lorebook"
            :show-clear="true"
            :disabled="readOnly || busy"
            fluid
            @update:model-value="onAttachBookChange"
          />
          <label class="starred-label" for="starred-attach-entry">Entry</label>
          <Select
            input-id="starred-attach-entry"
            :model-value="attachEntryId"
            :options="attachEntryOptions"
            option-label="label"
            option-value="value"
            placeholder="Pick an entry"
            :show-clear="true"
            :loading="attachLoading"
            :disabled="readOnly || busy || !attachBookId || attachLoading"
            fluid
            @update:model-value="onAttachEntrySelect"
          />
          <label class="starred-label" for="starred-attach-comment">Comment (optional)</label>
          <InputText
            id="starred-attach-comment"
            :model-value="attachComment"
            aria-label="Attach comment"
            :disabled="readOnly || busy"
            fluid
            @update:model-value="setAttachComment"
          />
          <Message v-if="attachError" severity="error" :closable="false">
            <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <span>{{ attachError.message }}</span>
              <Button label="Retry" size="small" text @click="reloadAttachBook" />
            </div>
          </Message>
          <span
            v-else-if="attachBookId && !attachLoading && attachEntryOptions.length === 0"
            class="u-muted starred-hint"
          >
            This lorebook has no entries.
          </span>
          <div>
            <Button
              label="Attach entry"
              size="small"
              :disabled="readOnly || busy || !attachBookId || !attachEntryId || attachLoading"
              :loading="busy"
              @click="attachEntry"
            />
          </div>
          <span class="u-muted starred-hint">
            Entries load from chat and profile lorebooks; attaching references the existing entry
            without creating or mutating lore data.
          </span>
        </div>
      </Fieldset>
    </template>

    <Dialog
      :visible="editOpen"
      header="Edit starred note"
      :modal="true"
      :dismissable-mask="false"
      :draggable="false"
      :style="{ width: 'min(30rem, 95vw)' }"
      @update:visible="onEditVisible"
    >
      <div class="u-col u-gap-2">
        <Message v-if="editingNote && !canEditContent" severity="info" :closable="false">
          This note references a profile library lorebook entry; title and text come from the entry
          and can only be edited in the lorebook. Comment and enabled stay editable here.
        </Message>
        <Message v-if="editingNote && isMissing(editingNote)" severity="warn" :closable="false">
          This pin is missing its underlying entry and is remove-only.
        </Message>
        <label class="starred-label" for="starred-edit-title">Title</label>
        <InputText
          id="starred-edit-title"
          :model-value="editTitle"
          aria-label="Note title"
          :disabled="!canEditContent"
          fluid
          @update:model-value="setEditTitle"
        />
        <label class="starred-label" for="starred-edit-text">Text</label>
        <Textarea
          id="starred-edit-text"
          :model-value="editText"
          aria-label="Note text"
          :auto-resize="true"
          rows="4"
          :disabled="!canEditContent"
          fluid
          @update:model-value="setEditText"
        />
        <label class="starred-label" for="starred-edit-comment">Comment</label>
        <InputText
          id="starred-edit-comment"
          :model-value="editComment"
          aria-label="Note comment"
          fluid
          @update:model-value="setEditComment"
        />
        <Message v-if="editError" severity="error" :closable="false">{{ editError }}</Message>
        <span class="u-muted starred-hint">
          Saving updates the underlying chat lorebook entry fields and invalidates the prompt like
          any lore edit.
        </span>
        <div class="u-flex u-gap-2" style="justify-content: flex-end">
          <Button label="Cancel" size="small" text @click="editOpen = false" />
          <Button label="Save" size="small" :loading="editSaving" @click="saveEdit" />
        </div>
      </div>
    </Dialog>

    <Dialog
      :visible="fieldsOpen"
      header="Underlying lorebook fields"
      :modal="true"
      :dismissable-mask="true"
      :draggable="false"
      :style="{ width: 'min(38rem, 95vw)' }"
      @update:visible="onFieldsVisible"
    >
      <div v-if="fieldsNote" class="u-col u-gap-2">
        <p class="u-muted starred-hint" style="margin: 0">
          {{ noteEntrySummary(fieldsNote) }}
        </p>
        <pre class="starred-raw">{{ fieldsJson }}</pre>
        <div class="u-flex u-gap-2" style="flex-wrap: wrap">
          <Button
            label="Open lorebook surface"
            size="small"
            @click="openLorebook(fieldsNote, 'overlay')"
          />
          <Button
            label="Pop out lorebook"
            size="small"
            text
            @click="openLorebook(fieldsNote, 'window')"
          />
        </div>
        <p class="u-muted starred-hint" style="margin: 0">
          Starred notes are pins over ordinary lorebook entries. Quick notes are transient,
          ignore-budget, always-on tail entries (editable scratchpad) promotable to normal lore;
          chat-scope entries live in the chat lorebook and library entries stay in their profile
          lorebook. Missing pins are remove-only.
        </p>
      </div>
    </Dialog>
  </section>
</template>

<style scoped>
.starred-panel {
  min-width: 0;
  min-height: 0;
}
.starred-empty {
  padding: 0.75rem 0.25rem;
  font-size: 0.84rem;
}
.starred-note {
  min-width: 0;
}
.starred-text {
  margin: 0;
  font-size: 0.8rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.starred-comment {
  margin: 0;
  font-size: 0.75rem;
  overflow-wrap: anywhere;
}
.starred-label {
  font-size: 0.78rem;
  font-weight: 600;
}
.starred-hint {
  font-size: 0.73rem;
}
.starred-raw {
  margin: 0;
  padding: 0.5rem;
  border-radius: 6px;
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.08));
  font-size: 0.72rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 20rem;
  overflow-y: auto;
}
</style>
