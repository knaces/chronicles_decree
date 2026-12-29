<script setup lang="ts">
// A list of starred entries, typed in place and saved as typed. Folded, each is
// one row with what tells it apart; open, it has its text, its menu and, under
// "Advanced", the settings in the form every entry has. Dragging one changes its
// priority, which is what the prompt goes by.
import { computed, ref } from 'vue';
import type { DropdownMenuItem } from '@nuxt/ui';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import { chatLorebooksPath } from '@/app/chat-route';
import { useOpenInApp } from '@/app/open-in-app';
import DragGrip from '@/components/container/DragGrip.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import TokenCount from '@/components/tokens/TokenCount.vue';
import NoteText from './NoteText.vue';
import StarredSettings from './StarredSettings.vue';
import StarToggle from './StarToggle.vue';
import { useAfterMenu } from '@/composables/use-after-menu';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import { placeBefore, useDragOrder } from '@/composables/use-drag-order';
import { noteRef, rowIsOn, useLoreRows } from '@/composables/lore-rows';
import type { LoreRow } from '@/composables/lore-rows';
import type { StarredItem, StarredNotes } from '@/composables/starred-notes';
import { icons } from '@/design/icons';
import { useChatLoreStore, useChatStore, useCollectionsStore } from '@/stores';
import type { ChatNote } from '@/stores';
import type { StarredEntry } from '@/contracts/wire.generated';
import {
  buildStarredCommentPatch,
  buildStarredEnabledPatch,
  entryLabelColor,
  entryLabelHelp,
  isNormalEntry,
  noteDifferences,
  priorityAfterMove,
} from './lore-helpers';

const props = defineProps<{
  items: StarredItem[];
  notes: StarredNotes;
}>();

const chat = useChatStore();
const lore = useChatLoreStore();
const collections = useCollectionsStore();
const { rowOf, setOn, makeTransient, patchSettings, restore } = useLoreRows();
const openInApp = useOpenInApp();
const busy = ref(false);

/** Show an entry among the lorebooks of the chat. */
function show(row: LoreRow): void {
  void openInApp(chatLorebooksPath(lore.activeChatId ?? '', row.ref));
}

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
/** The note as this chat has it; the server knows no text of an entry of the universe or a character. */
function shownNote(note: ChatNote): ChatNote {
  const row = isOwn(note) ? undefined : noteRow(note);
  return row ? { ...note, title: row.key, text: row.spec.description, enabled: row.spec.enabled } : note;
}
const loadingBooks = computed(
  () => collections.loading.universes || collections.loading.lorebooks || collections.loading.characters,
);
function isGone(note: StarredEntry): boolean {
  if (isOwn(note)) return note.missing;
  return !noteRow(note) && !loadingBooks.value;
}
/** Where a starred entry of another lorebook comes from. */
function origin(note: StarredEntry): string {
  const row = isOwn(note) ? undefined : noteRow(note);
  return row ? `From ${row.source.name}${row.change?.spec ? ', changed for this chat' : ''}` : '';
}
function noteName(note: StarredEntry): string {
  return note.title || 'this entry';
}

// --- What a row says about itself -------------------------------------------------

const AWAY_LABEL = 'Not in the party';
const SKIPPED_LABEL = 'Did not fit';
const LABEL_HELP: Record<string, string> = {
  [AWAY_LABEL]: 'It is about a character who is not in the party, so the AI does not get it. It works again when they are back.',
  [SKIPPED_LABEL]: 'The room for lore was used up, so the last prompt went without it. Ignore budget, under Advanced, keeps it in.',
};
const skipped = computed(() => {
  const { dropped = [], deferred = [] } = chat.contextPreview?.lore_activation ?? {};
  return new Set([...dropped, ...deferred]);
});
const isActive = (note: ChatNote): boolean => {
  const row = noteRow(note);
  return row ? rowIsOn(row) : note.enabled;
};
/** Why the AI does not get it although it is switched on. */
function warnings(note: StarredEntry): string[] {
  const row = noteRow(note);
  if (!row) return [];
  return [
    ...(row.character?.away ? [AWAY_LABEL] : []),
    ...(rowIsOn(row) && skipped.value.has(row.key) ? [SKIPPED_LABEL] : []),
  ];
}
function labels(note: StarredEntry): string[] {
  const row = noteRow(note);
  return row ? [...warnings(note), ...noteDifferences(row)] : [];
}
/** Folded, a row has room only for what one must not miss. */
const foldedLabels = (note: StarredEntry): string[] => labels(note).filter((label) => labelColor(label) === 'warning');
const labelColor = (label: string) => (label in LABEL_HELP ? 'warning' : entryLabelColor(label));
const labelHelp = (label: string): string | undefined => LABEL_HELP[label] ?? entryLabelHelp(label);
function firstLine(text: string): string {
  return text.split('\n').find((line) => line.trim())?.trim() ?? '';
}
const isOpen = (note: StarredEntry): boolean => props.notes.open.value.has(note.id);

// --- Editing -----------------------------------------------------------------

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

const noteOrder = useDragOrder(() => props.items.map(({ note }) => note.id), place);
async function place(id: string, beforeId: string | null): Promise<void> {
  const item = props.items.find(({ note }) => note.id === id);
  if (!item?.row) return;
  const { ref } = item.row;
  const priority = priorityAfterMove(
    props.items.map((one) => ({ id: one.note.id, priority: one.priority })),
    id,
    beforeId,
  );
  // At the end of this list, not of the lists after it.
  const all = props.notes.all.value.filter(({ note }) => note.entry_id).map(({ note }) => note.id);
  const last = props.items.filter(({ note }) => note.id !== id).at(-1)?.note.id;
  const next = beforeId ?? (last ? (all.filter((one) => one !== id)[all.filter((one) => one !== id).indexOf(last) + 1] ?? null) : null);
  const ids = placeBefore(all, id, next);
  const chatId = lore.activeChatId;
  // The priority decides; the order of the stars settles equal ones.
  await write(async () => {
    if (priority !== undefined && !(await patchSettings(ref, { priority }))) return;
    if (ids.join() !== all.join()) await lore.reorderStarred(ids, chatId);
  });
}

// --- Menu --------------------------------------------------------------------

const { afterMenu, onCloseAutoFocus } = useAfterMenu();
const deletion = useConfirmDelete<ChatNote>({
  run: async (note) =>
    (await lore.deleteNote(note, true)) || { ok: false, error: lore.error },
  fallbackMessage: 'The note could not be deleted',
});

function menu(note: ChatNote): DropdownMenuItem[][] {
  const row = noteRow(note);
  return [
    [
      ...(row
        ? [
            {
              label: row.own ? 'Show in Lorebooks' : 'Edit for this chat',
              icon: row.own ? icons.book : icons.pencil,
              onSelect: () => show(row),
            },
          ]
        : []),
      // The open settings have the switch themselves.
      ...(row && isNormalEntry(row) && !advanced.value.includes(note.id)
        ? [{ label: 'Switch to transient', icon: icons.pin, onSelect: () => void write(() => makeTransient(row)) }]
        : []),
      { label: 'Comment for yourself', icon: icons.messageSquare, onSelect: afterMenu(() => editComment(note)) },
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
  <ul data-starred-list class="m-0 flex min-w-0 list-none flex-col gap-2 p-0">
      <li
        v-for="{ note } in items"
        :key="note.id"
        :data-starred-note="note.id"
        :data-starred-missing="note.missing ? 'true' : 'false'"
        class="relative min-w-0 rounded-lg border border-default bg-elevated/50 p-2"
        v-bind="noteOrder.item(note.id)"
        @focusout="notes.leave($event, note)"
      >
        <div v-if="isGone(note) || noteRow(note)?.removed" class="flex min-w-0 flex-wrap items-center gap-2">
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
        <!-- Folded: one row, and a second one only for what needs a look. -->
        <template v-else-if="!isOpen(note)">
          <div class="flex min-w-0 items-center gap-1">
            <DragGrip v-if="note.entry_id" :order="noteOrder" :id="note.id" :label="noteName(note)" />
            <button
              type="button"
              data-starred-fold
              class="touch-target flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md py-1 text-left text-sm hover:bg-accented/75 focus-visible:outline-2 focus-visible:outline-primary"
              aria-expanded="false"
              :aria-label="`Open ${noteName(note)}`"
              @click="notes.setOpen([note.id], true)"
            >
              <UIcon :name="icons.chevronRight" class="size-4 shrink-0 text-muted" aria-hidden="true" />
              <span
                class="max-w-[60%] shrink-0 truncate font-medium"
                :class="isActive(shownNote(note)) ? 'text-highlighted' : 'text-muted'"
                :title="shownNote(note).title"
              >{{ shownNote(note).title || 'New note' }}</span>
              <span data-starred-first-line class="min-w-0 flex-1 truncate text-xs text-muted">{{ firstLine(shownNote(note).text) }}</span>
            </button>
            <TokenCount :text="shownNote(note).text" compact />
            <StarToggle v-if="noteRow(note)" :row="noteRow(note)!" :show="() => show(noteRow(note)!)" />
            <USwitch
              v-if="note.entry_id"
              data-starred-toggle
              size="sm"
              :class="noteRow(note)?.character?.away && 'opacity-50'"
              :model-value="shownNote(note).enabled"
              :disabled="busy"
              :title="shownNote(note).enabled ? 'Triggers enabled' : 'Triggers off: kept here, not sent to the AI'"
              :aria-label="`Triggers of ${noteName(note)}`"
              @update:model-value="toggle(note, $event)"
            />
          </div>
          <div v-if="foldedLabels(note).length > 0" class="mt-1 flex flex-wrap gap-1 ps-6">
            <UBadge
              v-for="label in foldedLabels(note)"
              :key="label"
              data-starred-warning
              :label="label"
              :title="labelHelp(label)"
              color="warning"
              variant="subtle"
              size="sm"
            />
          </div>
        </template>
        <template v-else>
          <NoteText
            :note="shownNote(note)"
            :named="isOwn(note)"
            :readonly="!isOwn(note)"
            :autofocus="note.id === notes.addedId.value"
          >
            <template #before>
              <DragGrip v-if="note.entry_id" :order="noteOrder" :id="note.id" :label="noteName(note)" />
              <UButton
                data-starred-unfold
                :icon="icons.chevronDown"
                size="xs"
                square
                color="neutral"
                variant="ghost"
                class="touch-target touch-square"
                title="Fold to one row"
                aria-expanded="true"
                :aria-label="`Fold ${noteName(note)}`"
                @click="notes.setOpen([note.id], false)"
              />
            </template>
            <template v-if="note.entry_id" #after>
              <StarToggle v-if="noteRow(note)" :row="noteRow(note)!" :show="() => show(noteRow(note)!)" />
              <UDropdownMenu :items="menu(note)" :content="{ align: 'end', onCloseAutoFocus }">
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
                :class="noteRow(note)?.character?.away && 'opacity-50'"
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
              v-for="label in labels(note)"
              :key="label"
              data-starred-difference
              :label="label"
              :title="labelHelp(label)"
              :color="labelColor(label)"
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
</template>
