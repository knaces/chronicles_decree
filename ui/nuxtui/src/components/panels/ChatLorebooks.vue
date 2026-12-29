<script setup lang="ts">
// The Lorebooks dialog of a chat (`chat.lorebooks`, /chat/:id/lorebooks), also a
// window of its own. Laid out like the lorebooks of the library: the lorebooks
// the chat uses, the entries of one or all of them, and the entry in its form.
// Everything done here counts for this chat only. Where there is no room side by
// side, the three are one behind the other; the same elements stay, so what is
// typed stays too.
import { computed, nextTick, ref, shallowRef, watch } from 'vue';
import type { DropdownMenuItem } from '@nuxt/ui';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import DetailEmpty from '@/components/container/DetailEmpty.vue';
import ListPane from '@/components/container/ListPane.vue';
import SplitPaneLayout from '@/components/container/SplitPaneLayout.vue';
import type { PaneDescriptor } from '@/components/container/types';
import { useToast } from '@nuxt/ui/composables/useToast';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { useOpenInApp } from '@/app/open-in-app';
import ChatEntryEditor from './ChatEntryEditor.vue';
import LorebookSize from './LorebookSize.vue';
import LoreLoad from './LoreLoad.vue';
import LoreSources from './LoreSources.vue';
import StarToggle from './StarToggle.vue';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import { useContainerWidth } from '@/composables/use-container-width';
import { useNarrowDetailFocus } from '@/composables/use-narrow-detail-focus';
import { CHAT_SOURCE, onText, rowIsOn, useLoreRows } from '@/composables/lore-rows';
import type { LoreRow } from '@/composables/lore-rows';
import { entryIsSecret } from '@/composables/entry-form';
import { useLoreSize } from '@/composables/lore-size';
import { icons } from '@/design/icons';
import { downloadJson, safeExportSlug } from '@/components/library/editors/download';
import GuidedAddButton from '@/components/guided/GuidedAddButton.vue';
import { useChatLoreStore, useChatStore, useDraftsStore, useGuidedStore } from '@/stores';
import type { SurfaceContext } from '@/surfaces/types';
import { ALL_ENTRIES, CHANGED_ENTRIES, entryDescription, entryLabelColor, entryLabelHelp, entryLabels, entryMatchesSource, filterBookEntries, REMOVED_ENTRIES } from './lore-helpers';

/** `extra.source` is the lorebook to start with, `extra.entry` the entry by its ref. */
const props = defineProps<{ context?: SurfaceContext }>();
const emit = defineEmits<{ place: [extra: Record<string, string>] }>();

const lore = useChatLoreStore();
const chat = useChatStore();
const guided = useGuidedStore();
const drafts = useDraftsStore();
const openInApp = useOpenInApp();
const toast = useToast();
const { rows, rowOf, sources, saving, setOn, reset, remove, restore, libraryPath } = useLoreRows();
/** Limits of the chat's last prompt preview; absent until it has one. */
const budget = computed(() => chat.contextPreview?.budget ?? null);

const filter = ref(ALL_ENTRIES);
const search = ref('');
const names = computed<Record<string, string>>(() => ({
  [ALL_ENTRIES]: 'All entries',
  [CHAT_SOURCE]: 'Lorebook of this chat',
  [CHANGED_ENTRIES]: 'Changed for this chat',
  [REMOVED_ENTRIES]: 'Removed from this chat',
  ...Object.fromEntries(sources.value.map((source) => [source.id, source.name])),
}));
const title = computed(() => names.value[filter.value] ?? 'Lorebook');

const listed = computed(() => rows.value.filter((row) => entryMatchesSource(row, filter.value)));
const shown = computed(() => filterBookEntries(listed.value, search.value));
/** Found in the lorebooks that are not shown. */
const elsewhere = computed(() =>
  filter.value === ALL_ENTRIES || !search.value.trim()
    ? 0
    : filterBookEntries(rows.value.filter((row) => !row.removed && !entryMatchesSource(row, filter.value)), search.value).length,
);
const isSource = computed(() => ![ALL_ENTRIES, CHANGED_ENTRIES, REMOVED_ENTRIES].includes(filter.value));
const removedHere = computed(() =>
  rows.value.filter((row) => row.removed && (filter.value === ALL_ENTRIES || row.source.id === filter.value)).length,
);
/** The switches of one shared lorebook are saved together; own entries each have theirs. */
const inBulk = computed(() => isSource.value && filter.value !== CHAT_SOURCE && listed.value.length > 1);

const { sizeOf, contextSize } = useLoreSize(() => listed.value);
const size = computed(() => {
  const used = sizeOf(listed.value.filter(rowIsOn));
  return used && used.entries > 0 ? used : undefined;
});

function guidedAdd(): void {
  const chatId = lore.activeChatId;
  if (!chatId) return;
  void guided.openGuidedLoreEntry({
    chatId,
    id: chatId,
    name: 'the lorebook of this chat',
    entries: rows.value.filter((row) => !row.removed && !entryIsSecret(row.spec)).map((row) => row.key),
  });
}

// --- Columns, or steps where there is no room for them ---------------------------

const { target: layoutEl, width } = useContainerWidth();
const wide = computed(() => width.value === 0 || width.value >= 1080);
const narrow = computed(() => width.value > 0 && width.value < 720);
const sourcePanes: PaneDescriptor[] = [
  { id: 'lorebooks', title: 'Lorebooks', minWidth: 200, maxWidth: 360 },
  { id: 'lorebook', minWidth: 640, flex: true },
];
const entryPanes: PaneDescriptor[] = [
  { id: 'entries', title: 'Entries', minWidth: 300, maxWidth: 520 },
  { id: 'entry', title: 'Entry', minWidth: 320, flex: true },
];
const sourceWidths = ref([248, 1000]);
const entryWidths = ref([384, 700]);
/** The lorebooks are in front, where they do not fit beside the entries. */
const choosing = ref(false);

function choose(id: string): void {
  filter.value = id;
  choosing.value = false;
}

// --- The open entry ----------------------------------------------------------------

/** Entry whose form is open; `null` adds a new one. */
const editing = shallowRef<LoreRow | null | undefined>(undefined);
/** A saved entry opens again as it is stored now. */
const version = ref(0);
/** An entry to open as soon as it is read. */
const wanted = ref('');

const entryEl = ref<HTMLElement | null>(null);
const focus = useNarrowDetailFocus({
  narrow: () => narrow.value,
  open: () => editing.value !== undefined,
  detail: entryEl,
  scope: () => layoutEl.value,
  fallback: '[data-lorebooks-add-entry]',
});

/** Nothing typed in the open entry is lost: false when the user stays with it. */
async function leaveEntry(): Promise<boolean> {
  const typed = drafts.dirtyKeys.filter((key) => key.startsWith('entry_editor_'));
  if (typed.length > 0 && !(await drafts.requestLeave(typed))) return false;
  await nextTick();
  return true;
}
async function open(row: LoreRow | null): Promise<void> {
  choosing.value = false;
  if (row && row.ref === editing.value?.ref) return;
  focus.activate();
  if (!(await leaveEntry())) return focus.cancelPending();
  editing.value = row;
}
async function back(): Promise<void> {
  if (await leaveEntry()) editing.value = undefined;
}
function saved(ref: string): void {
  editing.value = narrow.value ? undefined : rowOf(ref);
  version.value += 1;
}

watch(
  () => props.context?.extra,
  (extra) => {
    const { source, entry } = extra ?? {};
    if (source) filter.value = source;
    wanted.value = entry ?? '';
  },
  { immediate: true },
);
watch(
  () => (wanted.value ? rowOf(wanted.value) : undefined),
  (row) => {
    if (!row) return;
    wanted.value = '';
    if (!entryMatchesSource(row, filter.value)) filter.value = row.source.id;
    void open(row);
  },
  { immediate: true },
);
// Changed from elsewhere, by its row or in another window: shown as it is now,
// unless something is typed over it.
watch(
  () => (editing.value ? rowOf(editing.value.ref) : undefined),
  (row, before) => {
    const { ref } = editing.value ?? {};
    if (!ref || before?.ref !== ref || drafts.dirtyKeys.some((key) => key.startsWith('entry_editor_'))) return;
    if (!row || row.removed) editing.value = undefined;
    else if (row.own?.revision !== editing.value?.own?.revision || JSON.stringify(row.spec) !== JSON.stringify(editing.value?.spec)) {
      editing.value = row;
      version.value += 1;
    }
  },
);
// Where the user is, for the window this moves to.
watch([filter, () => editing.value?.ref], ([source, entry]) => emit('place', { source, ...(entry && { entry }) }), {
  immediate: true,
});
// A lorebook can be detached, here or in another window, while it is shown.
watch(names, (list, before) => {
  if (!(filter.value in list) && filter.value in before) filter.value = ALL_ENTRIES;
});

// The kept draft opens, unless another entry is being edited.
watch(
  () => guided.landed,
  (now) => {
    if (!now?.entryId || !lore.activeChatId || now.host.book?.chatId !== lore.activeChatId) return;
    guided.landed = null;
    if (editing.value === undefined) wanted.value = `chat:${now.entryId}`;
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
  run: async (row) => {
    if (!row.own || !(await lore.deleteEntry(row.own.id, row.own.revision))) return { ok: false, error: lore.error };
    if (editing.value?.ref === row.ref) editing.value = undefined;
    return true;
  },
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
  const edit = { label: row.own ? 'Edit' : 'Edit for this chat', icon: icons.pencil, onSelect: () => void open(row) };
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
  return isSource.value ? 'This lorebook has no entries.' : 'Nothing here.';
});
const asRow = (item: unknown): LoreRow => item as LoreRow;
const rowKey = (item: unknown): string => asRow(item).ref;
</script>

<template>
  <div ref="layoutEl" data-chat-lorebooks class="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
    <LoreLoad :chat-id="context?.chatId">
      <SplitPaneLayout
        :panes="sourcePanes"
        :widths="sourceWidths"
        :stacked="wide ? undefined : choosing ? 0 : 1"
        @resize="sourceWidths = $event.widths"
      >
        <template #pane-0>
          <LoreSources :selected="filter" @select="choose" />
        </template>
        <template #pane-1>
          <SplitPaneLayout
            :panes="entryPanes"
            :widths="entryWidths"
            :stacked="narrow ? (editing === undefined ? 0 : 1) : undefined"
            @resize="entryWidths = $event.widths"
          >
            <template #pane-0>
              <ListPane
                :data-lorebooks-selected="filter"
                :title="title"
                full-width
                :rows="shown.length > 0 ? shown : undefined"
                :row-key="rowKey"
                :row-height="64"
                :current-key="editing?.ref"
                :scroll-reset-key="`${filter} ${search}`"
              >
                <template v-if="!wide" #leading>
                  <UButton
                    data-lorebooks-back
                    :icon="icons.chevronLeft"
                    label="Lorebooks"
                    size="xs"
                    color="neutral"
                    variant="soft"
                    class="touch-target -ms-1"
                    title="Choose another lorebook, or attach one"
                    @click="choosing = true"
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
                    @click="open(null)"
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
                      <UInput
                        v-if="listed.length > 0 || search"
                        v-model="search"
                        data-lorebooks-search
                        type="search"
                        :icon="icons.search"
                        placeholder="Search entries"
                        aria-label="Search entries"
                        class="min-w-0 flex-1 basis-48"
                      />
                      <GuidedAddButton v-if="filter === CHAT_SOURCE || filter === ALL_ENTRIES" data-lorebooks-guided-add @click="guidedAdd" />
                    </div>
                    <UButton
                      v-if="elsewhere > 0"
                      data-lorebooks-elsewhere
                      :label="`${elsewhere} more in the other lorebooks: show`"
                      size="xs"
                      color="neutral"
                      variant="link"
                      class="touch-target self-start px-0"
                      @click="filter = ALL_ENTRIES"
                    />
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
                  <div :data-lorebook-entry="asRow(item).ref" class="relative min-w-0 rounded-md px-1.5 py-1.5" :class="asRow(item).ref === editing?.ref ? 'bg-accented' : 'hover:bg-accented/75'">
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
                          :class="rowIsOn(asRow(item)) ? 'text-highlighted' : 'text-muted'"
                          :data-entry-edit="asRow(item).ref"
                          :title="asRow(item).key"
                          @click="open(asRow(item))"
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
                          :class="asRow(item).character?.away && 'opacity-50'"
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
                        v-if="!isSource"
                        data-entry-source
                        :ui="{ label: 'whitespace-normal wrap-anywhere' }"
                        :label="asRow(item).source.name"
                        :title="`From ${asRow(item).source.name}`"
                        color="neutral"
                        variant="outline"
                        size="sm"
                      />
                      <UBadge
                        v-if="asRow(item).own && asRow(item).character"
                        data-entry-character
                        :ui="{ label: 'whitespace-normal wrap-anywhere' }"
                        :label="`${asRow(item).character!.away ? 'Not in the party: ' : ''}${asRow(item).character!.name}`"
                        :title="asRow(item).character!.away ? 'About a character who is not in the party, so the AI does not get it until they are back' : 'Whom it is about'"
                        :color="asRow(item).character!.away ? 'warning' : 'neutral'"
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
                        :color="entryLabelColor(label)"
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
            </template>
            <template #pane-1>
              <div
                v-if="editing !== undefined"
                ref="entryEl"
                data-lorebooks-editor
                :tabindex="narrow ? -1 : undefined"
                class="flex min-h-0 min-w-0 flex-1 flex-col"
              >
                <div v-if="narrow" class="flex shrink-0 items-center border-b border-default px-2 py-1">
                  <UButton
                    data-lorebooks-entry-back
                    :icon="icons.chevronLeft"
                    label="Back to entries"
                    color="neutral"
                    variant="soft"
                    size="sm"
                    class="touch-target"
                    @click="back"
                  />
                </div>
                <ChatEntryEditor
                  :key="`${editing?.ref ?? 'new'}:${version}`"
                  :row="editing"
                  @saved="saved"
                  @close="editing = undefined"
                />
              </div>
              <DetailEmpty v-else text="Select an entry to read or change it for this chat." />
            </template>
          </SplitPaneLayout>
        </template>
      </SplitPaneLayout>
    </LoreLoad>
  </div>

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
