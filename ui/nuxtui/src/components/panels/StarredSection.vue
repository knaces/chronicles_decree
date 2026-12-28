<script setup lang="ts">
// `chat.lore` Starred: every starred lorebook entry of this chat, typed in place
// and saved as typed. The star is quick access only: an entry keeps its settings
// with and without it, and "Advanced" shows them in the form every entry has.
// "Add note" makes a starred entry in the chat's lorebook with the defaults of a
// note: always in the prompt, at its end and outside the lore budget.
import { computed, ref } from 'vue';
import type { DropdownMenuItem } from '@nuxt/ui';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import DragGrip from '@/components/container/DragGrip.vue';
import FieldHelp from '@/components/container/FieldHelp.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import ChatEntryEditor from './ChatEntryEditor.vue';
import NoteText from './NoteText.vue';
import StarredSettings from './StarredSettings.vue';
import StarToggle from './StarToggle.vue';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import { useDragOrder } from '@/composables/use-drag-order';
import { useChatSwitches } from '@/composables/chat-switches';
import { CHAT_SOURCE, noteRef, useLoreRows } from '@/composables/lore-rows';
import type { LoreRow } from '@/composables/lore-rows';
import { icons } from '@/design/icons';
import { newNote, useChatLoreStore, useCollectionsStore } from '@/stores';
import type { ChatNote } from '@/stores';
import { randomToken } from '@/shared/ids';
import type { StarredEntry } from '@/contracts/wire.generated';
import {
  buildStarredCommentPatch,
  buildStarredEnabledPatch,
  entryLabelHelp,
  noteDifferences,
  noteIdsAfterMove,
  isNormalEntry,
} from './lore-helpers';

const emit = defineEmits<{ 'update:editing': [open: boolean]; show: [row: LoreRow] }>();

const lore = useChatLoreStore();
const collections = useCollectionsStore();
const { rowOf, setOn, makeTransient, restore } = useLoreRows();
const lorebookOff = useChatSwitches('toggles.lorebook');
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

/** The entry a note is; none while a new note is on its way. */
function noteRow(note: StarredEntry): LoreRow | undefined {
  return note.entry_id ? rowOf(noteRef(note)) : undefined;
}
const isOwn = (note: StarredEntry): boolean => note.book_scope === 'chat' || note.entry_id === '';
/** The note as this chat has it; the server knows no text of an entry of the universe. */
function shownNote(note: ChatNote): ChatNote {
  const row = isOwn(note) ? undefined : noteRow(note);
  return row ? { ...note, title: row.key, text: row.spec.description, enabled: row.spec.enabled } : note;
}
function isGone(note: StarredEntry): boolean {
  if (isOwn(note)) return note.missing;
  return !noteRow(note) && !collections.loading.universes && !collections.loading.lorebooks;
}
function differences(note: StarredEntry): string[] {
  const row = noteRow(note);
  return row ? noteDifferences(row) : [];
}
/** Where a starred entry of another lorebook comes from. */
function origin(note: StarredEntry): string {
  const row = isOwn(note) ? undefined : noteRow(note);
  return row ? `From ${row.source.name}${row.change?.spec ? ', changed for this chat' : ''}` : '';
}
function noteName(note: StarredEntry): string {
  return note.title || 'this entry';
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

/** The entries whose settings are open. */
const advanced = ref<string[]>([]);

function toggleAdvanced(id: string): void {
  advanced.value = advanced.value.includes(id) ? advanced.value.filter((open) => open !== id) : [...advanced.value, id];
}

const commentId = ref<string | null>(null);
const comment = ref('');

function editComment(note: StarredEntry): void {
  comment.value = note.comment;
  commentId.value = note.id;
}

async function saveComment(note: StarredEntry): Promise<void> {
  if (comment.value.trim() !== note.comment) {
    const saved = await write(() =>
      lore.updateStarred(note.id, buildStarredCommentPatch(note, comment.value)),
    );
    if (!saved) return;
  }
  commentId.value = null;
}

// --- Order -------------------------------------------------------------------

const noteOrder = useDragOrder(
  () => notes.value.map((note) => note.id),
  place,
);
async function place(id: string, beforeId: string | null): Promise<void> {
  const ids = noteIdsAfterMove(lore.starred, id, beforeId);
  if (ids) await write(() => lore.reorderStarred(ids));
}

// --- Menu --------------------------------------------------------------------

const deletion = useConfirmDelete<ChatNote>({
  run: async (note) =>
    (await lore.deleteNote(note, true)) || { ok: false, error: lore.error },
  fallbackMessage: 'The note could not be deleted',
});

function menu(note: ChatNote): DropdownMenuItem[][] {
  const row = noteRow(note);
  return [
    [
      ...(row && !row.own
        ? [
            {
              label: 'Edit for this chat',
              icon: icons.pencil,
              disabled: editingId.value !== null,
              onSelect: () => setEditing(note.id),
            },
          ]
        : []),
      ...(row ? [{ label: 'Show in the lorebook', icon: icons.book, onSelect: () => emit('show', row) }] : []),
      // The open settings have the switch themselves.
      ...(row && isNormalEntry(row) && !advanced.value.includes(note.id)
        ? [{ label: 'Switch to transient', icon: icons.pin, onSelect: () => void write(() => makeTransient(row)) }]
        : []),
      { label: 'Comment for yourself', icon: icons.messageSquare, onSelect: () => editComment(note) },
    ],
    ...(isOwn(note)
      ? [[{ label: 'Delete note', icon: icons.trash, color: 'error' as const, onSelect: () => void deletion.request(note) }]]
      : []),
  ];
}

function unstar(note: ChatNote): Promise<boolean | null> {
  return write(() => lore.deleteNote(note));
}

function toggle(note: StarredEntry, enabled: boolean): Promise<unknown> {
  const row = isOwn(note) ? undefined : noteRow(note);
  return write<unknown>(() => (row ? setOn([row], enabled) : lore.updateStarred(note.id, buildStarredEnabledPatch(note, enabled))));
}
</script>

<template>
  <section data-starred-section class="flex min-w-0 flex-col gap-2" aria-labelledby="lore-starred-heading">
    <div class="flex min-h-7 items-center gap-1.5">
      <h2 id="lore-starred-heading" class="m-0 text-sm font-semibold text-highlighted">Starred</h2>
      <FieldHelp
        label="Starred"
        text="Lorebook entries with a star, here for quick access. Add note makes a new one that the AI reads on every turn, outside the lore budget; Advanced changes that. A star changes nothing about an entry: take it away and the entry stays in the lorebook."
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

    <p v-if="lorebookOff.switches()[CHAT_SOURCE] === false && notes.some(isOwn)" data-starred-off class="m-0 text-xs text-warning">
      The lorebook of this chat is off, so its starred entries are not sent to the AI.
    </p>
    <p v-if="notes.length === 0" data-starred-empty class="m-0 text-sm text-muted">
      Nothing starred yet. Add a note for what the AI must not forget, or star an entry of a lorebook.
    </p>
    <ul v-if="notes.length > 0" class="m-0 flex min-w-0 list-none flex-col gap-2 p-0">
      <li
        v-for="note in notes"
        :key="note.id"
        :data-starred-note="note.id"
        :data-starred-missing="note.missing ? 'true' : 'false'"
        class="relative min-w-0 rounded-lg border border-default bg-elevated/50 p-2"
        v-bind="noteOrder.item(note.id)"
        @focusout="leaveCard($event, note)"
      >
        <template v-if="editingId === note.id">
          <ChatEntryEditor
            :key="note.id"
            :row="noteRow(note)"
            @close="setEditing(null)"
          />
        </template>
        <div v-else-if="isGone(note) || noteRow(note)?.removed" class="flex min-w-0 flex-wrap items-center gap-2">
          <p class="m-0 min-w-0 flex-1 basis-40 text-sm text-muted">
            {{ noteRow(note)?.removed ? `"${noteRow(note)?.key}" is removed from this chat.` : 'The lorebook entry this pointed to is no longer in this chat.' }}
          </p>
          <UButton
            v-if="noteRow(note)?.removed"
            data-starred-restore
            label="Restore"
            size="xs"
            color="neutral"
            variant="outline"
            class="touch-target"
            :disabled="busy"
            @click="write(() => restore(noteRow(note)!))"
          />
          <UButton
            data-starred-remove
            label="Remove star"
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
            :note="shownNote(note)"
            :named="isOwn(note)"
            :readonly="!isOwn(note)"
            :autofocus="note.id === addedId"
          >
            <template #before>
              <DragGrip v-if="note.entry_id" :order="noteOrder" :id="note.id" :label="noteName(note)" />
            </template>
            <template v-if="note.entry_id" #after>
              <StarToggle v-if="noteRow(note)" :row="noteRow(note)!" :show="() => emit('show', noteRow(note)!)" />
              <UDropdownMenu :items="menu(note)" :content="{ align: 'end' }">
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
                data-starred-toggle
                size="sm"
                class="ms-1"
                :model-value="shownNote(note).enabled"
                :disabled="busy"
                :title="shownNote(note).enabled ? 'Triggers enabled' : 'Triggers off: kept here, not sent to the AI'"
                :aria-label="`Triggers of ${noteName(note)}`"
                @update:model-value="toggle(note, $event)"
              />
            </template>
          </NoteText>
          <p v-if="origin(note)" data-starred-origin class="m-0 mt-1 px-2.5 text-xs text-muted line-clamp-2 wrap-anywhere">{{ origin(note) }}</p>
          <div v-if="noteRow(note)" class="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
            <button
              type="button"
              data-starred-advanced
              class="touch-target flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 hover:bg-accented/75 focus-visible:outline-2 focus-visible:outline-primary"
              :aria-expanded="advanced.includes(note.id)"
              :aria-label="`Advanced settings of ${noteName(note)}`"
              title="Triggers, budget and the other settings of this lorebook entry"
              @click="toggleAdvanced(note.id)"
            >
              <UIcon
                :name="icons.chevronRight"
                class="size-3.5 shrink-0 transition-transform"
                :class="advanced.includes(note.id) && 'rotate-90'"
                aria-hidden="true"
              />
              Advanced
            </button>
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
          <StarredSettings v-if="advanced.includes(note.id) && noteRow(note)" :row="noteRow(note)!" class="mt-1 px-1" />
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
      :message="`Delete &quot;${deletion.payload.value?.title ?? ''}&quot; and its entry in the lorebook of this chat? This cannot be undone.`"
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
