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
// A chat stored in Dexie shows at once; opening it only reads it again.
const openError = computed<UiError | null>(() => {
  if (chat.stored) return null;
  // A worker/boot liveness error resolves the initial skeleton to an inline
  // error + Retry even while a stuck open promise leaves chat.loading true.
  if (workerError.value) return chat.error ?? workerError.value;
  if (chat.loading) return null;
  return chat.error ?? null;
});
/** Dexie answered and does not have the chat yet. */
const initialLoading = computed(() => chat.stored === false && openError.value === null);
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
      <div data-chat-loading-header class="shrink-0 border-b border-default px-3 md:px-6">
        <div class="mx-auto flex min-h-9 w-full max-w-3xl items-center gap-2">
          <USkeleton class="h-4 w-12 shrink-0" />
          <USkeleton class="h-4 w-40 max-w-full" />
          <span class="grow" />
          <USkeleton class="size-6 shrink-0 rounded-md" />
        </div>
      </div>
      <div
        data-chat-loading-timeline
        class="flex min-h-0 min-w-0 flex-1 flex-col justify-end overflow-hidden px-3 py-3 md:px-6"
      >
        <div class="mx-auto flex w-full max-w-3xl flex-col gap-4">
          <template v-for="turn in 2" :key="turn">
            <USkeleton class="h-14 w-full rounded-lg" />
            <div class="flex flex-col gap-2">
              <USkeleton class="h-4 w-32" />
              <USkeleton class="h-4 w-full" />
              <USkeleton class="h-4 w-11/12" />
              <USkeleton class="h-4 w-3/4" />
            </div>
          </template>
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

    <ChatWorkspace v-else-if="chat.stored" :chat-id="ownedId" />
  </div>
</template>
