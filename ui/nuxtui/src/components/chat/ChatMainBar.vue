<script setup lang="ts">
// The chat's own top bar: name and scenario (the menu with what is done to the
// chat as a whole), how full the context is, and the tools used while playing.
// A tool opens a panel, or a page beside the chat; the chat itself stays open.
// On a phone the tools fold into one menu.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import { useChatRoute } from '@/app/chat-route';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { useChatPanelToggle } from '@/components/chat/chat-panel-drawer';
import { icons } from '@/design/icons';
import type { IconRef } from '@/design/icons';
import ChatContextBar from '@/components/chat/ChatContextBar.vue';
import { downloadBlob, safeExportSlug } from '@/components/library/editors/download';
import ChatRenameDialog from '@/components/chat/ChatRenameDialog.vue';
import ChatScenarioDialog from '@/components/chat/ChatScenarioDialog.vue';
import { openChatSettings } from '@/surfaces';
import {
  useChatStore,
  useChatWorkspaceStore,
  useChatsStore,
  useCollectionsStore,
  useConnectionsStore,
  scenarioLabel,
} from '@/stores';

const router = useRouter();
const chat = useChatStore();
const chats = useChatsStore();
const collections = useCollectionsStore();
const workspace = useChatWorkspaceStore();
const connections = useConnectionsStore();
const { isNarrow, closeDrawer, togglePanel, showPanel } = useChatPanelToggle();
const { chatRoute, chatId, pageOpen } = useChatRoute();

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
const scenarioName = computed(() => {
  const scenario = scenarioValue.value;
  if (!scenario) return '';
  const scenarios = universeCard.value?.data?.scenarios ?? [];
  const match = scenarios.find((entry) => entry.name === scenario);
  return scenarioLabel(match?.name || scenario);
});
const contextLabel = computed(() =>
  [universeLabel.value, scenarioName.value].filter((part) => part.length > 0).join(' / '),
);

// --- Tools ------------------------------------------------------------------

interface ChatTool {
  id: string;
  label: string;
  hint: string;
  icon: IconRef;
  active: boolean;
  run: (trigger: HTMLElement | null) => void;
}

function openPage(path: string): void {
  void router.push(path).catch(() => undefined);
}

function panelOpen(surfaceId: string): boolean {
  if (isNarrow.value || pageOpen.value) return false;
  const { left, right } = workspace.panelsFor(chatId.value);
  return [left, right].some((side) => !side.collapsed && side.active === surfaceId);
}

async function runPanel(surfaceId: string, trigger: HTMLElement | null): Promise<void> {
  const id = chatId.value;
  if (panelOpen(surfaceId)) {
    togglePanel(id, workspace.panelsFor(id).left.active === surfaceId ? 'left' : 'right');
    return;
  }
  // A page beside the chat takes the place of its panels.
  if (pageOpen.value && (await router.push(chatRoute.value?.fullPath ?? '/').catch(() => true))) return;
  showPanel(id, surfaceId, trigger);
}

// What the card tracks decides whether State is offered at all.
watch(
  () => chat.activeChatId,
  (id) => {
    if (id) void chat.loadExtensions?.(id);
  },
  { immediate: true },
);

function panelTool(surfaceId: string, label: string, hint: string, icon: IconRef): ChatTool {
  return {
    id: surfaceId,
    label,
    hint,
    icon,
    active: panelOpen(surfaceId),
    run: (trigger) => void runPanel(surfaceId, trigger),
  };
}

function openConnection(): void {
  const id = chat.selectedConnectionId;
  if (id) connections.select('connection', id);
  openPage('/connections/connections');
}

const tools = computed<ChatTool[]>(() => {
  if (!chatId.value) return [];
  const card = universeCard.value;
  return [
    ...(card
      ? [
          {
            id: 'card',
            label: 'Card',
            hint: `Edit ${universeLabel.value}`,
            icon: icons.globe,
            active: false,
            run: () => openPage(`/library/universes/${encodeURIComponent(card.id)}`),
          },
        ]
      : []),
    panelTool('chat.party', 'Party', 'You and the characters who speak beside the story', icons.users),
    panelTool('chat.lore', 'Lore', "This chat's own lore and pinned notes", icons.book),
    panelTool('chat.media', 'Gallery', 'Pictures made in this chat', icons.image),
    // Cards that track nothing have nothing to show there.
    ...((chat.extensionDefinitions?.length ?? 0) > 0
      ? [panelTool('chat.state', 'State', 'What the card keeps track of', icons.info)]
      : []),
    panelTool('chat.activity', 'Activity', 'What is being written or waits', icons.activity),
    {
      id: 'prompts',
      label: 'Prompts',
      hint: 'Prompts and instructions that shape the replies',
      icon: icons.list,
      active: false,
      run: () => openPage('/library/promptbook'),
    },
    {
      id: 'connection',
      label: 'Connection',
      hint: 'The connection and model this chat uses',
      icon: icons.plug,
      active: false,
      run: openConnection,
    },
    {
      id: 'settings',
      label: 'Chat settings',
      hint: 'Settings for this chat only',
      icon: icons.settings,
      active: false,
      run: () => openChatSettings(chatId.value),
    },
    {
      id: 'search',
      label: 'Search',
      hint: 'Search this chat',
      icon: icons.search,
      active: false,
      run: () => workspace.openSearch(chatId.value),
    },
  ];
});

const toolsButton = ref<{ $el?: unknown } | null>(null);
const toolMenuItems = computed<DropdownMenuItem[]>(() =>
  tools.value.map((tool) => ({
    label: tool.label,
    icon: tool.icon,
    onSelect: () => {
      const trigger = toolsButton.value?.$el;
      tool.run(trigger instanceof HTMLElement ? trigger : null);
    },
  })),
);

function runTool(tool: ChatTool, event: Event): void {
  tool.run(event.currentTarget instanceof HTMLElement ? event.currentTarget : null);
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
  const base = `Delete "${deleteLabel.value}"? Its messages, pictures and notes go with it. This cannot be undone.`;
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

const chatMenuItems = computed<DropdownMenuItem[]>(() => {
  const id = chatId.value;
  const branchReason = branchDisabledReason.value;
  return [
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
    <div v-else class="flex shrink-0 items-center gap-0.5" role="toolbar" aria-label="Chat tools" data-chat-tools>
      <UTooltip v-for="tool in tools" :key="tool.id" :text="tool.active ? `Hide ${tool.label}` : tool.hint">
        <UButton
          :icon="tool.icon"
          :color="tool.active ? 'primary' : 'neutral'"
          :variant="tool.active ? 'soft' : 'ghost'"
          size="sm"
          class="touch-target touch-square justify-center"
          :aria-label="tool.label"
          :aria-pressed="tool.active ? 'true' : undefined"
          :data-chat-tool="tool.id"
          @click="runTool(tool, $event)"
        >
          <span class="hidden 2xl:inline">{{ tool.label }}</span>
        </UButton>
      </UTooltip>
    </div>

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
