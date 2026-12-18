<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { Button, Message, Skeleton, Tag, useToast } from 'openvue';
import {
  ExclamationTriangleIcon,
  RefreshIcon,
  SearchIcon,
  WindowMaximizeIcon,
} from '@/design';
import { useChatStore, useJobsStore, useUiStateStore } from '@/stores';
import {
  openChatSettings,
  openContextInspector,
  openExtensionViewer,
  openOverlay,
} from '@/surfaces';
import { RAIL_TAB_SETS } from '@/surfaces/registry';
import { useMediaQuery } from '@/composables/useMediaQuery';
import { useHotkeys } from '@/composables/useHotkeys';
import { drawerSide, toggleDrawerSide } from '@/app/shell-state';
import { railSignals, railSideCount, railSideLive } from '@/components/shell/rail-helpers';
import ChatHistory from '@/components/chat/ChatHistory.vue';
import Composer from '@/components/chat/Composer.vue';
import ConnectionPicker from '@/components/chat/ConnectionPicker.vue';
import SearchStrip from '@/components/chat/SearchStrip.vue';
import StaleBanner from '@/components/chat/StaleBanner.vue';

const route = useRoute();
const router = useRouter();
const toast = useToast();
const chat = useChatStore();
const jobs = useJobsStore();
const ui = useUiStateStore();
const narrow = useMediaQuery('(max-width: 900px)');

const chatId = computed(() => {
  const raw = route.params.id;
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw) && typeof raw[0] === 'string') return raw[0];
  return '';
});

watch(
  chatId,
  (id) => {
    if (!id) return;
    void chat.openChat(id);
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  chat.closeChat();
});

interface ChatHistoryHandle {
  jumpToLatest?: () => void;
  stepTurn?: (delta: -1 | 1) => void;
  stepVariant?: (delta: -1 | 1) => void;
  newCount?: number;
}

const selectionMode = ref(false);
const searchOpen = ref(false);
const searchSeed = ref('');
const historyRef = ref<ChatHistoryHandle | null>(null);

function modalDialogOpen(): boolean {
  if (typeof document === 'undefined') return false;
  return document.querySelector('[role="dialog"][aria-modal="true"]') !== null;
}

function chatHotkey(action: (history: ChatHistoryHandle) => void): void {
  if (modalDialogOpen()) return;
  const history = historyRef.value;
  if (history) action(history);
}

useHotkeys(
  {
    'chat.prevTurn': () => chatHotkey((history) => history.stepTurn?.(-1)),
    'chat.nextTurn': () => chatHotkey((history) => history.stepTurn?.(1)),
    'chat.latestTurn': () => chatHotkey((history) => history.jumpToLatest?.()),
    'chat.prevVariant': () => chatHotkey((history) => history.stepVariant?.(-1)),
    'chat.nextVariant': () => chatHotkey((history) => history.stepVariant?.(1)),
  },
  { scope: 'chat' },
);
const jumpCount = computed(() => {
  const value = historyRef.value?.newCount;
  return typeof value === 'number' && value > 0 ? value : 0;
});
const jumpLabel = computed(() =>
  jumpCount.value > 0 ? `Jump to latest (${jumpCount.value})` : 'Jump to latest',
);

const initialLoading = computed(() => chat.loading && !chat.chat);
const openError = computed(() => {
  if (chat.loading || chat.chat) return null;
  return chat.error;
});

const title = computed(() => chat.chat?.name || chatId.value || 'Chat');

function retryOpen(): void {
  if (!chatId.value) return;
  void chat.openChat(chatId.value);
}

function toggleSearch(): void {
  if (searchOpen.value) {
    searchOpen.value = false;
    return;
  }
  searchSeed.value = '';
  searchOpen.value = true;
}

function openSearchFromComposer(query: string): void {
  searchSeed.value = query;
  searchOpen.value = true;
}

function closeSearch(): void {
  searchOpen.value = false;
}

function openHistoryBrowser(): void {
  openOverlay('history-search', {
    surfaceId: 'history-search',
    chatId: chat.activeChatId ?? undefined,
  });
}

function activeChatIdForSurfaces(): string {
  return chat.activeChatId ?? chatId.value;
}

function openContext(): void {
  openContextInspector(activeChatIdForSurfaces());
}

function openExtensions(): void {
  openExtensionViewer(activeChatIdForSurfaces());
}

function openChatSettingsPanel(): void {
  openChatSettings(activeChatIdForSurfaces());
}

function jumpToLatest(): void {
  if (typeof historyRef.value?.jumpToLatest === 'function') historyRef.value.jumpToLatest();
}

async function branchFromLatest(): Promise<void> {
  if (chat.isGenerating) return;
  const ordered = [...chat.rows].sort((a, b) => a.position - b.position);
  const target = ordered[ordered.length - 1];
  if (!target) return;
  const info = await chat.branchFrom(target.id);
  if (info) {
    toast.add({ severity: 'success', summary: 'Branch created', life: 2000 });
    await router.push(`/chat/${encodeURIComponent(info.id)}`);
  } else {
    toast.add({
      severity: 'error',
      summary: 'Could not branch chat',
      detail: chat.error?.message ?? 'Unknown error',
      life: 5000,
    });
  }
}

const railSignalsNow = computed(() =>
  railSignals({
    partyMembers: chat.party?.members?.length ?? 0,
    starredNotes: chat.starred?.length ?? 0,
    queuedJobs: jobs.queuedJobs?.length ?? 0,
    activeJobs: jobs.activeCount ?? 0,
    images: chat.images?.length ?? 0,
    generating: chat.isGenerating === true,
    imageJobsActive: (chat.images ?? []).some(
      (image) => image.status === 'queued' || image.status === 'generating',
    ),
  }),
);

const leftRailCount = computed(() =>
  railSideCount('left', railSignalsNow.value, RAIL_TAB_SETS.left),
);
const rightRailCount = computed(() =>
  railSideCount('right', railSignalsNow.value, RAIL_TAB_SETS.right),
);
const leftRailLive = computed(() => railSideLive(railSignalsNow.value, RAIL_TAB_SETS.left));
const rightRailLive = computed(() => railSideLive(railSignalsNow.value, RAIL_TAB_SETS.right));

function railOpenState(side: 'left' | 'right'): boolean {
  if (narrow.value) return drawerSide.value === side;
  return side === 'left' ? ui.layout.leftRailOpen : ui.layout.rightRailOpen;
}

function toggleRailSide(side: 'left' | 'right'): void {
  if (narrow.value) {
    toggleDrawerSide(side);
    return;
  }
  void ui.toggleRail(side);
}

const latestTurn = computed(() => chat.turns[chat.turns.length - 1] ?? null);
const turnLabel = computed(() => {
  const turn = latestTurn.value;
  if (!turn) return 'No turns yet';
  return turn.orphan ? 'Ungrouped tail' : `Turn ${turn.turnOrdinal}`;
});
const turnCountLabel = computed(() => {
  const turns = chat.turns.length;
  const rows = `${chat.rows.length}${chat.hasMoreRows ? '+' : ''}`;
  return `${turns} turn${turns === 1 ? '' : 's'} - ${rows} row${chat.rows.length === 1 ? '' : 's'}`;
});
const syncLabel = computed(() => {
  if (chat.resyncing) return 'Resyncing';
  if (chat.outOfSync) return 'Out of sync';
  if (chat.chatHealth === 'offline') return 'Offline';
  if (chat.chatHealth === 'stale') return 'Stale';
  if (chat.chatHealth === 'resyncing') return 'Resyncing';
  return 'Synced';
});
const syncSeverity = computed<'success' | 'warn' | 'danger' | 'info'>(() => {
  if (chat.resyncing) return 'info';
  if (chat.outOfSync || chat.chatHealth === 'stale') return 'warn';
  if (chat.chatHealth === 'offline') return 'danger';
  return 'success';
});

// Live-region announcements only for generation start/commit/stop/fail.
const announcement = ref('');
let lastAnnouncedJob = '';

watch(
  () => chat.isGenerating,
  (busy, wasBusy) => {
    if (busy && !wasBusy) {
      announcement.value = 'Generation started';
    } else if (!busy && wasBusy) {
      const notice = chat.jobErrorNotice;
      announcement.value = notice
        ? `Generation failed: ${notice.message}`
        : 'Generation finished';
    }
  },
);

watch(
  () => chat.jobErrorNotice,
  (notice) => {
    if (!notice) return;
    if (notice.jobId === lastAnnouncedJob) return;
    lastAnnouncedJob = notice.jobId;
    if (!chat.isGenerating) {
      announcement.value = `Generation failed: ${notice.message}`;
    }
  },
);
</script>

<template>
  <div class="chat-view u-col">
    <div class="u-sr-only" role="status" aria-live="polite" aria-atomic="true">
      {{ announcement }}
    </div>

    <header class="chat-view__bar u-flex u-gap-2">
      <div class="u-col chat-view__title-wrap">
        <h1 class="chat-view__title u-truncate">{{ title }}</h1>
      </div>
      <span class="u-grow" />
      <Button
        size="small"
        text
        :aria-pressed="searchOpen"
        :aria-label="searchOpen ? 'Close in-chat search' : 'Search this chat'"
        v-tooltip.top="'Search this chat'"
        :disabled="!chat.chat"
        @click="toggleSearch"
      >
        <SearchIcon width="14" height="14" aria-hidden="true" />
        <span>Search</span>
      </Button>
      <Button
        size="small"
        text
        aria-label="Branch chat from latest message"
        v-tooltip.top="'Branch from latest message'"
        :disabled="!chat.chat || chat.rows.length === 0 || chat.isGenerating"
        @click="branchFromLatest"
      >
        <span>Branch</span>
      </Button>
      <Button
        size="small"
        text
        aria-label="Open history browser"
        v-tooltip.top="'History browser'"
        :disabled="!chat.chat"
        @click="openHistoryBrowser"
      >
        <WindowMaximizeIcon width="14" height="14" aria-hidden="true" />
        <span>History browser</span>
      </Button>
    </header>

    <Message v-if="openError" severity="error" :closable="false" role="alert" class="chat-view__error">
      <div class="u-col u-gap-2">
        <div class="u-flex u-gap-2 chat-view__error-title">
          <ExclamationTriangleIcon width="18" height="18" aria-hidden="true" />
          <strong>Could not open this chat</strong>
        </div>
        <p class="chat-view__error-message">
          {{ openError.message }}
          <template v-if="openError.requestId"> (request {{ openError.requestId }})</template>
        </p>
        <div class="u-flex u-gap-2 chat-view__error-actions">
          <Button label="Retry" :loading="chat.loading" @click="retryOpen">
            <template #icon>
              <RefreshIcon width="14" height="14" aria-hidden="true" />
            </template>
          </Button>
          <RouterLink to="/" class="chat-view__link">Back to explorer</RouterLink>
        </div>
      </div>
    </Message>

    <template v-else>
      <StaleBanner />

      <SearchStrip v-if="searchOpen" :initial-query="searchSeed" @close="closeSearch" />

      <div
        v-if="initialLoading"
        class="chat-view__loading u-col u-gap-3"
        role="status"
        aria-busy="true"
        aria-label="Loading chat"
      >
        <div class="u-flex u-gap-2">
          <Skeleton shape="circle" size="2.25rem" />
          <div class="u-col u-gap-2 u-grow">
            <Skeleton width="9rem" height="0.9rem" />
            <Skeleton width="100%" height="3.5rem" border-radius="8px" />
          </div>
        </div>
        <div class="u-flex u-gap-2">
          <Skeleton shape="circle" size="2.25rem" />
          <div class="u-col u-gap-2 u-grow">
            <Skeleton width="7rem" height="0.9rem" />
            <Skeleton width="100%" height="4.5rem" border-radius="8px" />
          </div>
        </div>
        <div class="u-flex u-gap-2">
          <Skeleton shape="circle" size="2.25rem" />
          <div class="u-col u-gap-2 u-grow">
            <Skeleton width="8rem" height="0.9rem" />
            <Skeleton width="100%" height="3rem" border-radius="8px" />
          </div>
        </div>
        <span class="u-sr-only">Loading chat...</span>
      </div>

      <template v-else>
        <div class="chat-context-bar u-flex u-gap-2" role="group" aria-label="Chat context">
          <span class="chat-context-bar__turn">{{ turnLabel }}</span>
          <Tag :value="syncLabel" :severity="syncSeverity" />
          <Button
            size="small"
            text
            class="chat-context-bar__history"
            :label="turnCountLabel"
            aria-label="Open turn history"
            v-tooltip.top="'Open history browser'"
            :disabled="!chat.chat"
            @click="openHistoryBrowser"
          />
          <Button
            size="small"
            text
            class="chat-context-bar__rail"
            aria-label="Toggle left rail"
            :aria-pressed="railOpenState('left')"
            v-tooltip.top="'Left rail: Party, Lore, Queue'"
            @click="toggleRailSide('left')"
          >
            <span>Left rail</span>
            <span v-if="leftRailCount > 0" class="chat-context-bar__badge">{{ leftRailCount }}</span>
            <span v-if="leftRailLive" class="chat-context-bar__live" aria-hidden="true" />
          </Button>
          <Button
            size="small"
            text
            class="chat-context-bar__rail"
            aria-label="Toggle right rail"
            :aria-pressed="railOpenState('right')"
            v-tooltip.top="'Right rail: Notifications, Media'"
            @click="toggleRailSide('right')"
          >
            <span>Right rail</span>
            <span v-if="rightRailCount > 0" class="chat-context-bar__badge">{{ rightRailCount }}</span>
            <span v-if="rightRailLive" class="chat-context-bar__live" aria-hidden="true" />
          </Button>
          <span class="u-grow"></span>
          <ConnectionPicker compact />
          <Button
            size="small"
            text
            label="Context inspector"
            aria-label="Open context inspector"
            v-tooltip.top="'Context inspector (read-only)'"
            :disabled="!chat.chat"
            @click="openContext"
          />
          <Button
            size="small"
            text
            label="Extension data"
            aria-label="Open extension data"
            v-tooltip.top="'Extension data viewer'"
            :disabled="!chat.chat"
            @click="openExtensions"
          />
          <Button
            size="small"
            text
            label="Chat settings"
            aria-label="Open chat settings"
            v-tooltip.top="'Chat settings'"
            :disabled="!chat.chat"
            @click="openChatSettingsPanel"
          />
          <Button
            size="small"
            text
            :label="jumpLabel"
            aria-label="Jump to latest messages"
            v-tooltip.top="'Jump to latest'"
            :disabled="chat.turns.length === 0"
            @click="jumpToLatest"
          />
        </div>
        <ChatHistory ref="historyRef" v-model:selection-mode="selectionMode" />
        <Composer
          v-model:selection-mode="selectionMode"
          @open-search="openSearchFromComposer"
        />
      </template>
    </template>
  </div>
</template>

<style scoped>
.chat-view {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  height: 100%;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}
.chat-view__bar {
  align-items: center;
  padding: 0.4rem 0.75rem;
  border-bottom: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  flex: none;
}
.chat-view__title-wrap {
  min-width: 0;
}
.chat-view__title {
  margin: 0;
  font-size: 0.95rem;
  font-weight: 600;
}
.chat-context-bar {
  align-items: center;
  flex-wrap: wrap;
  gap: 0.3rem 0.5rem;
  padding: 0.3rem 0.75rem;
  border-bottom: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.04));
  font-size: 0.8rem;
  flex: none;
}
.chat-context-bar__turn {
  font-weight: 600;
}
.chat-context-bar__meta {
  font-size: 0.76rem;
}
.chat-context-bar__badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 1rem;
  margin-left: 0.25rem;
  padding: 0 0.25rem;
  border-radius: 999px;
  background: var(--p-highlight-background, rgba(127, 127, 127, 0.2));
  font-size: 0.68rem;
  line-height: 1rem;
}
.chat-context-bar__live {
  display: inline-block;
  width: 0.4rem;
  height: 0.4rem;
  margin-left: 0.2rem;
  border-radius: 50%;
  background: var(--p-primary-color, #3b82f6);
}
.chat-context-bar__history {
  font-size: 0.76rem;
}
.chat-view__loading {
  padding: 1rem 0.75rem;
  flex: 1 1 auto;
  overflow: hidden;
}
.chat-view__error {
  margin: 1rem auto;
  max-width: 34rem;
}
.chat-view__error-title {
  align-items: center;
  color: var(--p-message-error-color, #991b1b);
}
.chat-view__error-message {
  margin: 0;
  font-size: 0.9rem;
}
.chat-view__error-actions {
  align-items: center;
}
.chat-view__link {
  color: var(--p-primary-color, #3b82f6);
  text-decoration: underline;
  font-size: 0.875rem;
}
</style>
