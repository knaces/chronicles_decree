<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import { Button, Skeleton } from 'openvue';
import {
  ExclamationTriangleIcon,
  RefreshIcon,
  SearchIcon,
  WindowMaximizeIcon,
} from '@/design';
import { useChatStore } from '@/stores';
import { openOverlay } from '@/surfaces';
import ChatHistory from '@/components/chat/ChatHistory.vue';
import Composer from '@/components/chat/Composer.vue';
import SearchStrip from '@/components/chat/SearchStrip.vue';
import StaleBanner from '@/components/chat/StaleBanner.vue';

const route = useRoute();
const chat = useChatStore();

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

const selectionMode = ref(false);
const searchOpen = ref(false);
const searchSeed = ref('');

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
        aria-label="Open history browser"
        v-tooltip.top="'History browser'"
        :disabled="!chat.chat"
        @click="openHistoryBrowser"
      >
        <WindowMaximizeIcon width="14" height="14" aria-hidden="true" />
        <span>History browser</span>
      </Button>
    </header>

    <div v-if="openError" class="chat-view__error u-col u-gap-2" role="alert">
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
        <ChatHistory v-model:selection-mode="selectionMode" />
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
.chat-view__loading {
  padding: 1rem 0.75rem;
  flex: 1 1 auto;
  overflow: hidden;
}
.chat-view__error {
  align-items: flex-start;
  padding: 1.5rem 1rem;
  margin: 1rem auto;
  max-width: 34rem;
  border-radius: 8px;
  border: 1px solid var(--p-message-error-border-color, rgba(220, 38, 38, 0.4));
  background: var(--p-message-error-background, rgba(220, 38, 38, 0.08));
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
