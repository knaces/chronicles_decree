<script setup lang="ts">
// Chat workspace route page (/chat/:id): captures the owned chat id once at
// setup (App keys this view per chat id), opens the chat and binds the
// workspace store on mount, closes only its own active chat on unmount (never
// a newer chat already active), and renders loading, inline open error +
// Retry/Close, or the ChatWorkspace (main bar lives in the single AppTopBar).
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import ChatWorkspace from '@/components/chat/ChatWorkspace.vue';
import { useChatPresence } from '@/composables/use-chat-presence';
import ChatComposerSkeleton from '@/components/chat/ChatComposerSkeleton.vue';
import { resolveWorkerBootError, useChatStore, useChatWorkspaceStore, useSessionStore } from '@/stores';
import type { UiError } from '@/stores';

const route = useRoute();
const router = useRouter();
const chat = useChatStore();
const workspace = useChatWorkspaceStore();
const session = useSessionStore();

const rawId = route.params?.id;
const routeId = Array.isArray(rawId) ? rawId[0] : rawId;
const ownedId = typeof routeId === 'string' ? routeId : '';

// Presence detector scoped to this chat workspace root (composer typing,
// timeline scroll/wheel, workspace pointer/key) -> store-owned gate/RPC.
const presenceRoot = ref<HTMLElement | null>(null);
useChatPresence(() => ownedId || null, presenceRoot);

onMounted(() => {
  if (!ownedId) return;
  workspace.bindChat(ownedId);
  void chat.openChat(ownedId);
});

onBeforeUnmount(() => {
  // A newer chat may already be active during a keyed route swap; only close
  // the chat this instance actually owned.
  if (!ownedId || chat.activeChatId !== ownedId) return;
  chat.closeChat();
  workspace.bindChat(null);
});

const workerError = computed<UiError | null>(() => resolveWorkerBootError(session));
const initialLoading = computed(
  () => Boolean(chat.loading) && !chat.chat && workerError.value === null,
);
const openError = computed<UiError | null>(() => {
  if (chat.chat) return null;
  // A worker/boot liveness error resolves the initial skeleton to an inline
  // error + Retry even while a stuck open promise leaves chat.loading true.
  if (workerError.value) return chat.error ?? workerError.value;
  if (chat.loading) return null;
  return chat.error ?? null;
});
const openErrorTitle = computed(() =>
  workerError.value && !chat.error ? 'Chat unavailable' : 'Could not open this chat',
);

function retryOpen(): void {
  if (!ownedId) return;
  void chat.openChat(ownedId);
}

function closeChat(): void {
  void router.push('/');
}
</script>

<template>
  <div
    ref="presenceRoot"
    data-view="chat"
    class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
  >
    <div
      v-if="initialLoading"
      role="status"
      aria-busy="true"
      aria-label="Loading chat"
      class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      data-chat-loading
    >
      <span class="sr-only">Loading chat...</span>
      <div
        data-chat-loading-context
        class="flex min-w-0 items-center gap-2 border-b border-default px-3 py-2.5 sm:px-4"
      >
        <USkeleton class="h-8 w-24 shrink-0 rounded-md" />
        <USkeleton class="h-4 w-32 max-w-full" />
        <span class="grow" />
        <USkeleton class="hidden h-8 w-20 shrink-0 rounded-md sm:block" />
      </div>
      <div
        data-chat-loading-header
        class="flex min-w-0 items-center gap-2 border-b border-default px-3 py-2 sm:px-4"
      >
        <USkeleton class="h-4 w-28 max-w-full" />
        <span class="grow" />
        <USkeleton class="h-8 w-8 shrink-0 rounded-md" />
        <USkeleton class="h-8 w-8 shrink-0 rounded-md" />
      </div>
      <div
        data-chat-loading-timeline
        class="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-hidden p-3 sm:p-4"
      >
        <div class="flex min-w-0 justify-end">
          <USkeleton class="h-12 w-2/3 rounded-lg sm:w-1/2" />
        </div>
        <div class="flex min-w-0 justify-start">
          <USkeleton class="h-24 w-5/6 rounded-lg sm:w-3/4" />
        </div>
        <div class="flex min-w-0 justify-end">
          <USkeleton class="h-10 w-1/2 rounded-lg sm:w-2/5" />
        </div>
        <div class="flex min-w-0 justify-start">
          <USkeleton class="h-28 w-4/5 rounded-lg sm:w-2/3" />
        </div>
      </div>
      <ChatComposerSkeleton />
    </div>

    <div
      v-else-if="openError"
      class="flex min-h-0 flex-1 items-center justify-center p-4"
      data-chat-open-error-wrap
    >
      <UAlert
        color="error"
        variant="subtle"
        :title="openErrorTitle"
        role="alert"
        class="w-full max-w-lg"
        data-chat-open-error
      >
        <template #description>
          <div class="flex flex-col gap-1">
            <span>{{ openError.message }}</span>
            <span v-if="openError.code" class="text-meta text-muted">
              Code: {{ openError.code }}
            </span>
            <span v-if="openError.requestId" class="text-meta text-muted">
              Request ID: {{ openError.requestId }}
            </span>
          </div>
        </template>
        <template #actions>
          <UButton
            label="Retry"
            color="primary"
            variant="soft"
            size="sm"
            :loading="Boolean(chat.loading) && !workerError"
            data-chat-retry
            @click="retryOpen"
          />
          <UButton
            label="Close chat"
            color="neutral"
            variant="ghost"
            size="sm"
            data-chat-error-close
            @click="closeChat"
          />
        </template>
      </UAlert>
    </div>

    <ChatWorkspace v-else :chat-id="ownedId" />
  </div>
</template>
