<script setup lang="ts">
// Center Chat History header: title, loaded turns count, Browse/Search
// trigger, Jump to latest, and Older pager buttons. While selection mode is
// active the action group is replaced by the selection toolbar (count, Delete
// selected with a live-count confirm, Clear, Exit selection).
import { computed, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { icons } from '@/design/icons';
import { selectionInfo } from './helpers';
import { useChatStore, useChatWorkspaceStore } from '@/stores';

const props = defineProps<{ chatId: string }>();

const emit = defineEmits<{
  'jump-latest': [];
  'load-older': [];
}>();

const chat = useChatStore();
const workspace = useChatWorkspaceStore();

// --- Title + loaded turns count -------------------------------------------

const turnsCount = computed(
  () => (chat.turns ?? []).filter((turn) => turn.key !== 'live').length,
);
const turnsLabel = computed(() => {
  const count = turnsCount.value;
  const suffix = chat.hasMoreRows ? '+' : '';
  return `${count} ${count === 1 ? 'turn' : 'turns'}${suffix}`;
});
const turnsTitle = computed(() =>
  chat.hasMoreRows ? 'Loaded turns; more history is available' : 'Loaded turns',
);

// --- Action group ----------------------------------------------------------

function browse(): void {
  if (!props.chatId) return;
  workspace.openSearch(props.chatId);
}

const jumpDisabled = computed(() => turnsCount.value === 0);
const jumpTitle = computed(() =>
  jumpDisabled.value ? 'No turns to jump to' : 'Jump to latest messages',
);

function jumpLatest(): void {
  if (jumpDisabled.value) return;
  emit('jump-latest');
}

const olderDisabled = computed(() => !chat.hasMoreRows || Boolean(chat.olderRowsLoading));
const olderLabel = computed(() => (chat.olderRowsLoading ? 'Loading older...' : 'Older'));
const olderTitle = computed(() => {
  if (chat.olderRowsLoading) return 'Loading older messages';
  if (!chat.hasMoreRows) return 'No older messages to load';
  return 'Load older messages';
});

function loadOlder(): void {
  if (olderDisabled.value) return;
  emit('load-older');
}

// --- Selection toolbar -----------------------------------------------------

const selectedIds = computed<string[]>(() => workspace.selectedIds ?? []);
const selectedCount = computed(() => selectedIds.value.length);
const deleteDisabledReason = computed<string | null>(() => {
  if (chat.isGenerating) return 'Cannot delete while generation is in progress';
  if (selectedCount.value === 0) return 'Select at least one message to delete';
  return null;
});
const deleteDisabled = computed(() => deleteDisabledReason.value !== null);

const rows = computed(() => chat.rows ?? []);
const images = computed(() => chat.images ?? []);
const info = computed(() => selectionInfo(rows.value, selectedIds.value, images.value));

const confirmOpen = ref(false);
const deleteBusy = ref(false);
const deleteError = ref<string | null>(null);

const confirmMessage = computed(() => {
  const current = info.value;
  return `Delete ${current.selectedCount} selected message(s) (contiguous range of ${current.rangeRowIds.length} row(s)) and ${current.imageCount} image(s)? This cannot be undone.`;
});

function orderedSelectedIds(): string[] {
  const order = new Map<string, number>();
  const sortedRows = [...rows.value].sort((a, b) => {
    if (a.position !== b.position) return a.position - b.position;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  sortedRows.forEach((row, index) => order.set(row.id, index));
  return [...selectedIds.value].sort((a, b) => {
    const ai = order.get(a);
    const bi = order.get(b);
    if (ai === undefined && bi === undefined) return a < b ? -1 : a > b ? 1 : 0;
    if (ai === undefined) return 1;
    if (bi === undefined) return -1;
    return ai - bi;
  });
}

function openDelete(): void {
  if (deleteDisabled.value) return;
  deleteError.value = null;
  confirmOpen.value = true;
}

function onConfirmOpen(open: boolean): void {
  if (open) return;
  if (deleteBusy.value) return;
  confirmOpen.value = false;
  deleteError.value = null;
}

function cancelDelete(): void {
  if (deleteBusy.value) return;
  confirmOpen.value = false;
  deleteError.value = null;
}

async function confirmDelete(): Promise<void> {
  if (deleteBusy.value) return;
  const ids = orderedSelectedIds();
  if (ids.length === 0) {
    deleteError.value = 'No messages are selected';
    return;
  }
  deleteBusy.value = true;
  deleteError.value = null;
  try {
    const ok = await chat.deleteRowsRange(ids);
    if (!ok) {
      const failure = chat.error;
      const message = failure?.message ?? 'Unable to delete selected messages';
      deleteError.value = failure?.requestId
        ? `${message} (Request ID: ${failure.requestId})`
        : message;
      chat.clearError();
      return;
    }
    confirmOpen.value = false;
    workspace.clearSelection();
  } finally {
    deleteBusy.value = false;
  }
}
</script>

<template>
  <section
    data-chat-history-header
    aria-label="Chat history header"
    class="shrink-0 border-b border-default bg-default"
  >
    <div class="flex min-h-11 shrink-0 flex-wrap items-center gap-2 px-3 py-1">
      <h2 class="shrink-0 text-sm font-semibold text-highlighted">Chat History</h2>
      <span
        data-turns-count
        class="shrink-0 text-meta text-muted"
        :title="turnsTitle"
      >
        {{ turnsLabel }}
      </span>

      <div
        v-if="!workspace.selectionMode"
        class="ms-auto flex flex-wrap items-center gap-1"
        role="group"
        aria-label="Chat history actions"
        data-header-actions
      >
        <UButton
          :icon="icons.search"
          label="Browse"
          color="neutral"
          variant="ghost"
          size="sm"
          class="min-h-11"
          aria-label="Browse chat history"
          title="Browse chat history"
          data-header-browse
          @click="browse"
        />
        <UButton
          :icon="icons.chevronsDown"
          label="Jump to latest"
          color="neutral"
          variant="ghost"
          size="sm"
          class="min-h-11"
          :disabled="jumpDisabled"
          :title="jumpTitle"
          data-header-jump
          @click="jumpLatest"
        />
        <UButton
          :icon="icons.chevronsUp"
          :label="olderLabel"
          color="neutral"
          variant="ghost"
          size="sm"
          class="min-h-11"
          :loading="Boolean(chat.olderRowsLoading)"
          :disabled="olderDisabled"
          :title="olderTitle"
          data-header-older
          @click="loadOlder"
        />
      </div>

      <div
        v-else
        role="toolbar"
        aria-label="Selection actions"
        class="ms-auto flex min-w-0 flex-1 flex-wrap items-center gap-2"
        data-selection-bar
      >
        <span
          role="status"
          aria-live="polite"
          class="text-sm font-medium text-highlighted"
          data-selection-count
        >
          {{ selectedCount }} selected
        </span>
        <div class="ms-auto flex flex-wrap items-center gap-1">
          <UTooltip :text="deleteDisabledReason ?? 'Delete selected messages'">
            <span class="inline-flex">
              <UButton
                :icon="icons.trash"
                label="Delete selected"
                color="error"
                variant="solid"
                size="sm"
                class="min-h-11"
                :disabled="deleteDisabled"
                data-selection-delete
                @click="openDelete"
              />
            </span>
          </UTooltip>
          <UButton
            label="Clear"
            color="neutral"
            variant="ghost"
            size="sm"
            class="min-h-11"
            :disabled="selectedCount === 0"
            data-selection-clear
            @click="workspace.clearSelection()"
          />
          <UButton
            label="Exit selection"
            color="neutral"
            variant="ghost"
            size="sm"
            class="min-h-11"
            data-selection-exit
            @click="workspace.exitSelection()"
          />
        </div>
      </div>
    </div>

    <ConfirmDialog
      :open="confirmOpen"
      title="Delete selected messages"
      :message="confirmMessage"
      confirm-label="Delete"
      cancel-label="Cancel"
      destructive
      :busy="deleteBusy"
      :error="deleteError"
      @update:open="onConfirmOpen"
      @confirm="confirmDelete"
      @cancel="cancelDelete"
    />
  </section>
</template>
