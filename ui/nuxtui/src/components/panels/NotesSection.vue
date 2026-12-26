<script setup lang="ts">
// `chat.lore` Notes: everything starred in this chat, the only place notes
// appear, typed in place and saved as typed. "Add note" makes an entry that is
// always in the prompt, at its end and outside the lore budget; a starred
// lorebook entry is a link to that entry and keeps its own settings.
import { computed, ref } from 'vue';
import type { DropdownMenuItem } from '@nuxt/ui';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import FieldHelp from '@/components/container/FieldHelp.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import ChatEntryEditor from './ChatEntryEditor.vue';
import NoteText from './NoteText.vue';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import { icons } from '@/design/icons';
import { newNote, useChatLoreStore } from '@/stores';
import type { ChatNote } from '@/stores';
import { randomToken } from '@/shared/ids';
import type { ChatLorebookEntry, StarredNote } from '@/contracts/wire.generated';
import {
  browsableBooks,
  buildStarredCommentPatch,
  buildStarredEnabledPatch,
  buildEntryTransientBody,
  buildStarredMovePatch,
  entryLabelHelp,
  entrySpecFlags,
  findChatEntryForNote,
  isQuickNote,
  noteDifferences,
  noteIdsAfterMove,
  NOT_TRANSIENT_HINT,
} from './lore-helpers';

const emit = defineEmits<{ 'update:editing': [open: boolean] }>();

const lore = useChatLoreStore();
/** A note just added that has no text yet; it exists only here until it has. */
const blankId = ref<string | null>(null);
const addedId = ref<string | null>(null);
const notes = computed<ChatNote[]>(() =>
  blankId.value === null || lore.notes.some((note) => note.id === blankId.value)
    ? lore.notes
    : [...lore.notes, newNote({ id: blankId.value })],
);
const busy = ref(false);

async function write<T>(run: () => Promise<T>): Promise<T | null> {
  if (busy.value) return null;
  busy.value = true;
  try {
    return await run();
  } finally {
    busy.value = false;
  }
}

function noteEntry(note: StarredNote): ChatLorebookEntry | undefined {
  return findChatEntryForNote(note, lore.entries);
}
function isTransient(note: StarredNote): boolean {
  const entry = noteEntry(note);
  return !entry || entrySpecFlags(entry).transient;
}
function isQuick(note: StarredNote): boolean {
  return note.entry_id === '' || isQuickNote(note, lore.books);
}
function differences(note: StarredNote): string[] {
  const entry = noteEntry(note);
  return entry ? noteDifferences(entry) : [];
}
/** Where a starred entry lives; empty for a quick note. */
function origin(note: StarredNote): string {
  if (note.missing || isQuick(note)) return '';
  if (note.book_scope !== 'chat') return 'From your library';
  const book = lore.books.find((item) => item.id === note.lorebook_id);
  return book ? `From ${book.name}` : '';
}
function noteName(note: StarredNote): string {
  return note.title || 'this note';
}

// --- Add note ----------------------------------------------------------------

function addNote(): void {
  blankId.value ??= randomToken();
  addedId.value = blankId.value;
}
/** Leaving a new note without typing takes it away again. */
function leaveCard(event: FocusEvent, note: ChatNote): void {
  if (note.id !== blankId.value) return;
  const card = event.currentTarget as HTMLElement;
  if (event.relatedTarget instanceof Node && card.contains(event.relatedTarget)) return;
  const typed = [...card.querySelectorAll<HTMLInputElement>('input, textarea')].some((field) => field.value.trim());
  if (!typed || lore.notes.some(({ id }) => id === note.id)) blankId.value = null;
}

// --- Editing -----------------------------------------------------------------

const editingId = ref<string | null>(null);

function setEditing(id: string | null): void {
  editingId.value = id;
  emit('update:editing', id !== null);
}

const commentId = ref<string | null>(null);
const comment = ref('');

function editComment(note: StarredNote): void {
  comment.value = note.comment;
  commentId.value = note.id;
}

async function saveComment(note: StarredNote): Promise<void> {
  if (comment.value.trim() !== note.comment) {
    const saved = await write(() =>
      lore.updateStarred(note.id, buildStarredCommentPatch(note, comment.value)),
    );
    if (!saved) return;
  }
  commentId.value = null;
}

// --- Order -------------------------------------------------------------------

const draggedId = ref<string | null>(null);
/** Note the dragged one would land before; null is the end of the list. */
const dropBefore = ref<string | null | undefined>(undefined);

function startDrag(event: DragEvent, id: string): void {
  draggedId.value = id;
  const card = (event.currentTarget as HTMLElement).closest('li');
  if (!event.dataTransfer) return;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', id);
  if (card) event.dataTransfer.setDragImage(card, 12, 12);
}
function onDragOver(event: DragEvent, index: number): void {
  if (draggedId.value === null) return;
  event.preventDefault();
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const after = event.clientY > box.top + box.height / 2;
  dropBefore.value = notes.value[after ? index + 1 : index]?.id ?? null;
}
function endDrag(): void {
  draggedId.value = null;
  dropBefore.value = undefined;
}
async function drop(): Promise<void> {
  const [id, before] = [draggedId.value, dropBefore.value];
  endDrag();
  if (id !== null && before !== undefined) await place(id, before);
}
async function place(id: string, beforeId: string | null): Promise<void> {
  const ids = noteIdsAfterMove(lore.starred, id, beforeId);
  if (ids) await write(() => lore.reorderStarred(ids));
}

// --- Menu --------------------------------------------------------------------

const deletion = useConfirmDelete<ChatNote>({
  run: async (note) =>
    (await lore.deleteNote(note)) || { ok: false, error: lore.error },
  fallbackMessage: 'The note could not be deleted',
});

function menu(note: ChatNote, index: number): DropdownMenuItem[][] {
  const quick = isQuick(note);
  const entry = noteEntry(note);
  const settled = note.edit === undefined;
  const targets = browsableBooks(lore.books, lore.entries, lore.starred).map((book) => ({
    label: book.name,
    onSelect: () => void write(() => lore.updateStarred(note.id, buildStarredMovePatch(note, book.id))),
  }));
  const order = notes.value;
  return [
    [
      ...(entry
        ? [
            {
              label: 'All settings',
              icon: icons.settings,
              disabled: !settled || editingId.value !== null,
              onSelect: () => setEditing(note.id),
            },
          ]
        : []),
      ...(isTransient(note) ? [] : [{ label: 'Make transient', icon: icons.pin, onSelect: () => makeTransient(note) }]),
      { label: 'Comment for yourself', icon: icons.messageSquare, onSelect: () => editComment(note) },
      ...(quick
        ? [
            {
              label: 'Move to lorebook',
              icon: icons.book,
              disabled: targets.length === 0,
              ...(targets.length > 0 ? { children: targets } : {}),
            },
          ]
        : []),
    ],
    [
      {
        label: 'Move up',
        icon: icons.chevronUp,
        disabled: index === 0,
        onSelect: () => void place(note.id, order[index - 1]!.id),
      },
      {
        label: 'Move down',
        icon: icons.chevronDown,
        disabled: index === order.length - 1,
        onSelect: () => void place(note.id, order[index + 2]?.id ?? null),
      },
    ],
    [
      quick
        ? {
            label: 'Delete note',
            icon: icons.trash,
            color: 'error' as const,
            onSelect: () => void deletion.request(note),
          }
        : { label: 'Remove star', icon: icons.star, onSelect: () => void unstar(note) },
    ],
  ];
}

function makeTransient(note: StarredNote): void {
  const entry = noteEntry(note);
  if (entry) void write(() => lore.updateEntry(entry.book_id, entry.id, buildEntryTransientBody(entry)));
}

function unstar(note: ChatNote): Promise<boolean | null> {
  return write(() => lore.deleteNote(note));
}

function toggle(note: StarredNote, enabled: boolean): Promise<StarredNote | null> {
  return write(() => lore.updateStarred(note.id, buildStarredEnabledPatch(note, enabled)));
}
</script>

<template>
  <section data-notes-section class="flex min-w-0 flex-col gap-2" aria-labelledby="lore-notes-heading">
    <div class="flex min-h-7 items-center gap-1.5">
      <h2 id="lore-notes-heading" class="m-0 text-sm font-semibold text-highlighted">Notes</h2>
      <FieldHelp
        label="Notes"
        text="Short texts the AI reads on every turn, outside the lore budget. Star a lorebook entry to keep it here too; it keeps its own settings."
      />
      <UButton
        data-starred-create-open
        :icon="icons.plus"
        label="Add note"
        size="xs"
        color="neutral"
        variant="outline"
        class="touch-target ms-auto"
        @click="addNote"
      />
    </div>

    <p v-if="notes.length === 0" data-starred-empty class="m-0 text-sm text-muted">
      Nothing noted yet. Add a note for what the AI must not forget, or star an entry of a lorebook.
    </p>
    <ul v-if="notes.length > 0" class="m-0 flex min-w-0 list-none flex-col gap-2 p-0" @drop.prevent="drop">
      <li
        v-for="(note, index) in notes"
        :key="note.id"
        :data-starred-note="note.id"
        :data-starred-missing="note.missing ? 'true' : 'false'"
        class="relative min-w-0 rounded-lg border border-default bg-elevated/50 p-2"
        :class="draggedId === note.id && 'opacity-50'"
        @dragover="onDragOver($event, index)"
        @focusout="leaveCard($event, note)"
      >
        <div
          v-if="draggedId !== null && (dropBefore === note.id || (dropBefore === null && index === notes.length - 1))"
          class="absolute inset-x-0 h-0.5 rounded-full bg-primary"
          :class="dropBefore === null ? '-bottom-1.5' : '-top-1.5'"
          aria-hidden="true"
        />
        <template v-if="editingId === note.id">
          <ChatEntryEditor
            :key="note.id"
            :book-id="note.lorebook_id"
            :entry="noteEntry(note)"
            variant="starred"
            @close="setEditing(null)"
          />
        </template>
        <div v-else-if="note.missing" class="flex min-w-0 flex-wrap items-center gap-2">
          <p class="m-0 min-w-0 flex-1 basis-40 text-sm text-muted">
            The lorebook entry this pointed to is gone.
          </p>
          <UButton
            data-starred-remove
            label="Remove"
            size="xs"
            color="neutral"
            variant="outline"
            class="touch-target"
            :disabled="busy"
            @click="unstar(note)"
          />
        </div>
        <template v-else>
          <NoteText
            :note="note"
            :named="isQuick(note)"
            :readonly="note.book_scope !== 'chat'"
            :autofocus="note.id === addedId"
          >
            <template #before>
              <button
                v-if="notes.length > 1 && note.entry_id"
                type="button"
                draggable="true"
                tabindex="-1"
                aria-hidden="true"
                data-starred-drag
                class="-ms-1 flex shrink-0 cursor-grab items-center self-stretch text-dimmed hover:text-default pointer-coarse:hidden"
                title="Drag to reorder"
                @dragstart="startDrag($event, note.id)"
                @dragend="endDrag"
              >
                <UIcon :name="icons.dragHandle" class="size-4" />
              </button>
            </template>
            <template v-if="note.entry_id" #after>
              <FieldHelp
                v-if="!isTransient(note)"
                :icon="icons.warning"
                label="changing this note"
                :text="NOT_TRANSIENT_HINT"
              />
              <UDropdownMenu :items="menu(note, index)" :content="{ align: 'end' }">
                <UButton
                  data-starred-menu
                  :icon="icons.ellipsis"
                  size="xs"
                  square
                  color="neutral"
                  variant="ghost"
                  class="touch-target touch-square"
                  :disabled="busy"
                  title="More"
                  :aria-label="`More for ${noteName(note)}`"
                />
              </UDropdownMenu>
              <USwitch
                v-if="note.book_scope === 'chat'"
                data-starred-toggle
                size="sm"
                class="ms-1"
                :model-value="note.enabled"
                :disabled="busy"
                :title="note.enabled ? 'The AI sees this note' : 'Kept here, not sent to the AI'"
                :aria-label="`Send ${noteName(note)} to the AI`"
                @update:model-value="toggle(note, $event)"
              />
            </template>
          </NoteText>
          <div
            v-if="origin(note) || differences(note).length > 0"
            class="mt-1 flex flex-wrap items-center gap-1.5 px-2.5 text-xs text-muted"
          >
            <span v-if="origin(note)" data-starred-origin class="min-w-0 truncate">{{ origin(note) }}</span>
            <UBadge
              v-for="label in differences(note)"
              :key="label"
              data-starred-difference
              :label="label"
              :title="entryLabelHelp(label)"
              color="neutral"
              variant="subtle"
              size="sm"
            />
          </div>
          <form
            v-if="commentId === note.id"
            data-starred-comment-form
            class="mt-2 flex flex-wrap items-center gap-2"
            @submit.prevent="saveComment(note)"
          >
            <UInput
              v-model="comment"
              data-starred-comment-input
              autofocus
              placeholder="Never sent to the AI"
              aria-label="Comment for yourself"
              class="min-w-0 flex-1 basis-40"
            />
            <UButton type="submit" label="Save" size="xs" class="touch-target" :loading="busy" />
            <UButton
              label="Cancel"
              size="xs"
              color="neutral"
              variant="ghost"
              class="touch-target"
              @click="commentId = null"
            />
          </form>
          <p
            v-else-if="note.comment"
            data-starred-comment
            class="m-0 mt-1 whitespace-pre-wrap break-words text-xs italic text-muted"
          >{{ note.comment }}</p>
        </template>
      </li>
    </ul>

    <ConfirmDialog
      :open="deletion.open.value"
      title="Delete note"
      :message="`Delete &quot;${deletion.payload.value?.title ?? ''}&quot;? This cannot be undone.`"
      confirm-label="Delete note"
      cancel-label="Cancel"
      destructive
      :busy="deletion.busy.value"
      :error="deletion.error.value"
      @confirm="deletion.confirm"
      @cancel="deletion.cancel"
      @update:open="deletion.onOpen"
    />
  </section>
</template>
