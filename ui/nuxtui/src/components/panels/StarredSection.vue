<script setup lang="ts">
// `chat.lore` Starred section: pins over chat lorebook entries (no second
// content store). Lists notes in `(position, id)` order with status/scope/spec
// badges, quick-creates transient ignore-budget notes, toggles enabled,
// reorders, removes with confirm, promotes transient/ignore-budget chat notes
// to normal lore, and edits chat-scope notes through the shared EntryEditor
// (fed from the underlying chat lorebook entry record; saves via chat entry
// PUT). Profile-scope pins allow enabled toggle + comment edit only; missing
// pins are remove-only. No global/composer Starred controls exist elsewhere.
import { computed, nextTick, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import EntryEditor from './EntryEditor.vue';
import { useEntryLeaveGuard } from '@/composables/use-entry-leave-guard';
import { icons } from '@/design/icons';
import { useChatLoreStore } from '@/stores';
import type { ChatLorebookEntry, StarredNote } from '@/contracts/wire.generated';
import type { EntryEditorOutput, EntryEditorValue } from '@/composables/entry-form';
import {
  ENTRY_CONFLICT_MESSAGE,
  buildEntryUpdateBody,
  buildStarredCommentPatch,
  buildStarredCreatePayload,
  buildStarredEnabledPatch,
  buildStarredPromotePatch,
  canPromoteStarredNote,
  findChatEntryForNote,
  starredNoteBadges,
  starredReorderIds,
  sortStarredNotes,
  validateStarredDraft,
} from './lore-helpers';
import type { LoreBadgeKind } from './lore-helpers';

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

const notes = computed<StarredNote[]>(() => sortStarredNotes(lore.starred ?? []));

const localError = ref<string | null>(null);
const displayError = computed<{ message: string; requestId: string | null } | null>(() => {
  if (localError.value) return { message: localError.value, requestId: null };
  const storeError = props.showError ? lore.error : null;
  if (storeError) return { message: storeError.message, requestId: storeError.requestId ?? null };
  return null;
});

// --- Quick create -----------------------------------------------------------

const newTitle = ref('');
const newText = ref('');
const newComment = ref('');
const createError = ref<string | null>(null);
const creating = ref(false);
const createOpen = ref(false);
const titleInput = ref<{ inputRef?: HTMLInputElement | null } | null>(null);

async function openCreate(): Promise<void> {
  createOpen.value = true;
  await nextTick();
  titleInput.value?.inputRef?.focus();
}

function toText(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

function setNewTitle(value: unknown): void {
  if (creating.value) return;
  newTitle.value = toText(value);
}
function setNewText(value: unknown): void {
  if (creating.value) return;
  newText.value = toText(value);
}
function setNewComment(value: unknown): void {
  if (creating.value) return;
  newComment.value = toText(value);
}

async function createNote(): Promise<void> {
  if (creating.value || busy.value || props.locked) return;
  const validation = validateStarredDraft({ title: newTitle.value, text: newText.value });
  if (validation) {
    createError.value = validation;
    return;
  }
  createError.value = null;
  localError.value = null;
  creating.value = true;
  try {
    const payload = buildStarredCreatePayload({
      title: newTitle.value,
      text: newText.value,
      comment: newComment.value,
      enabled: true,
    });
    const created = await lore.createStarred(payload);
    if (!created) {
      if (!lore.error) createError.value = 'Failed to add starred note';
      return;
    }
    newTitle.value = '';
    newText.value = '';
    newComment.value = '';
    createOpen.value = false;
  } finally {
    creating.value = false;
  }
}

// --- Per-note mutations -----------------------------------------------------

const mutating = ref(false);
const commentSaving = ref(false);
const editorLoading = ref(false);
const editorSaving = ref(false);
const editingNoteId = ref<string | null>(null);
const busy = computed(
  () =>
    creating.value ||
    mutating.value ||
    commentSaving.value ||
    editorLoading.value ||
    editorSaving.value,
);
const ownEditing = computed(() => editingNoteId.value !== null);
// Mutations (viewing excepted) are blocked while another section's editor is
// open, while this section's EntryEditor is open, and while any write is in flight.
const mutationLocked = computed(() => busy.value || props.locked || ownEditing.value);
const formLocked = computed(() => creating.value || props.locked);

function noteLabel(note: StarredNote): string {
  return note.title || note.id;
}

function noteEntry(note: StarredNote): ChatLorebookEntry | undefined {
  return findChatEntryForNote(note, lore.entries ?? []);
}

function noteBadges(note: StarredNote) {
  return starredNoteBadges(note, noteEntry(note) ?? null);
}

function canPromote(note: StarredNote): boolean {
  const book = (lore.books ?? []).find(({ id }) => id === note.lorebook_id);
  return book?.name === 'Notes' && canPromoteStarredNote(note, lore.entries ?? []);
}

function badgeColor(kind: LoreBadgeKind): 'error' | 'success' | 'neutral' | 'info' | 'warning' {
  if (kind === 'missing') return 'error';
  if (kind === 'enabled') return 'success';
  if (kind === 'transient') return 'info';
  if (kind === 'ignore-budget') return 'warning';
  return 'neutral';
}

function badgeAttrs(kind: LoreBadgeKind): Record<string, string> {
  return { [`data-starred-badge-${kind}`]: 'true' };
}

async function toggleNote(note: StarredNote, value: unknown): Promise<void> {
  if (mutationLocked.value || note.missing) return;
  const next = value === true;
  if (next === note.enabled) return;
  localError.value = null;
  mutating.value = true;
  try {
    const updated = await lore.updateStarred(note.id, buildStarredEnabledPatch(note, next));
    if (!updated && !lore.error) localError.value = 'Failed to update starred note';
  } finally {
    mutating.value = false;
  }
}

async function promoteNote(note: StarredNote): Promise<void> {
  if (mutationLocked.value || !canPromote(note)) return;
  localError.value = null;
  mutating.value = true;
  try {
    const book =
      (lore.books ?? []).find(({ name }) => name !== 'Notes') ?? (await lore.createBook('Lorebook'));
    const updated = book && (await lore.updateStarred(note.id, buildStarredPromotePatch(note, book.id)));
    if (!updated && !lore.error) localError.value = 'Failed to promote starred note';
  } finally {
    mutating.value = false;
  }
}

// Chat-scope content edit via EntryEditor (`starred` variant).

async function moveNote(note: StarredNote, direction: 'up' | 'down'): Promise<void> {
  if (mutationLocked.value || note.missing) return;
  const ids = starredReorderIds(notes.value, note.id, direction);
  if (!ids) return;
  localError.value = null;
  mutating.value = true;
  try {
    const result = await lore.reorderStarred(ids);
    if (!result && !lore.error) localError.value = 'Failed to reorder starred notes';
  } finally {
    mutating.value = false;
  }
}

// --- Comment edit (allowed for profile and chat scope) ----------------------

const commentEditId = ref<string | null>(null);
const commentDraft = ref('');

function startCommentEdit(note: StarredNote): void {
  if (mutationLocked.value || note.missing) return;
  commentEditId.value = note.id;
  commentDraft.value = note.comment ?? '';
}

function cancelCommentEdit(): void {
  if (commentSaving.value) return;
  commentEditId.value = null;
  commentDraft.value = '';
}

function setCommentDraft(value: unknown): void {
  if (commentSaving.value) return;
  commentDraft.value = toText(value);
}

async function saveComment(note: StarredNote): Promise<void> {
  if (commentSaving.value || commentEditId.value !== note.id) return;
  if (props.locked || ownEditing.value) return;
  const comment = commentDraft.value.trim();
  if (comment === (note.comment ?? '')) {
    commentEditId.value = null;
    return;
  }
  localError.value = null;
  commentSaving.value = true;
  try {
    const updated = await lore.updateStarred(note.id, buildStarredCommentPatch(note, comment));
    if (!updated) {
      if (!lore.error) localError.value = 'Failed to save starred comment';
      return;
    }
    commentEditId.value = null;
  } finally {
    commentSaving.value = false;
  }
}

// --- Remove confirm ---------------------------------------------------------

const pendingRemove = ref<StarredNote | null>(null);
const removeBusy = ref(false);
const removeError = ref<string | null>(null);

const removeMessage = computed<string>(() => {
  const note = pendingRemove.value;
  if (!note) return '';
  const label = noteLabel(note);
  if (note.missing) {
    return `Remove missing starred note "${label}"? This only removes the pin; there is no underlying lorebook entry to keep.`;
  }
  return `Remove "${label}" from starred notes? The underlying lorebook entry stays in its lorebook.`;
});

function requestRemove(note: StarredNote): void {
  if (mutationLocked.value || removeBusy.value) return;
  pendingRemove.value = note;
  removeError.value = null;
}

function cancelRemove(): void {
  if (removeBusy.value) return;
  pendingRemove.value = null;
  removeError.value = null;
}

function onRemoveOpen(open: boolean): void {
  if (!open) cancelRemove();
}

async function confirmRemove(): Promise<void> {
  const note = pendingRemove.value;
  if (!note || removeBusy.value || props.locked || ownEditing.value) return;
  removeBusy.value = true;
  removeError.value = null;
  try {
    const ok = await lore.deleteStarred(note.id, note.revision);
    if (!ok) {
      removeError.value = lore.error?.message ?? 'Failed to remove starred note';
      return;
    }
    if (editingNoteId.value === note.id) closeEditor();
    pendingRemove.value = null;
  } finally {
    removeBusy.value = false;
  }
}

// --- Chat-scope content edit via EntryEditor (`starred` variant) ------------

const editorValue = ref<EntryEditorValue | null>(null);
const editorBaseline = ref<ChatLorebookEntry | null>(null);
const editorError = ref<string | null>(null);

const editingNote = computed<StarredNote | null>(
  () => notes.value.find((note) => note.id === editingNoteId.value) ?? null,
);

function closeEditor(): void {
  if (editorSaving.value) return;
  const wasEditing = editingNoteId.value !== null;
  editingNoteId.value = null;
  editorValue.value = null;
  editorBaseline.value = null;
  editorError.value = null;
  editorLoading.value = false;
  leaveGuard.release();
  if (wasEditing) emit('update:editing', false);
}

async function openEditor(note: StarredNote): Promise<void> {
  if (busy.value || props.locked || note.missing || note.book_scope !== 'chat') return;
  if (editingNoteId.value !== null) return;
  // Never keep the inline comment form open beside the EntryEditor.
  commentEditId.value = null;
  commentDraft.value = '';
  localError.value = null;
  lore.clearError();
  editorError.value = null;
  editorBaseline.value = null;
  editorValue.value = null;
  editingNoteId.value = note.id;
  emit('update:editing', true);
  const existing = findChatEntryForNote(note, lore.entries ?? []);
  if (existing) {
    editorBaseline.value = { ...existing };
    editorValue.value = { ...existing } as EntryEditorValue;
    return;
  }
  if (!note.lorebook_id || !note.entry_id) {
    editorError.value = 'Underlying chat lorebook entry is unavailable';
    return;
  }
  editorLoading.value = true;
  try {
    const res = await lore.load(props.chatId);
    if (editingNoteId.value !== note.id) return;
    const liveNote = notes.value.find((item) => item.id === note.id) ?? note;
    const fromLive = findChatEntryForNote(liveNote, lore.entries ?? []);
    const fromResponse = findChatEntryForNote(
      liveNote,
      res?.books.flatMap((book) => book.entries ?? []) ?? [],
    );
    const entry = fromLive ?? fromResponse;
    if (entry) {
      editorBaseline.value = { ...entry };
      editorValue.value = { ...entry } as EntryEditorValue;
      editorError.value = null;
    } else {
      editorError.value = 'Underlying chat lorebook entry is unavailable';
    }
  } finally {
    if (editingNoteId.value === note.id) editorLoading.value = false;
  }
}

// Record mirror updates can arrive after the loadBook RPC resolves; adopt the
// entry once it appears while the editor is open and still waiting.
watch(
  () => {
    if (!editingNoteId.value || editorLoading.value || editorValue.value) return null;
    const note = editingNote.value;
    if (!note) return null;
    return findChatEntryForNote(note, lore.entries ?? []) ?? null;
  },
  (entry) => {
    if (!entry) return;
    editorBaseline.value = { ...entry };
    editorValue.value = { ...entry } as EntryEditorValue;
    editorError.value = null;
  },
);

const leaveGuard = useEntryLeaveGuard('starred', () => closeEditor());

watch(editorValue, (value) => {
  const id = editingNoteId.value;
  if (!value || !id) return;
  leaveGuard.track(id, value, async (output) => {
    await saveEditor(output);
    if (editingNoteId.value !== null) {
      throw { message: editorError.value ?? lore.error?.message ?? 'Failed to save starred note', code: 'save_failed' };
    }
  });
});

async function saveEditor(output: EntryEditorOutput): Promise<void> {
  if (editorSaving.value) return;
  const note = editingNote.value;
  if (!note) {
    closeEditor();
    return;
  }
  const entry = findChatEntryForNote(note, lore.entries ?? []) ?? editorBaseline.value;
  if (!entry) {
    editorError.value = 'Underlying chat lorebook entry is unavailable';
    return;
  }
  editorSaving.value = true;
  editorError.value = null;
  localError.value = null;
  try {
    const updated = await lore.updateEntry(
      note.lorebook_id,
      note.entry_id,
      buildEntryUpdateBody(entry, output, (editorBaseline.value ?? entry).revision),
    );
    if (!updated) {
      if (lore.error?.code === 'conflict') {
        lore.clearError();
        editorBaseline.value = null; // the next save knows about the other change
        editorError.value = ENTRY_CONFLICT_MESSAGE;
      } else if (!lore.error) editorError.value = 'Failed to save starred note';
      return;
    }
    editorSaving.value = false;
    closeEditor();
  } finally {
    editorSaving.value = false;
  }
}

// Close the inline comment editor when another section's editor takes over.
watch(
  () => props.locked,
  (locked) => {
    if (!locked) return;
    if (commentEditId.value !== null && !commentSaving.value) {
      commentEditId.value = null;
      commentDraft.value = '';
    }
  },
);

// --- Error recovery ---------------------------------------------------------

async function retry(): Promise<void> {
  localError.value = null;
  lore.clearError();
  await lore.load(props.chatId);
}

function dismissError(): void {
  localError.value = null;
  lore.clearError();
}
</script>

<template>
  <section
    data-starred-section
    class="flex min-w-0 flex-col gap-3"
    aria-label="Starred notes"
  >
    <div class="flex min-h-7 items-center justify-between gap-2">
      <h2 class="text-sm font-semibold text-highlighted">Starred notes</h2>
      <UButton
        v-if="!createOpen"
        data-starred-create-open
        :icon="icons.plus"
        label="Add note"
        size="xs"
        color="neutral"
        variant="outline"
        class="touch-target"
        :disabled="formLocked"
        @click="openCreate"
      />
    </div>

    <UCard
      v-if="createOpen"
      as="form"
      data-starred-create-form
      :ui="{ body: 'flex min-w-0 flex-col gap-3 p-3 sm:p-3' }"
      class="min-w-0"
      novalidate
      @submit.prevent="createNote"
    >
      <h3 class="text-sm font-semibold text-highlighted">Add quick note</h3>
      <UAlert
        v-if="createError"
        data-starred-create-error
        color="error"
        variant="subtle"
        :title="createError"
        role="alert"
      />
      <div class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-3">
      <UFormField label="Title" name="title">
        <UInput
          ref="titleInput"
          data-starred-new-title
          :model-value="newTitle"
          :disabled="formLocked"
          placeholder="Quick note title"
          class="w-full"
          @update:model-value="setNewTitle"
        />
      </UFormField>
      <UFormField label="Comment" name="comment">
        <UInput
          data-starred-new-comment
          :model-value="newComment"
          :disabled="formLocked"
          placeholder="Optional"
          class="w-full"
          @update:model-value="setNewComment"
        />
      </UFormField>
      </div>
      <UFormField label="Text" name="text">
        <UTextarea
          data-starred-new-text
          :model-value="newText"
          :rows="3"
          :disabled="formLocked"
          placeholder="Note text"
          class="w-full"
          @update:model-value="setNewText"
        />
      </UFormField>
      <div class="flex flex-wrap items-center gap-2">
        <UButton
          data-starred-create
          label="Add note"
          size="sm"
          class="touch-target touch-square"
          :disabled="formLocked"
          :loading="creating"
          @click="createNote"
        />
        <UButton
          data-starred-create-cancel
          label="Cancel"
          size="sm"
          color="neutral"
          variant="ghost"
          class="touch-target touch-square"
          :disabled="creating"
          @click="createOpen = false"
        />
      </div>
    </UCard>

    <UAlert
      v-if="displayError"
      data-starred-error
      color="error"
      variant="subtle"
      :title="displayError.message"
      :description="displayError.requestId ? `Request ID: ${displayError.requestId}` : undefined"
      role="alert"
    >
      <template #actions>
        <UButton
          data-starred-error-retry
          label="Retry"
          size="xs"
          color="error"
          variant="outline"
          :disabled="busy"
          @click="retry"
         class="touch-target touch-square"/>
        <UButton
          data-starred-error-dismiss
          label="Dismiss"
          size="xs"
          color="neutral"
          variant="ghost"
          @click="dismissError"
         class="touch-target touch-square"/>
      </template>
    </UAlert>

    <div
      v-if="lore.loading && notes.length === 0"
      data-starred-loading
      aria-busy="true"
      class="flex flex-col gap-2"
    >
      <USkeleton class="h-16 w-full" />
      <USkeleton class="h-16 w-full" />
    </div>
    <p v-else-if="notes.length === 0" data-starred-empty class="text-sm text-muted">
      Short notes the model sees on every turn of this chat, outside the lore budget. Promote one
      to turn it into a normal lorebook entry.
    </p>
    <ul v-else class="flex min-w-0 flex-col gap-2">
      <li
        v-for="(note, index) in notes"
        :key="note.id"
        class="min-w-0"
      >
        <UCard
        :data-starred-note="note.id"
        :data-starred-missing="note.missing ? 'true' : 'false'"
        :ui="{ body: 'flex min-w-0 flex-col gap-2 p-3 sm:p-3' }"
        class="min-w-0 bg-elevated"
      >
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div class="flex min-w-0 flex-col gap-1">
            <h3 class="break-words text-sm font-semibold text-highlighted">
              {{ note.title || 'Quick Note' }}
            </h3>
            <div class="flex flex-wrap items-center gap-1">
              <UBadge
                v-for="badge in noteBadges(note)"
                :key="badge.kind"
                v-bind="badgeAttrs(badge.kind)"
                :data-starred-badge="badge.kind"
                :label="badge.label"
                :color="badgeColor(badge.kind)"
                variant="subtle"
                size="sm"
              />
            </div>
          </div>
          <USwitch
            v-if="!note.missing"
            data-starred-toggle
            :model-value="note.enabled"
            :disabled="mutationLocked"
            :aria-label="`Enable ${noteLabel(note)}`"
            @update:model-value="toggleNote(note, $event)"
          />
        </div>

        <p v-if="note.missing" data-starred-missing-text class="text-xs text-muted">
          Underlying lorebook entry is missing. Remove this pin to clean it up.
        </p>
        <p
          v-else-if="note.text"
          data-starred-text
          class="whitespace-pre-wrap break-words text-sm text-default"
        >
          {{ note.text }}
        </p>
        <p
          v-if="note.comment"
          data-starred-comment
          class="whitespace-pre-wrap break-words text-xs text-muted"
        >
          {{ note.comment }}
        </p>

        <div
          v-if="commentEditId === note.id && !props.locked && !ownEditing"
          data-starred-comment-form
          class="flex flex-wrap items-center gap-2"
        >
          <UInput
            data-starred-comment-input
            :model-value="commentDraft"
            :disabled="commentSaving"
            aria-label="Note comment"
            class="min-w-0 flex-1"
            @update:model-value="setCommentDraft"
          />
          <UButton
            data-starred-comment-save
            label="Save"
            size="xs"
            :disabled="commentSaving"
            @click="saveComment(note)"
           class="touch-target touch-square"/>
          <UButton
            data-starred-comment-cancel
            label="Cancel"
            size="xs"
            color="neutral"
            variant="ghost"
            :disabled="commentSaving"
            @click="cancelCommentEdit"
           class="touch-target touch-square"/>
        </div>

        <div v-if="!note.missing" class="flex flex-wrap items-center gap-1">
          <UButton
            v-if="canPromote(note)"
            data-starred-promote
            label="Promote"
            size="xs"
            color="warning"
            variant="soft"
            :disabled="mutationLocked"
            :aria-label="`Promote ${noteLabel(note)} to normal lore`"
            @click="promoteNote(note)"
           class="touch-target touch-square"/>
          <UButton
            v-if="note.book_scope === 'chat'"
            data-starred-edit
            label="Edit"
            size="xs"
            color="neutral"
            variant="outline"
            :disabled="mutationLocked"
            :aria-label="`Edit ${noteLabel(note)}`"
            @click="openEditor(note)"
           class="touch-target touch-square"/>
          <UButton
            data-starred-comment-edit
            label="Comment"
            size="xs"
            color="neutral"
            variant="ghost"
            :disabled="mutationLocked"
            :aria-label="`Edit comment for ${noteLabel(note)}`"
            @click="startCommentEdit(note)"
           class="touch-target touch-square"/>
          <UButton
            data-starred-move-up
            label="Move up"
            size="xs"
            color="neutral"
            variant="ghost"
            :disabled="mutationLocked || index === 0"
            :aria-label="`Move ${noteLabel(note)} up`"
            @click="moveNote(note, 'up')"
           class="touch-target touch-square"/>
          <UButton
            data-starred-move-down
            label="Move down"
            size="xs"
            color="neutral"
            variant="ghost"
            :disabled="mutationLocked || index === notes.length - 1"
            :aria-label="`Move ${noteLabel(note)} down`"
            @click="moveNote(note, 'down')"
           class="touch-target touch-square"/>
          <UButton
            data-starred-remove
            label="Remove"
            size="xs"
            color="error"
            variant="ghost"
            :disabled="mutationLocked"
            :aria-label="`Remove ${noteLabel(note)}`"
            @click="requestRemove(note)"
           class="touch-target touch-square"/>
        </div>
        <div v-else class="flex flex-wrap items-center gap-1">
          <UButton
            data-starred-remove
            label="Remove"
            size="xs"
            color="error"
            variant="ghost"
            :disabled="mutationLocked"
            :aria-label="`Remove ${noteLabel(note)}`"
            @click="requestRemove(note)"
           class="touch-target touch-square"/>
        </div>
        </UCard>
      </li>
    </ul>

    <UCard
      v-if="editingNoteId !== null"
      data-starred-editor
      :ui="{ body: 'flex min-w-0 flex-col gap-3 p-3 sm:p-3' }"
      class="min-w-0"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="text-sm font-semibold text-highlighted">Edit starred note</h3>
        <span v-if="editingNote" class="text-xs text-muted">{{ noteLabel(editingNote) }}</span>
      </div>
      <UAlert
        v-if="editorError"
        data-starred-editor-error
        color="error"
        variant="subtle"
        :title="editorError"
        role="alert"
      >
        <template v-if="!editorValue" #actions>
          <UButton
            data-starred-editor-close
            label="Close"
            size="xs"
            color="neutral"
            variant="outline"
            :disabled="editorSaving"
            @click="closeEditor"
           class="touch-target touch-square"/>
        </template>
      </UAlert>
      <div
        v-if="editorLoading"
        data-starred-editor-loading
        aria-busy="true"
        class="flex flex-col gap-2"
      >
        <USkeleton class="h-10 w-full" />
        <USkeleton class="h-24 w-full" />
      </div>
      <EntryEditor
        v-else-if="editorValue"
        :key="editingNoteId"
        :value="editorValue"
        variant="starred"
        :saving="editorSaving"
        @save="leaveGuard.save"
        @change="leaveGuard.change"
        @cancel="closeEditor"
      />
    </UCard>

    <ConfirmDialog
      :open="pendingRemove !== null"
      title="Remove starred note"
      :message="removeMessage"
      confirm-label="Remove"
      cancel-label="Cancel"
      destructive
      :busy="removeBusy"
      :error="removeError"
      @confirm="confirmRemove"
      @cancel="cancelRemove"
      @update:open="onRemoveOpen"
    />
  </section>
</template>
