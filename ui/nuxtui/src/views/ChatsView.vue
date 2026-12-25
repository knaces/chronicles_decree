<script setup lang="ts">
// Chats home (`/`): compact header (title, Import and New chat); body toolbar
// (client search + local sort only, contract has no server sort), loading
// skeleton rows, inline error + Retry, guided first-run empty state, no-match
// state, and a vendor UTable list with row open and overflow Delete ->
// ConfirmDialog. Record ids are never shown. Below the md breakpoint the table
// drops the Updated column (it stays visible under the name) and the skeleton
// matches that geometry.
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useMediaQuery } from '@vueuse/core';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import UTable from '@nuxt/ui/components/Table.vue';
import type { TableColumn, TableRow } from '@nuxt/ui/components/Table.vue';
import UEmpty from '@nuxt/ui/components/Empty.vue';
import UFileUpload from '@nuxt/ui/components/FileUpload.vue';
import UPage from '@nuxt/ui/components/Page.vue';
import UPageHeader from '@nuxt/ui/components/PageHeader.vue';
import UPageBody from '@nuxt/ui/components/PageBody.vue';
import FirstRunGuide from '@/components/chat/FirstRunGuide.vue';
import ChatRenameDialog from '@/components/chat/ChatRenameDialog.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { formatTimestamp } from '@/components/chat/helpers';
import { icons } from '@/design/icons';
import { downloadBlob, safeExportSlug } from '@/components/library/editors/download';
import { errorMessage } from '@/shared/errors';
import { openNewChat } from '@/surfaces/openers';
import { resolveWorkerBootError, useChatsStore, useSessionStore } from '@/stores';
import type { UiError } from '@/stores';
import type { Chat } from '@/contracts/wire.generated';

type ChatSort = 'updated-desc' | 'updated-asc' | 'name-asc' | 'name-desc';

const SORT_OPTIONS: Array<{ label: string; value: ChatSort }> = [
  { label: 'Updated newest', value: 'updated-desc' },
  { label: 'Updated oldest', value: 'updated-asc' },
  { label: 'Name A-Z', value: 'name-asc' },
  { label: 'Name Z-A', value: 'name-desc' },
];

const router = useRouter();
const chats = useChatsStore();
const session = useSessionStore();

const search = ref('');
const sort = ref<ChatSort>('updated-desc');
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
const chatCountLabel = computed(() => {
  const count = chats.chats.length;
  return `${count} ${count === 1 ? 'chat' : 'chats'}`;
});

function chatLabel(chat: Chat): string {
  return chat.name || 'Untitled chat';
}

function compareUpdated(a: Chat, b: Chat): number {
  if (a.updated_at !== b.updated_at) return a.updated_at - b.updated_at;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function compareName(a: Chat, b: Chat): number {
  const order = chatLabel(a).localeCompare(chatLabel(b), undefined, {
    numeric: true,
    sensitivity: 'base',
  });
  if (order !== 0) return order;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function sortChats<T extends Chat>(list: readonly T[], mode: ChatSort): T[] {
  const sorted = [...list];
  switch (mode) {
    case 'updated-asc':
      sorted.sort(compareUpdated);
      break;
    case 'name-asc':
      sorted.sort(compareName);
      break;
    case 'name-desc':
      sorted.sort((a, b) => {
        const order = chatLabel(b).localeCompare(chatLabel(a), undefined, {
          numeric: true,
          sensitivity: 'base',
        });
        if (order !== 0) return order;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
      break;
    case 'updated-desc':
    default:
      sorted.sort((a, b) => compareUpdated(b, a));
      break;
  }
  return sorted;
}

const filteredChats = computed(() => chats.filterChats(search.value));
const visibleChats = computed<Chat[]>(() => sortChats(filteredChats.value, sort.value));
const hasMatches = computed(() => visibleChats.value.length > 0);

const narrowViewport = useMediaQuery('(max-width: 767px)');

const columns = computed<TableColumn<Chat>[]>(() => {
  const list: TableColumn<Chat>[] = [{ id: 'name', accessorKey: 'name', header: 'Name' }];
  if (!narrowViewport.value) {
    list.push(
      { id: 'updated', accessorKey: 'updated_at', header: 'Updated' },
    );
  }
  list.push({ id: 'actions', header: '', cell: () => '' });
  return list;
});

const deleteMessage = computed(() => {
  const chat = pendingDelete.value;
  if (!chat) return '';
  return `Delete "${chatLabel(chat)}"? This removes its rows, images, and notes and cannot be undone.`;
});

function refreshChats(): void {
  void chats.refresh();
}

function clearSearch(): void {
  search.value = '';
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

function onRowSelect(_event: Event, row: TableRow<Chat>): void {
  void openChat(row.original);
}

function rowMenuItems(chat: Chat): DropdownMenuItem[] {
  return [
    { label: 'Rename', icon: icons.pencil, onSelect: () => openRename(chat.id) },
    { label: 'Export', icon: icons.download, onSelect: () => void exportChat(chat) },
    { type: 'separator' },
    {
      label: 'Delete',
      color: 'error',
      icon: icons.trash,
      onSelect: () => openDelete(chat),
    },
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

async function exportChat(chat: Chat): Promise<void> {
  exportFailure.value = null;
  const blob = await chats.exportArchive(chat.id);
  if (blob) {
    downloadBlob(blob, `${safeExportSlug(chatLabel(chat), 'chat')}.tar.zst`);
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
  chats.init();
});
</script>

<template>
  <UPage data-view="chats">
    <UPageHeader title="Chats" :as="{ title: 'h1' }">
      <template #links>
        <UFileUpload
          v-slot="{ open }"
          data-chats-import-file
          accept=".zst,application/zstd"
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
            class="min-h-11"
            :loading="importing"
            @click="open()"
          />
        </UFileUpload>
        <UButton
          :icon="icons.plus"
          label="New chat"
          size="sm"
          class="min-h-11"
          @click="openNewChat()"
        />
      </template>
    </UPageHeader>
    <UPageBody data-chats-body class="overflow-y-auto gap-3 p-3 sm:p-4 *:w-full *:max-w-4xl">
      <div data-chats-toolbar class="flex min-w-0 flex-wrap items-center gap-2">
        <UInput
          v-model="search"
          :icon="icons.search"
          placeholder="Search chats"
          aria-label="Search chats"
          :ui="{ base: 'touch-target' }"
          class="w-full min-w-0 sm:w-auto sm:min-w-48 sm:flex-1"
        />
        <USelect
          v-model="sort"
          :items="SORT_OPTIONS"
          aria-label="Sort chats"
          class="w-full sm:w-48"
        />
        <span data-chats-count class="text-meta text-muted">{{ chatCountLabel }}</span>
      </div>

      <UAlert
        v-if="imported"
        data-chats-imported
        color="warning"
        variant="subtle"
        title="Chat imported; some things it used are not in this profile"
        :description="imported.unresolved.join(', ')"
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
      />

      <UAlert
        v-if="importFailure"
        data-chats-import-error
        color="error"
        variant="subtle"
        title="That file could not be imported. Choose a chat exported from Chronicles (.tar.zst)."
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
        v-if="listError"
        color="error"
        variant="subtle"
        :title="listError"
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
            class="min-h-11 min-w-11"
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

      <template v-else-if="!hasMatches">
        <UEmpty variant="naked" :description="`No chats match &quot;${search}&quot;.`">
          <template #actions>
            <UButton
              label="Clear search"
              size="xs"
              color="neutral"
              variant="ghost"
              class="min-h-11 min-w-11"
              @click="clearSearch"
            />
          </template>
        </UEmpty>
      </template>

      <UTable
        v-else
        :data="visibleChats"
        :columns="columns"
        :on-select="onRowSelect"
        caption="Chat list"
        :ui="{ root: 'isolate shrink-0', td: 'whitespace-normal' }"
      >
        <template #name-cell="{ row }">
          <span class="flex min-w-0 flex-col gap-0.5">
            <span class="break-words font-medium text-highlighted">
              {{ chatLabel(row.original) }}
            </span>
            <span
              v-if="narrowViewport"
              data-chats-row-updated
              class="break-words text-meta text-muted"
            >
              {{ formatTimestamp(row.original.updated_at) }}
            </span>
          </span>
        </template>
        <template #updated-cell="{ row }">
          <span>{{ formatTimestamp(row.original.updated_at) }}</span>
        </template>
        <template #actions-cell="{ row }">
          <div class="flex justify-end">
            <UDropdownMenu :items="rowMenuItems(row.original)">
              <UButton
                :icon="icons.ellipsis"
                color="neutral"
                variant="ghost"
                square
                size="sm"
                class="min-h-11 min-w-11"
                :aria-label="`Actions for ${chatLabel(row.original)}`"
              />
            </UDropdownMenu>
          </div>
        </template>
      </UTable>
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
