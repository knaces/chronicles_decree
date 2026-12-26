<script setup lang="ts">
// One lorebook of the chat, open in place of the panel's lists: back, search and
// the entries in a list that scrolls by itself, however many there are. An entry
// opens its editor in the same place. The star links an entry into Notes and
// never changes the entry.
import { computed, ref, watch } from 'vue';
import type { DropdownMenuItem } from '@nuxt/ui';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import ListPane from '@/components/container/ListPane.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import ChatEntryEditor from './ChatEntryEditor.vue';
import LorebookSize from './LorebookSize.vue';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import { useToast } from '@nuxt/ui/composables/useToast';
import { icons } from '@/design/icons';
import { downloadJson, safeExportSlug } from '@/components/library/editors/download';
import GuidedAddButton from '@/components/guided/GuidedAddButton.vue';
import { useChatLoreStore, useChatStore, useGuidedStore } from '@/stores';
import type { ChatLorebook, ChatLorebookEntry } from '@/contracts/wire.generated';
import {
  buildEntryToggleUpdateBody,
  entryDescription,
  entryLabelHelp,
  entryLabels,
  entrySpecFlags,
  filterBookEntries,
  sortBookEntries,
  starredNoteFor,
  buildEntryTransientBody,
  findEntry,
  NOT_TRANSIENT_HINT,
} from './lore-helpers';

const props = defineProps<{ book: ChatLorebook }>();
const emit = defineEmits<{ back: [] }>();

const lore = useChatLoreStore();
const chat = useChatStore();
const guided = useGuidedStore();
/** Limits of the chat's last prompt preview; absent until it has one. */
const budget = computed(() => chat.contextPreview?.budget ?? null);
const search = ref('');
const entries = computed(() => sortBookEntries(lore.entries, props.book.id));
const shown = computed(() => filterBookEntries(entries.value, search.value));

function guidedAdd(): void {
  if (!lore.activeChatId) return;
  void guided.openGuidedLoreEntry({
    chatId: lore.activeChatId,
    id: props.book.id,
    name: props.book.name,
    entries: entries.value.map((entry) => entry.key),
  });
}

/** Entry whose editor is open; `null` adds a new one. */
const editing = ref<ChatLorebookEntry | null | undefined>(undefined);

// The kept draft opens, unless another entry is being edited.
watch(
  () => guided.landed,
  (now) => {
    const book = now?.host.book;
    if (!now?.entryId || book?.id !== props.book.id || book.chatId !== lore.activeChatId) return;
    guided.landed = null;
    const entry = findEntry(lore.entries, book.id, now.entryId);
    if (entry && editing.value === undefined) editing.value = entry;
  },
);

const writingId = ref<string | null>(null);
async function write(entry: ChatLorebookEntry, run: () => Promise<unknown>): Promise<void> {
  if (writingId.value !== null) return;
  writingId.value = entry.id;
  try {
    await run();
  } finally {
    writingId.value = null;
  }
}

function toggle(entry: ChatLorebookEntry, enabled: boolean): void {
  void write(entry, () =>
    lore.updateEntry(entry.book_id, entry.id, buildEntryToggleUpdateBody(entry, enabled)),
  );
}
const toast = useToast();

async function toggleStar(entry: ChatLorebookEntry): Promise<void> {
  const note = starredNoteFor(entry, lore.starred);
  await write(entry, async () => {
    if (note) return lore.deleteNote(note);
    const starred = await lore.createStarred({
      book_scope: 'chat',
      lorebook_id: entry.book_id,
      entry_id: entry.id,
      title: '',
      text: '',
      comment: '',
    });
    if (starred && !entrySpecFlags(entry).transient) hintNotTransient(entry);
  });
}
/** A hint only: the star stays, and the entry changes when the user says so. */
function hintNotTransient(entry: ChatLorebookEntry): void {
  toast.add({
    title: `"${entry.key}" is in your notes`,
    description: NOT_TRANSIENT_HINT,
    color: 'neutral',
    icon: icons.warning,
    actions: [
      {
        label: 'Make transient',
        color: 'neutral',
        variant: 'outline',
        onClick: () => {
          const current = findEntry(lore.entries, entry.book_id, entry.id) ?? entry;
          void write(current, () => lore.updateEntry(current.book_id, current.id, buildEntryTransientBody(current)));
        },
      },
    ],
  });
}

const entryDeletion = useConfirmDelete<ChatLorebookEntry>({
  run: async (entry) =>
    (await lore.deleteEntry(entry.book_id, entry.id, entry.revision)) || { ok: false, error: lore.error },
  fallbackMessage: 'The entry could not be deleted',
});
const bookDeletion = useConfirmDelete({
  run: async () =>
    (await lore.deleteBook(props.book.id, props.book.revision)) || { ok: false, error: lore.error },
  onSuccess: () => emit('back'),
  fallbackMessage: 'The lorebook could not be deleted',
});

const menu = computed<DropdownMenuItem[][]>(() => [
  [{ label: 'Export', icon: icons.download, onSelect: () => void exportBook() }],
  [
    {
      label: 'Delete lorebook',
      icon: icons.trash,
      color: 'error',
      onSelect: () => void bookDeletion.request(),
    },
  ],
]);

function entryMenu(entry: ChatLorebookEntry): DropdownMenuItem[] {
  return [
    { label: 'Edit', icon: icons.pencil, onSelect: () => (editing.value = entry) },
    {
      label: 'Delete entry',
      icon: icons.trash,
      color: 'error',
      onSelect: () => void entryDeletion.request(entry),
    },
  ];
}

async function exportBook(): Promise<void> {
  const bundle = await lore.exportBook(props.book.id);
  if (bundle) downloadJson(bundle, `${safeExportSlug(props.book.name, 'lorebook')}.json`);
}

function asEntry(item: unknown): ChatLorebookEntry {
  return item as ChatLorebookEntry;
}
function isStarred(item: unknown): boolean {
  return starredNoteFor(asEntry(item), lore.starred) !== undefined;
}
function entryKey(item: unknown): string {
  return asEntry(item).id;
}
</script>

<template>
  <div v-if="editing !== undefined" data-lorebooks-editor class="flex min-w-0 flex-col gap-2 p-3">
    <h2 class="m-0 line-clamp-2 wrap-anywhere text-sm font-semibold text-highlighted" :title="book.name">
      {{ editing ? 'Edit entry' : 'New entry' }} in {{ book.name }}
    </h2>
    <ChatEntryEditor
      :book-id="book.id"
      :entry="editing"
      variant="lorebook"
      @close="editing = undefined"
    />
  </div>
  <ListPane
    v-else
    :data-lorebooks-selected="book.id"
    :title="book.name"
    full-width
    :rows="shown.length > 0 ? shown : undefined"
    :row-key="entryKey"
    :row-height="64"
    :column-width="340"
    :scroll-reset-key="search"
  >
    <template #leading>
      <UButton
        data-lorebooks-back
        :icon="icons.chevronLeft"
        size="xs"
        square
        color="neutral"
        variant="soft"
        class="touch-target touch-square -ms-1"
        title="Back to notes and lorebooks"
        aria-label="Back to notes and lorebooks"
        @click="emit('back')"
      />
    </template>
    <template #actions>
      <UButton
        data-lorebooks-add-entry
        :icon="icons.plus"
        label="Add entry"
        size="xs"
        color="neutral"
        variant="outline"
        class="touch-target"
        @click="editing = null"
      />
      <UDropdownMenu :items="menu" :content="{ align: 'end' }">
        <UButton
          data-lorebooks-book-menu
          :icon="icons.ellipsis"
          size="xs"
          square
          color="neutral"
          variant="ghost"
          class="touch-target touch-square"
          title="More"
          :aria-label="`More for ${book.name}`"
        />
      </UDropdownMenu>
    </template>
    <template #search>
      <div class="flex flex-wrap items-center gap-2">
        <UInput
          v-if="entries.length > 0"
          v-model="search"
          data-lorebooks-search
          type="search"
          :icon="icons.search"
          placeholder="Search names, texts and keywords"
          aria-label="Search entries"
          class="min-w-0 max-w-md flex-1 basis-32"
        />
        <GuidedAddButton data-lorebooks-guided-add @click="guidedAdd" />
      </div>
      <LorebookSize
        v-if="book.size && book.size.entries > 0"
        class="mt-2"
        :size="book.size"
        :context-size="budget?.mcw"
        :lore-limit="budget?.lore_ceiling"
      />
    </template>
    <template #row="{ item }">
      <div :data-lorebook-entry="asEntry(item).id" class="relative min-w-0 rounded-md px-1.5 py-1.5 hover:bg-elevated/50">
        <div class="flex min-w-0 items-center gap-1">
          <!-- The whole row opens the entry; its controls stay above it. -->
          <button
            type="button"
            class="min-w-0 flex-1 cursor-pointer line-clamp-2 wrap-anywhere text-left text-sm font-medium after:absolute after:inset-0 after:rounded-md focus-visible:after:outline-2 focus-visible:after:outline-primary"
            :class="entrySpecFlags(asEntry(item)).enabled ? 'text-highlighted' : 'text-muted'"
            :data-entry-edit="asEntry(item).id"
            :title="asEntry(item).key"
            @click="editing = asEntry(item)"
          >{{ asEntry(item).key }}</button>
          <UButton
            :data-entry-star="asEntry(item).id"
            :icon="icons.star"
            size="xs"
            square
            :color="isStarred(item) ? 'primary' : 'neutral'"
            :variant="isStarred(item) ? 'soft' : 'ghost'"
            class="touch-target touch-square relative z-10"
            :aria-pressed="isStarred(item)"
            :disabled="writingId !== null"
            :title="isStarred(item) ? 'Remove from Notes' : 'Show in Notes'"
            :aria-label="`${isStarred(item) ? 'Remove from Notes' : 'Show in Notes'}: ${asEntry(item).key}`"
            @click="toggleStar(asEntry(item))"
          />
          <UDropdownMenu :items="entryMenu(asEntry(item))" :content="{ align: 'end' }">
            <UButton
              :data-entry-menu="asEntry(item).id"
              :icon="icons.ellipsis"
              size="xs"
              square
              color="neutral"
              variant="ghost"
              class="touch-target touch-square relative z-10"
              title="More"
              :aria-label="`More for ${asEntry(item).key}`"
            />
          </UDropdownMenu>
          <USwitch
            size="sm"
            class="relative z-10"
            :data-entry-toggle="asEntry(item).id"
            :model-value="entrySpecFlags(asEntry(item)).enabled"
            :disabled="writingId !== null"
            :aria-label="`Triggers of ${asEntry(item).key}`"
            :title="entrySpecFlags(asEntry(item)).enabled ? 'Triggers enabled' : 'Triggers off'"
            @update:model-value="toggle(asEntry(item), $event)"
          />
        </div>
        <p class="m-0 line-clamp-2 break-words text-xs text-muted">{{ entryDescription(asEntry(item)) }}</p>
        <div v-if="entryLabels(asEntry(item)).length > 0" class="mt-1 flex flex-wrap gap-1">
          <UBadge
            v-for="label in entryLabels(asEntry(item))"
            :key="label"
            :label="label"
            :title="entryLabelHelp(label)"
            color="neutral"
            variant="subtle"
            size="sm"
          />
        </div>
      </div>
    </template>
    <template #rows>
      <p data-lorebooks-entries-empty class="m-0 p-3 text-sm text-muted">
        {{ entries.length === 0 ? 'Empty so far. Add an entry for each fact the AI should know.' : 'No entry matches.' }}
      </p>
    </template>
  </ListPane>

  <ConfirmDialog
    :open="entryDeletion.open.value"
    title="Delete entry"
    :message="`Delete &quot;${entryDeletion.payload.value?.key ?? ''}&quot; from ${book.name}? This cannot be undone.`"
    confirm-label="Delete entry"
    cancel-label="Cancel"
    destructive
    :busy="entryDeletion.busy.value"
    :error="entryDeletion.error.value"
    @confirm="entryDeletion.confirm"
    @cancel="entryDeletion.cancel"
    @update:open="entryDeletion.onOpen"
  />
  <ConfirmDialog
    :open="bookDeletion.open.value"
    title="Delete lorebook"
    :message="`Delete &quot;${book.name}&quot; and its entries (${entries.length})? This cannot be undone.`"
    confirm-label="Delete lorebook"
    cancel-label="Cancel"
    destructive
    :busy="bookDeletion.busy.value"
    :error="bookDeletion.error.value"
    @confirm="bookDeletion.confirm"
    @cancel="bookDeletion.cancel"
    @update:open="bookDeletion.onOpen"
  />
</template>
