<script setup lang="ts">
// The chat's own top bar: name and scenario (the menu with what is done to the
// chat as a whole), how full the context is, and the one way to the app's pages, which open in a dialog over the chat. The side
// panels have their own tabs; on a phone, where those are away, one menu opens
// them too.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import { chatSettingsPath, lastPagePath, useChatRoute } from '@/app/chat-route';
import { CHAT_PAGES_TITLE } from '@/app/menus';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { useChatPanelToggle } from '@/components/chat/chat-panel-drawer';
import { icons } from '@/design/icons';
import ChatContextBar from '@/components/chat/ChatContextBar.vue';
import { downloadBlob, safeExportSlug } from '@/components/library/editors/download';
import ChatRenameDialog from '@/components/chat/ChatRenameDialog.vue';
import ChatScenarioDialog from '@/components/chat/ChatScenarioDialog.vue';
import { useChatCard } from '@/composables/chat-card';
import { panelTabsFor } from '@/composables/chatWorkspace';
import { useChatStore, useChatsStore, useCollectionsStore } from '@/stores';
import { formatUiErrorText } from '@/shared/errors';

const router = useRouter();
const chat = useChatStore();
const chats = useChatsStore();
const collections = useCollectionsStore();
const { isNarrow, closeDrawer, showPanel } = useChatPanelToggle();
const { chatId } = useChatRoute();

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

const {
  card: universeCard,
  cardName: universeLabel,
  scenario: scenarioValue,
  scenarioName,
} = useChatCard(() => chatId.value);
const contextLabel = computed(() =>
  [universeLabel.value, scenarioName.value].filter((part) => part.length > 0).join(' / '),
);

// --- Tools ------------------------------------------------------------------

// What the card tracks decides whether State is offered on a phone.
watch(
  () => chat.activeChatId,
  (id) => {
    if (id) void chat.loadExtensions?.(id);
  },
  { immediate: true },
);

function openPage(path: string): void {
  void router.push(path).catch(() => undefined);
}

function openPages(): void {
  openPage(lastPagePath());
}

const toolsButton = ref<{ $el?: unknown } | null>(null);
function toolsTrigger(): HTMLElement | null {
  const trigger = toolsButton.value?.$el;
  return trigger instanceof HTMLElement ? trigger : null;
}

const toolMenuItems = computed<DropdownMenuItem[][]>(() => [
  panelTabsFor(chatId.value)
    .filter(({ id }) => id !== 'chat.state' || (chat.extensionDefinitions?.length ?? 0) > 0)
    .map(({ id, label, icon }) => ({
      label,
      icon,
      onSelect: () => showPanel(chatId.value, id, toolsTrigger()),
    })),
  [{ label: CHAT_PAGES_TITLE, icon: icons.settings, onSelect: openPages }],
]);

// --- Chat menu actions -----------------------------------------------------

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
  const base = `Delete "${deleteLabel.value}"? Its messages, pictures and lorebook go with it. This cannot be undone.`;
  if (deleteLive.value) {
    return `${base}\n\nA reply is being written. Deleting stops it first.`;
  }
  return base;
});

function deleteErrorText(failure: typeof chats.error, id: string): string {
  const base = failure?.message ?? `Unable to delete chat #${id}`;
  let message = base;
  if (failure?.status === 409 && failure.current !== undefined) {
    message = `${base}. The chat changed in the meantime; try again.`;
  } else if (failure?.status === 409) {
    message = `${base}. Stop the reply and try again.`;
  }
  return formatUiErrorText({ message, requestId: failure?.requestId });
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
    downloadBlob(blob, `${safeExportSlug(chatName.value, 'chat')}.zip`);
    return;
  }
  if (chats.error) chat.reportActionError(chats.error);
  // Shown here; keep it out of the Chats list error state.
  chats.clearError();
}

const chatMenuItems = computed<DropdownMenuItem[]>(() => {
  const id = chatId.value;
  return [
    { type: 'label', slot: 'about' },
    { type: 'separator' },
    {
      label: 'Rename',
      icon: icons.pencil,
      disabled: !id,
      onSelect: () => {
        renameOpen.value = true;
      },
    },
    {
      label: 'Chat settings',
      icon: icons.settings,
      disabled: !id,
      onSelect: () => openPage(chatSettingsPath(id)),
    },
    { type: 'separator' },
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
    class="flex min-h-0 min-w-0 flex-1 items-center gap-1 md:gap-2"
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
      <!-- The bar cuts long names off; here they show whole. -->
      <template #about>
        <span class="flex max-w-80 min-w-0 flex-col text-sm font-normal" data-chat-menu-about>
          <span class="font-semibold wrap-anywhere text-highlighted">{{ chatName }}</span>
          <span v-if="universeLabel" class="wrap-anywhere text-muted">{{ universeLabel }}</span>
          <span v-if="scenarioName" class="wrap-anywhere text-muted">{{ scenarioName }}</span>
        </span>
      </template>
    </UDropdownMenu>

    <ChatContextBar v-if="chatId && chat.activeChatId === chatId" :key="chatId" :chat-id="chatId" />

    <span class="min-w-0 flex-1" aria-hidden="true" />

    <UDropdownMenu v-if="isNarrow" :items="toolMenuItems" :content="{ align: 'end' }">
      <UButton
        ref="toolsButton"
        :icon="icons.tools"
        label="Tools"
        color="neutral"
        variant="soft"
        size="sm"
        class="touch-target shrink-0"
        data-chat-tools-menu
      />
    </UDropdownMenu>
    <UTooltip v-else text="Library, connections, settings and debug">
      <UButton
        :icon="icons.settings"
        :label="CHAT_PAGES_TITLE"
        color="neutral"
        variant="ghost"
        size="sm"
        class="touch-target shrink-0"
        data-chat-tool="pages"
        @click="openPages"
      />
    </UTooltip>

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
