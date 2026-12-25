<script setup lang="ts">
// Chat-level controls rendered inside the single AppTopBar `#chat` slot (the
// top bar IS the Main Bar on `/chat/:id`): the chat name + Universe / Scenario
// label is the chat menu trigger (New chat, Rename, Search, Branch, Change
// scenario, Chat settings, Context/Inspect, Delete), then Close chat. Panel
// toggles render only below md, where panels are drawers; at md+ the workspace
// rails own expand/collapse. No own bar, brand, global menu, or duplicate chat
// header.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { useChatPanelToggle } from '@/components/chat/chat-panel-drawer';
import { icons } from '@/design/icons';
import { downloadBlob, safeExportSlug } from '@/components/library/editors/download';
import ChatRenameDialog from '@/components/chat/ChatRenameDialog.vue';
import ChatScenarioDialog from '@/components/chat/ChatScenarioDialog.vue';
import { openChatSettings, openNewChat } from '@/surfaces';
import {
  useChatStore,
  useChatWorkspaceStore,
  useChatsStore,
  useCollectionsStore,
} from '@/stores';

const route = useRoute();
const router = useRouter();
const chat = useChatStore();
const chats = useChatsStore();
const collections = useCollectionsStore();
const workspace = useChatWorkspaceStore();
const { isNarrow, drawerSide, closeDrawer, togglePanel } = useChatPanelToggle();

const chatId = computed(() => {
  const raw = route.params?.id;
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' ? value : '';
});

const activeChatDoc = computed(() => {
  if (!chatId.value || chat.activeChatId !== chatId.value) return null;
  return chat.chat ?? null;
});
const listedChat = computed(() => (chatId.value ? chats.get(chatId.value) : undefined));

const chatName = computed(() => {
  const name = listedChat.value?.name || activeChatDoc.value?.name || '';
  if (name.length > 0) return name;
  return chatId.value ? `Chat #${chatId.value}` : 'Chat';
});

const currentSettings = computed(() => {
  if (activeChatDoc.value?.settings) return activeChatDoc.value.settings;
  if (listedChat.value?.settings) return listedChat.value.settings;
  return null;
});

const universeId = computed(() => {
  const raw = currentSettings.value?.values?.['universe_id'];
  return typeof raw === 'string' ? raw.trim() : '';
});
const scenarioValue = computed(() => {
  const raw = currentSettings.value?.values?.['scenario'];
  return typeof raw === 'string' ? raw.trim() : '';
});
const universeCard = computed(() => {
  const id = universeId.value;
  if (!id) return undefined;
  return (collections.universes ?? []).find((universe) => universe.id === id);
});
const universeLabel = computed(() => {
  const card = universeCard.value;
  if (card) {
    const label = card.display_name || card.name || card.id;
    if (label) return label;
  }
  return universeId.value;
});
const scenarioLabel = computed(() => {
  const scenario = scenarioValue.value;
  if (!scenario) return '';
  const scenarios = universeCard.value?.data?.scenarios ?? [];
  const match = scenarios.find((entry) => entry.name === scenario);
  return match?.name || scenario;
});
const contextLabel = computed(() =>
  [universeLabel.value, scenarioLabel.value].filter((part) => part.length > 0).join(' / '),
);

// --- Panels ---------------------------------------------------------------

// Toggles exist only below md, where they drive the ephemeral overlay drawers.
const leftOpen = computed(() => drawerSide.value === 'left');
const rightOpen = computed(() => drawerSide.value === 'right');
const leftPanelLabel = computed(() => (leftOpen.value ? 'Hide left panel' : 'Show left panel'));
const rightPanelLabel = computed(() => (rightOpen.value ? 'Hide right panel' : 'Show right panel'));

function togglePanelSide(side: 'left' | 'right', event?: Event): void {
  if (!chatId.value) return;
  const target = event?.currentTarget;
  const triggerEl = target instanceof HTMLElement ? target : null;
  togglePanel(chatId.value, side, triggerEl);
}

// --- Chat menu actions -----------------------------------------------------

const hasRows = computed(() => (chat.rows?.length ?? 0) > 0);

const branchDisabledReason = computed<string | null>(() => {
  if (!chatId.value) return 'Open a chat to branch';
  if (chat.isGenerating) return 'Cannot branch while generation is in progress';
  if (!hasRows.value) return 'No messages to branch from';
  return null;
});

function lastRowId(): string | null {
  const ordered = [...(chat.rows ?? [])].sort((a, b) => {
    if (a.position !== b.position) return a.position - b.position;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return ordered[ordered.length - 1]?.id ?? null;
}

async function branchFromLatest(): Promise<void> {
  if (branchDisabledReason.value) return;
  const target = lastRowId();
  if (!target) return;
  const info = await chat.branchFrom(target);
  if (!info) return;
  try {
    await router.push(`/chat/${encodeURIComponent(info.id)}`);
  } catch {
    // Navigation aborted; the branch itself was created.
  }
}

const renameOpen = ref(false);
const scenarioOpen = ref(false);

const deleteOpen = ref(false);
const deleteBusy = ref(false);
const deleteError = ref<string | null>(null);

const deleteName = computed(() => listedChat.value?.name || activeChatDoc.value?.name || '');
const deleteLabel = computed(() =>
  deleteName.value.length > 0
    ? deleteName.value
    : chatId.value
      ? `Chat #${chatId.value}`
      : 'Chat',
);
const deleteRevision = computed(
  () => listedChat.value?.revision ?? activeChatDoc.value?.revision ?? 0,
);
const deleteLive = computed(() => chatIsLive(chatId.value));
const DELETE_CANCEL_SETTLE_TIMEOUT_MS = 10_000;

function chatIsLive(id: string): boolean {
  return id.length > 0 && chat.activeChatId === id && chat.isGenerating === true;
}

/**
 * Wait for a live text action/job to settle after the cancel intent is
 * enqueued; bounded so a stuck cancel falls through to DELETE where the server
 * live-action 409 remains the final authority.
 */
function waitForChatIdle(id: string, timeoutMs = DELETE_CANCEL_SETTLE_TIMEOUT_MS): Promise<void> {
  if (!chatIsLive(id)) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopWatch: () => void = () => undefined;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      stopWatch();
      if (timer !== null) clearTimeout(timer);
      resolve();
    };
    stopWatch = watch(
      () => chatIsLive(id),
      (live) => {
        if (!live) finish();
      },
      { flush: 'sync' },
    );
    timer = setTimeout(finish, timeoutMs);
  });
}

const deleteMessage = computed(() => {
  if (!chatId.value) return '';
  const base = `Delete "${deleteLabel.value}"? This removes its rows, images, and notes and cannot be undone.`;
  if (deleteLive.value) {
    return `${base}\n\nGeneration is in progress. Deleting will stop the generation first.`;
  }
  return base;
});

function deleteErrorText(failure: typeof chats.error, id: string): string {
  const base = failure?.message ?? `Unable to delete chat #${id}`;
  let message = base;
  if (failure?.status === 409 && failure.current !== undefined) {
    message = `${base}. The chat was updated and its revision refreshed; retry Delete chat.`;
  } else if (failure?.status === 409) {
    message = `${base}. Stop the generation and retry.`;
  }
  return failure?.requestId ? `${message} (Request ID: ${failure.requestId})` : message;
}

function openDelete(): void {
  if (!chatId.value) return;
  deleteError.value = null;
  deleteOpen.value = true;
}

function onDeleteOpen(open: boolean): void {
  if (open) return;
  if (deleteBusy.value) return;
  deleteOpen.value = false;
  deleteError.value = null;
}

function cancelDelete(): void {
  if (deleteBusy.value) return;
  deleteOpen.value = false;
  deleteError.value = null;
}

async function confirmDelete(): Promise<void> {
  const id = chatId.value;
  if (!id || deleteBusy.value) return;
  deleteBusy.value = true;
  deleteError.value = null;
  try {
    if (chatIsLive(id)) {
      try {
        const stopResult = await chat.stop();
        if (stopResult.ok) await waitForChatIdle(id);
      } catch {
        // Cancel failure falls through: server 409 remains the live-action authority.
      }
    }
    const ok = await chats.remove(id, deleteRevision.value);
    if (!ok) {
      deleteError.value = deleteErrorText(chats.error, id);
      chats.clearError();
      return;
    }
    deleteOpen.value = false;
    try {
      await router.push('/');
    } catch {
      // Navigation aborted; the chat was deleted.
    }
  } finally {
    deleteBusy.value = false;
  }
}

async function exportChat(id: string): Promise<void> {
  const blob = await chats.exportArchive(id);
  if (blob) {
    downloadBlob(blob, `${safeExportSlug(chatName.value, 'chat')}.tar.zst`);
    return;
  }
  if (chats.error) chat.reportActionError(chats.error);
  // Shown here; keep it out of the Chats list error state.
  chats.clearError();
}

function closeChat(): void {
  void router.push('/');
}

const chatMenuItems = computed<DropdownMenuItem[]>(() => {
  const id = chatId.value;
  const branchReason = branchDisabledReason.value;
  return [
    {
      label: 'New chat',
      icon: icons.plus,
      onSelect: () => {
        openNewChat();
      },
    },
    {
      label: 'Rename',
      icon: icons.pencil,
      disabled: !id,
      onSelect: () => {
        renameOpen.value = true;
      },
    },
    { type: 'separator' },
    {
      label: 'Search',
      icon: icons.search,
      disabled: !id,
      onSelect: () => {
        if (id) workspace.openSearch(id);
      },
    },
    {
      label: 'Branch',
      icon: icons.branch,
      disabled: branchReason !== null,
      ...(branchReason ? { description: branchReason } : {}),
      onSelect: () => {
        void branchFromLatest();
      },
    },
    {
      label: 'Change scenario',
      icon: icons.play,
      disabled: !universeCard.value,
      ...(universeCard.value ? {} : { description: 'This chat has no universe card' }),
      onSelect: () => {
        scenarioOpen.value = true;
      },
    },
    {
      label: 'Chat settings',
      icon: icons.settings,
      disabled: !id,
      onSelect: () => {
        if (id) openChatSettings(id);
      },
    },
    // Cards that track nothing have nothing to show there.
    ...(id && (chat.extensionDefinitions?.length ?? 0) > 0
      ? [
          {
            label: 'State',
            icon: icons.info,
            onSelect: () => workspace.openPanelSurface(id, 'chat.state'),
          },
        ]
      : []),
    {
      label: 'Context/Inspect',
      icon: icons.list,
      disabled: !id,
      onSelect: () => {
        if (id) workspace.openPanelSurface(id, 'chat.context');
      },
    },
    {
      label: 'Export chat',
      icon: icons.download,
      disabled: !id,
      onSelect: () => {
        void exportChat(id);
      },
    },
    { type: 'separator' },
    {
      label: 'Delete chat',
      icon: icons.trash,
      color: 'error',
      disabled: !id,
      onSelect: () => openDelete(),
    },
  ];
});

onMounted(() => {
  chats.init();
  void collections.ensureLoaded('universes');
});

onBeforeUnmount(() => {
  closeDrawer({ restoreFocus: false });
});
</script>

<template>
  <div
    data-chat-main-bar
    class="flex min-h-0 min-w-0 flex-1 items-center gap-1 md:border-l md:border-default md:pl-2"
  >
    <UDropdownMenu :items="chatMenuItems" :content="{ align: 'start' }">
      <UButton
        :trailing-icon="icons.chevronDown"
        color="neutral"
        variant="ghost"
        size="sm"
        class="touch-target min-w-0 max-w-96"
        :aria-label="`Chat menu: ${chatName}`"
        aria-haspopup="menu"
        :title="contextLabel ? `${chatName} (${contextLabel})` : chatName"
        data-chat-menu-trigger
      >
        <span class="flex min-w-0 flex-col items-start text-left" data-chat-label>
          <span class="max-w-full truncate font-semibold text-highlighted" data-chat-name>
            {{ chatName }}
          </span>
          <span
            v-if="contextLabel"
            class="max-w-full truncate text-meta font-normal text-muted max-md:hidden"
            data-chat-context-label
          >
            {{ contextLabel }}
          </span>
        </span>
      </UButton>
    </UDropdownMenu>

    <span class="min-w-0 flex-1" aria-hidden="true" />

    <div v-if="isNarrow" class="flex shrink-0 items-center gap-1" data-chat-panel-toggles>
      <UButton
        :icon="leftOpen ? icons.panelLeftClose : icons.panelLeftOpen"
        color="neutral"
        variant="ghost"
        square
        class="touch-target touch-square justify-center"
        :aria-label="leftPanelLabel"
        :aria-pressed="leftOpen ? 'true' : 'false'"
        :title="leftPanelLabel"
        data-toggle-left-panel
        @click="togglePanelSide('left', $event)"
      />
      <UButton
        :icon="rightOpen ? icons.panelRightClose : icons.panelRightOpen"
        color="neutral"
        variant="ghost"
        square
        class="touch-target touch-square justify-center"
        :aria-label="rightPanelLabel"
        :aria-pressed="rightOpen ? 'true' : 'false'"
        :title="rightPanelLabel"
        data-toggle-right-panel
        @click="togglePanelSide('right', $event)"
      />
    </div>

    <UButton
      :icon="icons.close"
      color="neutral"
      variant="ghost"
      size="sm"
      square
      class="touch-target touch-square shrink-0 justify-center"
      aria-label="Close chat"
      title="Close chat"
      data-close-chat
      @click="closeChat"
    />

    <ChatRenameDialog
      v-model:open="renameOpen"
      :chat-id="chatId"
      :name="deleteName"
      :revision="deleteRevision"
    />

    <ChatScenarioDialog
      v-model:open="scenarioOpen"
      :universe="universeCard ?? null"
      :scenario="scenarioValue"
    />

    <ConfirmDialog
      :open="deleteOpen"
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
  </div>
</template>
