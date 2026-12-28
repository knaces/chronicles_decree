<script setup lang="ts">
// The lorebook entries of the chat in one list, open in place of the panel's
// sections: its own ones, those of its universe and of the attached library
// lorebooks. All of them are changed here for this chat only. The list scrolls
// by itself, however many there are; an entry opens its editor in the same place.
import { computed, ref, watch } from 'vue';
import type { DropdownMenuItem } from '@nuxt/ui';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import ListPane from '@/components/container/ListPane.vue';
import { useToast } from '@nuxt/ui/composables/useToast';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { useOpenInApp } from '@/app/open-in-app';
import ChatEntryEditor from './ChatEntryEditor.vue';
import LorebookSize from './LorebookSize.vue';
import StarToggle from './StarToggle.vue';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import { CHAT_SOURCE, onText, useLoreRows } from '@/composables/lore-rows';
import type { LoreRow } from '@/composables/lore-rows';
import { useLoreSize } from '@/composables/lore-size';
import { icons } from '@/design/icons';
import { downloadJson, safeExportSlug } from '@/components/library/editors/download';
import GuidedAddButton from '@/components/guided/GuidedAddButton.vue';
import { useChatLoreStore, useChatStore, useGuidedStore } from '@/stores';
import { ALL_ENTRIES, CHANGED_ENTRIES, entryDescription, entryLabelHelp, entryLabels, filterBookEntries, REMOVED_ENTRIES } from './lore-helpers';

const props = defineProps<{
  /** What is shown first: a source, or one of the other filters. */
  filter: string;
  /** Start in the editor: an entry by its ref, or `null` to add one. */
  start?: string | null;
}>();
const emit = defineEmits<{ back: [] }>();

const lore = useChatLoreStore();
const chat = useChatStore();
const guided = useGuidedStore();
const openInApp = useOpenInApp();
const toast = useToast();
const { rows, rowOf, sources, saving, setOn, reset, remove, restore, libraryPath } = useLoreRows();
/** Limits of the chat's last prompt preview; absent until it has one. */
const budget = computed(() => chat.contextPreview?.budget ?? null);

const filter = ref(props.filter);
const search = ref('');
const matches = (row: LoreRow, by: string): boolean => {
  if (by === REMOVED_ENTRIES) return row.removed;
  if (row.removed) return false;
  if (by === CHANGED_ENTRIES) return row.change !== undefined;
  return by === ALL_ENTRIES || row.source.id === by;
};
const filters = computed(() => {
  const option = (value: string, label: string) => ({
    value,
    name: label,
    label: `${label} (${rows.value.filter((row) => matches(row, value)).length})`,
  });
  const own = option(CHAT_SOURCE, 'Lorebook of this chat');
  const shared = sources.value.map((source) => option(source.id, source.name));
  const extra = [option(CHANGED_ENTRIES, 'Changed for this chat'), option(REMOVED_ENTRIES, 'Removed from this chat')];
  return [
    ...(shared.length > 0 ? [option(ALL_ENTRIES, 'All entries')] : []),
    own,
    ...shared,
    ...extra.filter(({ value }) => value === filter.value || rows.value.some((row) => matches(row, value))),
  ];
});
const title = computed(() => filters.value.find(({ value }) => value === filter.value)?.name ?? 'Lorebook');
// A lorebook can be detached in another window while it is open here.
watch(filters, (list) => {
  if (!list.some(({ value }) => value === filter.value)) filter.value = CHAT_SOURCE;
});

const listed = computed(() => rows.value.filter((row) => matches(row, filter.value)));
const shown = computed(() => filterBookEntries(listed.value, search.value));
const isSource = computed(() => ![ALL_ENTRIES, CHANGED_ENTRIES, REMOVED_ENTRIES].includes(filter.value));
const removedHere = computed(() =>
  rows.value.filter((row) => row.removed && (filter.value === ALL_ENTRIES || row.source.id === filter.value)).length,
);
/** The switches of one shared lorebook are saved together; own entries each have theirs. */
const inBulk = computed(() => isSource.value && filter.value !== CHAT_SOURCE && listed.value.length > 1);

const { sizeOf, contextSize } = useLoreSize(() => listed.value);
const size = computed(() => {
  const used = sizeOf(listed.value.filter((row) => row.spec.enabled));
  return used && used.entries > 0 ? used : undefined;
});

function guidedAdd(): void {
  const chatId = lore.activeChatId;
  if (!chatId) return;
  void guided.openGuidedLoreEntry({
    chatId,
    id: chatId,
    name: 'the lorebook of this chat',
    entries: rows.value.filter((row) => !row.removed).map((row) => row.key),
  });
}

/** Entry whose editor is open; `null` adds a new one. */
const editing = ref<LoreRow | null | undefined>(typeof props.start === 'string' ? rowOf(props.start) : props.start);

// The kept draft opens, unless another entry is being edited.
watch(
  () => guided.landed,
  (now) => {
    if (!now?.entryId || !lore.activeChatId || now.host.book?.chatId !== lore.activeChatId) return;
    guided.landed = null;
    if (editing.value === undefined) editing.value = rowOf(`chat:${now.entryId}`);
  },
);

const switching = ref(false);
async function toggle(list: readonly LoreRow[], on: boolean): Promise<void> {
  if (switching.value) return;
  switching.value = true;
  try {
    await setOn(list, on);
  } finally {
    switching.value = false;
  }
}
const busy = computed(() => switching.value || saving.value !== '');

const deletion = useConfirmDelete<LoreRow>({
  run: async ({ own }) => (own && (await lore.deleteEntry(own.id, own.revision))) || { ok: false, error: lore.error },
  fallbackMessage: 'The entry could not be deleted',
});

const menu = computed<DropdownMenuItem[]>(() => [
  {
    label: 'Save as library lorebook',
    icon: icons.book,
    disabled: lore.entries.length === 0,
    onSelect: () => void saveToLibrary(),
  },
  { label: 'Export lorebook of this chat', icon: icons.download, onSelect: () => void exportBook() },
]);
async function saveToLibrary(): Promise<void> {
  const saved = (await lore.copyToLibrary())?.results[0];
  if (!saved) return;
  toast.add({
    title: 'The lorebook of this chat is saved in your library',
    description: `It is there as "${saved.name}". This chat keeps its own.`,
    color: 'success',
    actions: [
      {
        label: 'Open in library',
        color: 'neutral',
        variant: 'outline',
        onClick: () => void openInApp(`/library/lorebooks/${encodeURIComponent(saved.id ?? '')}`),
      },
    ],
  });
}
async function exportBook(): Promise<void> {
  const bundle = await lore.exportLorebook();
  if (bundle) downloadJson(bundle, `${safeExportSlug(chat.chat?.name ?? '', 'lorebook')}.json`);
}

function entryMenu(row: LoreRow): DropdownMenuItem[][] {
  const edit = { label: row.own ? 'Edit' : 'Edit for this chat', icon: icons.pencil, onSelect: () => (editing.value = row) };
  if (row.own) {
    return [[edit], [{ label: 'Delete entry', icon: icons.trash, color: 'error', onSelect: () => void deletion.request(row) }]];
  }
  const back = { label: 'Reset', icon: icons.rotateCcw, disabled: busy.value, onSelect: () => void reset(row) };
  if (row.gone) return [[edit, back]];
  return [
    [
      edit,
      ...(row.change ? [back] : []),
      { label: 'Remove from this chat', icon: icons.close, disabled: busy.value, onSelect: () => void remove(row) },
    ],
    [{ label: 'Open in library', icon: icons.book, onSelect: () => void openInApp(libraryPath(row.source)) }],
  ];
}

const emptyText = computed(() => {
  if (listed.value.length > 0) return 'No entry matches.';
  if (filter.value === CHAT_SOURCE) return 'Empty so far. Add an entry for each fact that matters in this story.';
  return 'Nothing here.';
});
const asRow = (item: unknown): LoreRow => item as LoreRow;
const rowKey = (item: unknown): string => asRow(item).ref;
</script>

<template>
  <div v-if="editing !== undefined" data-lorebooks-editor class="p-3">
    <ChatEntryEditor :row="editing" @close="editing = undefined" />
  </div>
  <ListPane
    v-else
    :data-lorebooks-selected="filter"
    :title="title"
    full-width
    :rows="shown.length > 0 ? shown : undefined"
    :row-key="rowKey"
    :row-height="64"
    :column-width="340"
    :scroll-reset-key="`${filter} ${search}`"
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
        title="Back to starred and lorebook"
        aria-label="Back to starred and lorebook"
        @click="emit('back')"
      />
    </template>
    <template #actions>
      <UButton
        data-lorebooks-add-entry
        :icon="icons.plus"
        label="Add entry"
        title="Add an entry to the lorebook of this chat"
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
          aria-label="More for the lorebook"
        />
      </UDropdownMenu>
    </template>
    <template #search>
      <div class="flex min-w-0 flex-col gap-2">
        <div class="flex flex-wrap items-center gap-2">
          <USelect
            v-model="filter"
            data-lorebooks-filter
            :items="filters"
            value-key="value"
            aria-label="Which entries to show"
            class="min-w-0 max-w-md flex-1 basis-40"
          />
          <UInput
            v-if="listed.length > 0 || search"
            v-model="search"
            data-lorebooks-search
            type="search"
            :icon="icons.search"
            placeholder="Search"
            aria-label="Search entries"
            class="min-w-0 max-w-md flex-1 basis-32"
          />
          <GuidedAddButton v-if="filter === CHAT_SOURCE" data-lorebooks-guided-add @click="guidedAdd" />
        </div>
        <LorebookSize
          v-if="size"
          :size="size"
          title="The entries that are on"
          :context-size="budget?.mcw ?? contextSize"
          :lore-limit="budget?.lore_ceiling"
        />
        <div v-if="inBulk || removedHere > 0" class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
          <template v-if="inBulk">
            <span data-lorebooks-on class="font-medium text-default">{{ onText(listed) }}</span>
            <span class="flex gap-1">
              <UButton
                v-for="on in [true, false]"
                :key="String(on)"
                :data-lorebooks-all="on ? 'on' : 'off'"
                :label="`${search.trim() ? 'Found' : 'All'} ${on ? 'on' : 'off'}`"
                :title="`Switch ${search.trim() ? 'the entries found' : 'all entries'} ${on ? 'on' : 'off'} for this chat`"
                size="xs"
                color="neutral"
                variant="outline"
                class="touch-target"
                :disabled="busy || shown.every((row) => row.spec.enabled === on)"
                @click="toggle(shown, on)"
              />
            </span>
          </template>
          <UButton
            v-if="removedHere > 0"
            data-lorebooks-show-removed
            :label="`${removedHere} removed from this chat: show`"
            size="xs"
            color="neutral"
            variant="link"
            class="touch-target px-0"
            @click="filter = REMOVED_ENTRIES"
          />
        </div>
      </div>
    </template>
    <template #row="{ item }">
      <div :data-lorebook-entry="asRow(item).ref" class="relative min-w-0 rounded-md px-1.5 py-1.5 hover:bg-accented/75">
        <div class="flex min-w-0 items-center gap-1">
          <template v-if="asRow(item).removed">
            <span class="min-w-0 flex-1 line-clamp-2 wrap-anywhere text-sm font-medium text-muted">{{ asRow(item).key }}</span>
            <UButton
              :data-entry-restore="asRow(item).ref"
              :icon="icons.rotateCcw"
              label="Restore"
              size="xs"
              color="neutral"
              variant="outline"
              class="touch-target"
              :disabled="busy"
              @click="restore(asRow(item))"
            />
          </template>
          <template v-else>
            <!-- The whole row opens the entry; its controls stay above it. -->
            <button
              type="button"
              class="min-w-0 flex-1 cursor-pointer line-clamp-2 wrap-anywhere text-left text-sm font-medium after:absolute after:inset-0 after:rounded-md focus-visible:after:outline-2 focus-visible:after:outline-primary"
              :class="asRow(item).spec.enabled ? 'text-highlighted' : 'text-muted'"
              :data-entry-edit="asRow(item).ref"
              :title="asRow(item).key"
              @click="editing = asRow(item)"
            >{{ asRow(item).key }}</button>
            <StarToggle :row="asRow(item)" class="relative z-10" />
            <UDropdownMenu :items="entryMenu(asRow(item))" :content="{ align: 'end' }">
              <UButton
                :data-entry-menu="asRow(item).ref"
                :icon="icons.ellipsis"
                size="xs"
                square
                color="neutral"
                variant="ghost"
                class="touch-target touch-square relative z-10"
                title="More"
                :aria-label="`More for ${asRow(item).key}`"
              />
            </UDropdownMenu>
            <USwitch
              size="sm"
              class="relative z-10"
              :data-entry-toggle="asRow(item).ref"
              :model-value="asRow(item).spec.enabled"
              :disabled="busy"
              :aria-label="`Use ${asRow(item).key} in this chat`"
              :title="asRow(item).spec.enabled ? 'On in this chat' : 'Off in this chat'"
              @update:model-value="toggle([asRow(item)], $event)"
            />
          </template>
        </div>
        <p class="m-0 line-clamp-2 break-words text-xs text-muted">{{ entryDescription(asRow(item)) }}</p>
        <div class="mt-1 flex flex-wrap gap-1 empty:hidden">
          <UBadge
            v-if="!isSource && !asRow(item).own"
            data-entry-source
            :label="asRow(item).source.name"
            title="The lorebook it comes from"
            color="neutral"
            variant="outline"
            size="sm"
          />
          <UBadge
            v-if="asRow(item).gone"
            data-entry-gone
            label="Only in this chat now"
            :title="`${asRow(item).source.name} no longer has this entry. This chat keeps it as you changed it.`"
            color="warning"
            variant="subtle"
            size="sm"
          />
          <UBadge
            v-else-if="asRow(item).change?.spec"
            data-entry-changed
            label="Changed for this chat"
            color="primary"
            variant="subtle"
            size="sm"
          />
          <UBadge
            v-for="label in entryLabels(asRow(item))"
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
      <p data-lorebooks-entries-empty class="m-0 p-3 text-sm text-muted">{{ emptyText }}</p>
    </template>
  </ListPane>

  <ConfirmDialog
    :open="deletion.open.value"
    title="Delete entry"
    :message="`Delete &quot;${deletion.payload.value?.key ?? ''}&quot; from the lorebook of this chat? This cannot be undone.`"
    confirm-label="Delete entry"
    cancel-label="Cancel"
    destructive
    :busy="deletion.busy.value"
    :error="deletion.error.value"
    @confirm="deletion.confirm"
    @cancel="deletion.cancel"
    @update:open="deletion.onOpen"
  />
</template>
