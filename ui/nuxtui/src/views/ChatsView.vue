<script setup lang="ts">
// Chats home (`/`): header context count + primary New chat CTA; body toolbar
// (client search + local sort only, contract has no server sort), loading
// skeleton rows, inline error + Retry, text-only empty/no-match states, and a
// vendor UTable list with row open and overflow Delete -> ConfirmDialog.
// Below the md breakpoint the table drops the ID/Updated columns (updated
// stays visible under the name) and the skeleton matches that geometry.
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
import AppContainer from '@/components/container/AppContainer.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { formatTimestamp } from '@/components/chat/helpers';
import { icons } from '@/design/icons';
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
  return chat.name || `Chat #${chat.id}`;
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
      { id: 'id', accessorKey: 'id', header: 'ID' },
      { id: 'updated', accessorKey: 'updated_at', header: 'Updated' },
    );
  }
  list.push({ id: 'actions', header: '', cell: () => '' });
  return list;
});

const deleteMessage = computed(() => {
  const chat = pendingDelete.value;
  if (!chat) return '';
  return `Delete chat #${chat.id} "${chatLabel(chat)}"? This removes its rows, images, and notes and cannot be undone.`;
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
    {
      label: 'Delete',
      color: 'error',
      icon: icons.trash,
      onSelect: () => openDelete(chat),
    },
  ];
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
      const message = failure?.message ?? `Unable to delete chat #${target.id}`;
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
  <AppContainer data-view="chats" variant="page" title="Chats">
    <template #context>{{ chatCountLabel }}</template>
    <template #actions>
      <UButton
        :icon="icons.plus"
        label="New chat"
        size="sm"
        class="min-h-11"
        @click="openNewChat"
      />
    </template>
    <template #body>
      <div data-chats-body class="flex min-w-0 flex-col gap-3 p-3 sm:p-4">
        <div data-chats-toolbar class="flex min-w-0 flex-wrap items-center gap-2">
          <UInput
            v-model="search"
            :icon="icons.search"
            placeholder="Search chats by name or #id"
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
        </div>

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
            <div class="hidden w-20 shrink-0 md:block" data-chats-skeleton-id>
              <USkeleton class="h-4 w-16 max-w-full" />
            </div>
            <div class="hidden w-36 shrink-0 md:block" data-chats-skeleton-updated>
              <USkeleton class="h-4 w-28 max-w-full" />
            </div>
            <div class="w-11 shrink-0"><USkeleton class="h-11 w-11 rounded-md" /></div>
          </div>
        </div>

        <template v-else-if="!hasChats">
          <p v-if="!listError" class="py-10 text-center text-sm text-muted">No chats yet.</p>
        </template>

        <template v-else-if="!hasMatches">
          <div class="flex flex-col items-center gap-2 py-10 text-center">
            <p class="text-sm text-muted">No chats match "{{ search }}".</p>
            <UButton
              label="Clear search"
              size="xs"
              color="neutral"
              variant="ghost"
              class="min-h-11 min-w-11"
              @click="clearSearch"
            />
          </div>
        </template>

        <UTable
          v-else
          :data="visibleChats"
          :columns="columns"
          :on-select="onRowSelect"
          caption="Chat list"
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
          <template #id-cell="{ row }">
            <span>#{{ row.original.id }}</span>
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
                  :aria-label="`Actions for chat #${row.original.id}`"
                />
              </UDropdownMenu>
            </div>
          </template>
        </UTable>
      </div>
    </template>
  </AppContainer>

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
