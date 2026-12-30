<script setup lang="ts">
// Chat workspace route page (/chat/:id): captures the owned chat id once at
// setup (App keys this view per chat id), opens the chat and binds the
// workspace store on mount, closes only its own active chat on unmount (never
// a newer chat already active), and renders loading, inline open error +
// Retry/Close, or the ChatWorkspace (main bar lives in the single AppTopBar).
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import { useChatRoute } from '@/app/chat-route';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import ChatWorkspace from '@/components/chat/ChatWorkspace.vue';
import { useReadingWidth } from '@/composables/reading-width';
import { useChatPresence } from '@/composables/use-chat-presence';
import ChatComposerSkeleton from '@/components/chat/ChatComposerSkeleton.vue';
import { resolveWorkerBootError, useChatStore, useChatWorkspaceStore, useChatsStore, useSessionStore } from '@/stores';
import type { UiError } from '@/stores';

const router = useRouter();
const chat = useChatStore();
const chats = useChatsStore();
const workspace = useChatWorkspaceStore();
const session = useSessionStore();

const ownedId = useChatRoute().chatId.value;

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
/** The server cannot read this chat, so what this browser still holds of it is not shown either. */
const unreadable = computed(
  () => chat.error?.code === 'chat_unreadable' || Boolean(ownedId && chats.get(ownedId)?.unreadable),
);
// A chat stored in Dexie shows at once; opening it only reads it again.
const openError = computed<UiError | null>(() => {
  if (chat.stored && !unreadable.value) return null;
  // A worker/boot liveness error resolves the initial skeleton to an inline
  // error + Retry even while a stuck open promise leaves chat.loading true.
  if (workerError.value) return chat.error ?? workerError.value;
  if (chat.loading) return null;
  return chat.error ?? null;
});
/** Dexie answered and does not have the chat yet. */
const initialLoading = computed(() => (chat.stored === false || unreadable.value) && openError.value === null);
const openErrorTitle = computed(() =>
  workerError.value && !chat.error
    ? 'Chat unavailable'
    : unreadable.value
      ? 'This chat cannot be opened'
      : 'Could not open this chat',
);

const { css: readingWidth } = useReadingWidth();

function retryOpen(): void {
  if (!ownedId) return;
  void chat.openChat(ownedId);
}

const deleteOpen = ref(false);
const deleteBusy = ref(false);
const deleteError = ref<string | null>(null);

async function deleteChat(): Promise<void> {
  if (!ownedId || deleteBusy.value) return;
  deleteBusy.value = true;
  deleteError.value = null;
  // The window leaves the page by itself once the chat is gone.
  if (await chats.remove(ownedId)) deleteOpen.value = false;
  else deleteError.value = chats.error?.message ?? 'Unable to delete this chat.';
  chats.clearError();
  deleteBusy.value = false;
}

function closeChat(): void {
  void router.push('/');
}
</script>

<template>
  <div
    ref="presenceRoot"
    data-view="chat"
    :style="{ '--chat-column': readingWidth }"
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
        data-chat-loading-timeline
        class="flex min-h-0 min-w-0 flex-1 flex-col justify-end overflow-hidden chat-gutter py-3"
      >
        <div class="chat-column flex flex-col gap-4">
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
            <span v-if="openError.code && !unreadable" class="text-meta text-muted">
              Code: {{ openError.code }}
            </span>
            <span v-if="openError.requestId" class="text-meta text-muted">
              Request ID: {{ openError.requestId }}
            </span>
          </div>
        </template>
        <template #actions>
          <UButton
            v-if="unreadable"
            label="Delete chat"
            color="error"
            variant="soft"
            size="sm"
            data-chat-delete-unreadable
            @click="deleteOpen = true"
          />
          <UButton
            v-else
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
            :color="unreadable ? 'neutral' : 'error'"
            variant="outline"
            size="sm"
            data-chat-error-close
            @click="closeChat"
          />
        </template>
      </UAlert>
    </div>

    <ChatWorkspace v-else-if="chat.stored" :chat-id="ownedId" />

    <ConfirmDialog
      v-model:open="deleteOpen"
      title="Delete chat"
      message="Its messages, pictures and lorebook go with it. This cannot be undone."
      confirm-label="Delete chat"
      cancel-label="Cancel"
      destructive
      :busy="deleteBusy"
      :error="deleteError"
      @confirm="deleteChat"
      @cancel="deleteOpen = false"
    />
  </div>
</template>
