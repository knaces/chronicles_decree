<script setup lang="ts">
// Chats home (`/`): the last chat to resume, then every chat as cards with
// search, sort and filters. What is searched and filtered for stays in the
// address, so coming back from a chat finds the same list. Record ids are never
// shown.
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useIntervalFn, useNow } from '@vueuse/core';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import UEmpty from '@nuxt/ui/components/Empty.vue';
import UFileUpload from '@nuxt/ui/components/FileUpload.vue';
import UPage from '@nuxt/ui/components/Page.vue';
import UPageHeader from '@nuxt/ui/components/PageHeader.vue';
import UPageBody from '@nuxt/ui/components/PageBody.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import FirstRunGuide from '@/components/chat/FirstRunGuide.vue';
import ChatCard from '@/components/chat/ChatCard.vue';
import ChatRenameDialog from '@/components/chat/ChatRenameDialog.vue';
import ListPane from '@/components/container/ListPane.vue';
import FoldedList from '@/components/container/FoldedList.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { icons } from '@/design/icons';
import { downloadBlob, safeExportSlug } from '@/components/library/editors/download';
import { errorMessage } from '@/shared/errors';
import { openNewChat } from '@/surfaces/openers';
import {
  filterChatList,
  resolveWorkerBootError,
  sortChatList,
  useChatsStore,
  useCollectionsStore,
  useHealthStore,
  useSessionStore,
  whoKey,
} from '@/stores';
import type { ChatListItem, ChatSort, UiError } from '@/stores';
import type { Chat } from '@/contracts/wire.generated';

const SORT_OPTIONS: Array<{ label: string; value: ChatSort }> = [
  { label: 'Last active', value: 'active' },
  { label: 'Newest', value: 'created' },
  { label: 'Name', value: 'name' },
];
/** Least width of one chat as a card. */
const CARD_WIDTH = 400;

const route = useRoute();
const router = useRouter();
/** One clock for all cards: "5 minutes ago" stays true on a page left open. */
const now = useNow({ scheduler: (tick) => useIntervalFn(tick, 60_000) });
const chats = useChatsStore();
const session = useSessionStore();
const collections = useCollectionsStore();
const health = useHealthStore();

// --- Search, sort and filters, kept in the address ---------------------------

function queryText(key: string): string {
  const value = route.query[key];
  return typeof value === 'string' ? value : '';
}
function querySort(): ChatSort {
  const value = queryText('sort');
  return SORT_OPTIONS.find((option) => option.value === value)?.value ?? 'active';
}
const search = ref(queryText('q'));
const sort = ref<ChatSort>(querySort());
const universeFilter = ref(queryText('universe'));
const whoFilter = ref(queryText('with'));

function listQuery(): Record<string, string> {
  return {
    ...(search.value ? { q: search.value } : {}),
    ...(sort.value === 'active' ? {} : { sort: sort.value }),
    ...(universeFilter.value ? { universe: universeFilter.value } : {}),
    ...(whoFilter.value ? { with: whoFilter.value } : {}),
  };
}
watch([search, sort, universeFilter, whoFilter], () => {
  void router.replace({ query: listQuery() }).catch(() => undefined);
});
// The Chats link in the menu leads back to the plain list.
watch(
  () => route.query,
  (query) => {
    if (route.path !== '/' || Object.keys(query).length > 0) return;
    clearFilters();
    sort.value = 'active';
  },
);
const navError = ref<string | null>(null);
const pendingDelete = ref<Chat | null>(null);
const deleteBusy = ref(false);
const deleteError = ref<string | null>(null);

// --- Import -----------------------------------------------------------------

const importing = ref(false);
/** What the last imported chat refers to but this profile does not have. */
const imported = ref<{ id: string; unresolved: string[] } | null>(null);

const importFailure = ref<string | null>(null);

async function onImportFile(value: unknown): Promise<void> {
  const file = value as File | null | undefined;
  if (!file || importing.value) return;
  importing.value = true;
  imported.value = null;
  importFailure.value = null;
  try {
    const result = await chats.importArchive(file);
    if (!result) {
      // An import failure is not a list failure: retrying the list cannot help.
      importFailure.value = chats.error?.message ?? 'The import did not finish.';
      chats.clearError();
    }
    const id = result?.results[0]?.id;
    if (!result || !id) return;
    if (result.unresolved.length === 0) await router.push(`/chat/${id}`);
    else imported.value = { id, unresolved: result.unresolved };
  } finally {
    importing.value = false;
  }
}

const hasChats = computed(() => chats.chats.length > 0);
const workerError = computed<UiError | null>(() => resolveWorkerBootError(session));
const listError = computed(() => chats.error?.message ?? workerError.value?.message ?? null);
// The bar above the page already says that the server cannot be reached.
const listErrorShown = computed(() => listError.value !== null && (health.connection === 'ok' || !hasChats.value));
const listErrorMeta = computed(() => {
  const failure = chats.error ?? workerError.value;
  if (!failure) return undefined;
  const parts: string[] = [];
  if (failure.code) parts.push(`Code: ${failure.code}`);
  if (failure.requestId) parts.push(`Request ID: ${failure.requestId}`);
  return parts.length > 0 ? parts.join(' - ') : undefined;
});
// A worker/boot liveness error is a real terminal state, never masked by the
// uninitialized/loading skeleton predicate.
const loadingChats = computed(
  () => !listError.value && (chats.loading || !chats.initialized) && !hasChats.value,
);
function chatLabel(chat: Chat): string {
  return chat.name || 'Untitled chat';
}

const resumeItem = computed(() => {
  const items = chats.listItems.filter((item) => !item.chat.unreadable);
  return items.find((item) => item.chat.id === chats.lastChatId) ?? items[0];
});

const visibleItems = computed(() =>
  sortChatList(
    filterChatList(chats.listItems, {
      text: search.value,
      universe: universeFilter.value,
      who: whoFilter.value,
    }),
    sort.value,
  ),
);
const filtered = computed(
  () => search.value.trim() !== '' || universeFilter.value !== '' || whoFilter.value !== '',
);
const countLabel = computed(() => {
  const total = chats.listItems.length;
  const all = `${total} ${total === 1 ? 'chat' : 'chats'}`;
  return filtered.value ? `${visibleItems.value.length} of ${all}` : all;
});
const listKey = computed(() => JSON.stringify(listQuery()));

const byName = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label);

const universeOptions = computed(() => {
  const seen = new Map<string, string>();
  for (const { chat, universe } of chats.listItems) {
    if (chat.preview?.universe_id && universe) seen.set(chat.preview.universe_id, universe);
  }
  return [...seen].map(([value, label]) => ({ label, value })).sort(byName);
});
/** Scenarios and characters of the chats in the chosen universe. */
const whoOptions = computed(() => {
  const scenarios = new Set<string>();
  const cast = new Set<string>();
  for (const item of filterChatList(chats.listItems, { universe: universeFilter.value })) {
    if (item.scenario) scenarios.add(item.scenario);
    for (const name of item.cast) cast.add(name);
  }
  const group = (label: string, kind: 'scenario' | 'cast', names: Set<string>) =>
    names.size === 0
      ? []
      : [
          [
            { type: 'label' as const, label, value: '' },
            ...[...names].map((name) => ({ label: name, value: whoKey(kind, name) })).sort(byName),
          ],
        ];
  return [...group('Scenarios', 'scenario', scenarios), ...group('Characters', 'cast', cast)];
});

function setUniverse(value: unknown): void {
  universeFilter.value = typeof value === 'string' ? value : '';
  const known = whoOptions.value.some((group) => group.some((item) => item.value === whoFilter.value));
  if (!known) whoFilter.value = '';
}
function setWho(value: unknown): void {
  whoFilter.value = typeof value === 'string' ? value : '';
}
function clearFilters(): void {
  search.value = '';
  universeFilter.value = '';
  whoFilter.value = '';
}

const asItem = (row: unknown) => row as ChatListItem;
const rowKey = (row: unknown) => asItem(row).chat.id;

const deleteMessage = computed(() => {
  const chat = pendingDelete.value;
  if (!chat) return '';
  return `Delete "${chatLabel(chat)}"? Its messages, pictures and lorebook go with it. This cannot be undone.`;
});

function refreshChats(): void {
  void chats.refresh();
}

async function openChat(chat: Chat): Promise<void> {
  navError.value = null;
  void chats.recordLastChat(chat.id);
  try {
    await router.push(`/chat/${encodeURIComponent(chat.id)}`);
  } catch (err) {
    navError.value = errorMessage(err, 'Unable to open this chat.');
  }
}

function rowMenuItems({ chat }: ChatListItem): DropdownMenuItem[] {
  return [
    { label: 'Rename', icon: icons.pencil, onSelect: () => openRename(chat.id) },
    ...(chat.unreadable
      ? []
      : [{ label: 'Export', icon: icons.download, onSelect: () => void exportChat(chat) }]),
    { type: 'separator' },
    {
      label: 'Delete',
      color: 'error',
      icon: icons.trash,
      onSelect: () => openDelete(chat),
    },
  ];
}

/** The Resume card has no pin button, so its menu pins. */
function resumeMenuItems(item: ChatListItem): DropdownMenuItem[] {
  return [
    {
      label: item.pinned ? 'Unpin' : 'Pin to the top',
      icon: item.pinned ? icons.pinOff : icons.pin,
      onSelect: () => void chats.setPinned(item.chat.id, !item.pinned),
    },
    ...rowMenuItems(item),
  ];
}

const renameId = ref<string | null>(null);
const renameOpen = ref(false);
// Read live, so a retry after a conflict uses the refreshed revision.
const renameTarget = computed(() => chats.chats.find((chat) => chat.id === renameId.value) ?? null);

function openRename(id: string): void {
  renameId.value = id;
  renameOpen.value = true;
}

const exportFailure = ref<string | null>(null);
useOutcomeToasts({ failed: () => importFailure.value ?? exportFailure.value });

async function exportChat(chat: Chat): Promise<void> {
  exportFailure.value = null;
  const blob = await chats.exportArchive(chat.id);
  if (blob) {
    downloadBlob(blob, `${safeExportSlug(chatLabel(chat), 'chat')}.zip`);
    return;
  }
  // An export failure is not a list failure: retrying the list cannot help.
  exportFailure.value = chats.error?.message ?? 'The export did not finish.';
  chats.clearError();
}

function openDelete(chat: Chat): void {
  deleteError.value = null;
  pendingDelete.value = chat;
}

function cancelDelete(): void {
  if (deleteBusy.value) return;
  pendingDelete.value = null;
  deleteError.value = null;
}

function onDeleteOpen(open: boolean): void {
  if (open) return;
  if (deleteBusy.value) return;
  pendingDelete.value = null;
  deleteError.value = null;
}

async function confirmDelete(): Promise<void> {
  const target = pendingDelete.value;
  if (!target || deleteBusy.value) return;
  deleteBusy.value = true;
  deleteError.value = null;
  try {
    const ok = await chats.remove(target.id);
    if (!ok) {
      const failure = chats.error;
      const message = failure?.message ?? `Unable to delete "${chatLabel(target)}"`;
      deleteError.value = failure?.requestId
        ? `${message} (Request ID: ${failure.requestId})`
        : message;
      // Keep the shared store error clear so the list alert only reflects
      // list refresh failures.
      chats.clearError();
      return;
    }
    pendingDelete.value = null;
  } finally {
    deleteBusy.value = false;
  }
}

onMounted(() => {
  // The first visit loads the list; a later one reads what changed since.
  if (chats.initialized) void chats.refresh();
  else chats.init();
  void collections.ensureLoaded('universes');
});
</script>

<template>
  <UPage data-view="chats">
    <UPageHeader title="Chats" :as="{ title: 'h1' }" :ui="{ title: 'max-md:sr-only' }">
      <template #links>
        <UFileUpload
          v-slot="{ open }"
          data-chats-import-file
          accept=".zip,application/zip"
          :multiple="false"
          :preview="false"
          :model-value="null"
          class="w-auto"
          @update:model-value="onImportFile"
        >
          <UButton
            data-chats-import
            :icon="icons.upload"
            label="Import chat"
            size="sm"
            color="neutral"
            variant="outline"
            class="touch-target"
            :loading="importing"
            @click="open()"
          />
        </UFileUpload>
        <UButton
          :icon="icons.plus"
          label="New chat"
          size="sm"
          class="touch-target"
          @click="openNewChat()"
        />
      </template>
    </UPageHeader>
    <UPageBody data-chats-body class="overflow-y-auto gap-3 p-3 pb-0 *:mx-auto *:w-full *:max-w-[160rem] *:shrink-0">
      <UAlert
        v-if="imported"
        data-chats-imported
        color="warning"
        variant="subtle"
        :title="`Chat imported. ${imported.unresolved.length} ${imported.unresolved.length === 1 ? 'thing it used is' : 'things it used are'} not in this profile:`"
        :actions="[
          {
            label: 'Open chat',
            color: 'neutral',
            variant: 'outline',
            onClick: () => void router.push(`/chat/${imported?.id}`),
          },
        ]"
        close
        @update:open="imported = null"
      >
        <template #description>
          <FoldedList :items="imported.unresolved" />
        </template>
      </UAlert>

      <UAlert
        v-if="importFailure"
        data-chats-import-error
        color="error"
        variant="subtle"
        title="That file could not be imported. Choose a chat exported from Chronicles (.zip)."
        :description="importFailure"
        role="alert"
        close
        @update:open="importFailure = null"
      />

      <UAlert
        v-if="exportFailure"
        data-chats-export-error
        color="error"
        variant="subtle"
        title="This chat could not be exported."
        :description="exportFailure"
        role="alert"
        close
        @update:open="exportFailure = null"
      />

      <UAlert
        v-if="listErrorShown"
        color="error"
        variant="subtle"
        :title="listError ?? undefined"
        :description="listErrorMeta"
        role="alert"
        data-chats-error
      >
        <template #actions>
          <UButton
            label="Retry"
            size="xs"
            color="neutral"
            variant="outline"
            class="touch-target touch-square"
            :loading="chats.loading && !listError"
            @click="refreshChats"
          />
        </template>
      </UAlert>

      <UAlert v-if="navError" color="error" variant="subtle" :title="navError" role="alert" />

      <div
        v-if="loadingChats"
        data-chats-loading
        role="status"
        aria-busy="true"
        aria-live="polite"
        aria-label="Loading chats"
        class="w-full min-w-0 overflow-hidden rounded-md border border-default"
      >
        <span class="sr-only">Loading chats...</span>
        <div
          v-for="n in 4"
          :key="n"
          class="flex min-w-0 items-center gap-2 border-b border-default px-3 py-2.5 last:border-b-0 sm:gap-4 sm:px-4 sm:py-4"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-1">
            <USkeleton class="h-4 w-2/5 max-w-full" />
            <USkeleton class="h-3 w-1/4 max-w-full md:hidden" />
          </div>
          <div class="hidden w-36 shrink-0 md:block" data-chats-skeleton-updated>
            <USkeleton class="h-4 w-28 max-w-full" />
          </div>
          <div class="w-11 shrink-0"><USkeleton class="h-11 w-11 rounded-md" /></div>
        </div>
      </div>

      <template v-else-if="!hasChats">
        <FirstRunGuide v-if="!listError" />
      </template>

      <template v-else>
        <ChatCard
          v-if="resumeItem"
          resume
          :item="resumeItem"
          :now="now"
          :menu="resumeMenuItems(resumeItem)"
          @open="openChat(resumeItem.chat)"
        />
        <ListPane
          data-chats-list
          title="All chats"
          full-width
          frameless
          class="h-auto! min-h-80 flex-1 shrink!"
          :rows="visibleItems"
          :row-height="112"
          :row-key="rowKey"
          :column-width="CARD_WIDTH"
          :scroll-reset-key="listKey"
        >
          <template #actions>
            <span data-chats-count class="text-meta text-muted">{{ countLabel }}</span>
          </template>
          <template #search>
            <div data-chats-toolbar class="flex min-w-0 flex-wrap items-center gap-2">
              <UInput
                v-model="search"
                type="search"
                :icon="icons.search"
                placeholder="Search"
                title="Searches name, universe, scenario and character"
                aria-label="Search chats"
                :ui="{ base: 'touch-target' }"
                class="min-w-0 max-w-xl flex-1 basis-48"
              />
              <USelectMenu
                v-if="universeOptions.length > 1 || universeFilter"
                data-chats-filter-universe
                :model-value="universeFilter || undefined"
                :items="universeOptions"
                value-key="value"
                clear
                placeholder="Universe"
                aria-label="Filter by universe"
                title="Show the chats of one universe"
                class="touch-target min-w-0 max-w-56 flex-auto"
                @update:model-value="setUniverse"
              />
              <USelectMenu
                v-if="whoOptions.length > 0 || whoFilter"
                data-chats-filter-who
                :model-value="whoFilter || undefined"
                :items="whoOptions"
                value-key="value"
                clear
                placeholder="Scenario, cast"
                aria-label="Filter by scenario or character"
                title="Show the chats with this scenario or character"
                class="touch-target min-w-0 max-w-56 flex-auto"
                @update:model-value="setWho"
              />
              <USelect
                v-model="sort"
                :items="SORT_OPTIONS"
                aria-label="Sort chats"
                title="Sort the chats"
                class="touch-target min-w-0 max-w-40 flex-1 basis-28"
              />
            </div>
          </template>
          <template v-if="visibleItems.length === 0" #filters>
            <UEmpty variant="naked" description="No chats match." data-chats-no-match>
              <template #actions>
                <UButton
                  label="Clear search and filters"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  class="touch-target"
                  @click="clearFilters"
                />
              </template>
            </UEmpty>
          </template>
          <template #row="{ item }">
            <ChatCard
              :item="asItem(item)"
              :now="now"
              :menu="rowMenuItems(asItem(item))"
              @open="openChat(asItem(item).chat)"
              @pin="chats.setPinned(asItem(item).chat.id, !asItem(item).pinned)"
            />
          </template>
        </ListPane>
      </template>
    </UPageBody>
  </UPage>

  <ChatRenameDialog
    v-if="renameTarget"
    v-model:open="renameOpen"
    :chat-id="renameTarget.id"
    :name="renameTarget.name"
    :revision="renameTarget.revision"
  />

  <ConfirmDialog
    :open="pendingDelete !== null"
    title="Delete chat"
    :message="deleteMessage"
    confirm-label="Delete chat"
    cancel-label="Cancel"
    destructive
    :busy="deleteBusy"
    :error="deleteError"
    @update:open="onDeleteOpen"
    @confirm="confirmDelete"
    @cancel="cancelDelete"
  />
</template>
