<script setup lang="ts">
// `chat.lore` panel body (Phase 3, sub-scope 3.5): host-agnostic body with no
// page header/footer chrome. Loads starred notes + chat lorebooks + per-book
// entries via `chatLore.refreshAll` on mount and whenever the bound chat
// changes, then composes StarredSection followed by ChatLorebooksSection.
// Starred lives only here (no composer or global menu Starred control) and
// profile lorebook entries are not edited here.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import StarredSection from './StarredSection.vue';
import ChatLorebooksSection from './ChatLorebooksSection.vue';
import { useChatLoreStore, useChatStore } from '@/stores';
import type { SurfaceContext } from '@/surfaces/types';

const props = defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const lore = useChatLoreStore();

const chatId = computed<string | null>(() => {
  const raw = props.context?.chatId ?? chat.activeChatId;
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
});

watch(
  chatId,
  (id, previous) => {
    if (!id || id === previous) return;
    void lore.refreshAll(id);
  },
  { immediate: true },
);

const loading = computed(() => lore.loading === true);
const hasData = computed(
  () =>
    (lore.starred?.length ?? 0) > 0 ||
    (lore.books?.length ?? 0) > 0 ||
    (lore.entries?.length ?? 0) > 0,
);

const errorInfo = computed<{ title: string; description: string | undefined } | null>(() => {
  const err = lore.error;
  if (!err) return null;
  return {
    title: err.message,
    description: err.requestId ? `Request ID: ${err.requestId}` : undefined,
  };
});

async function retry(): Promise<void> {
  const id = chatId.value;
  if (!id) return;
  lore.clearError();
  await lore.refreshAll(id);
}

function dismissError(): void {
  lore.clearError();
}

// One EntryEditor at a time across Starred and Chat lorebooks: each section
// reports when its own EntryEditor toggles; the other section is locked.
const starredEditing = ref(false);
const lorebooksEditing = ref(false);

function setStarredEditing(open: boolean): void {
  starredEditing.value = open;
}

function setLorebooksEditing(open: boolean): void {
  lorebooksEditing.value = open;
}
</script>

<template>
  <div data-lore-panel class="flex min-w-0 flex-col gap-4 p-3">
    <UAlert
      v-if="!chatId"
      data-lore-unavailable
      color="info"
      variant="subtle"
      title="No chat selected"
      description="Open a chat to manage starred notes and chat lorebooks."
      role="status"
    />
    <template v-else>
      <UAlert
        v-if="errorInfo"
        data-lore-error
        color="error"
        variant="subtle"
        :title="errorInfo.title"
        :description="errorInfo.description"
        role="alert"
      >
        <template #actions>
          <UButton
            data-lore-error-retry
            label="Retry"
            size="xs"
            color="error"
            variant="outline"
            @click="retry"
          />
          <UButton
            data-lore-error-dismiss
            label="Dismiss"
            size="xs"
            color="neutral"
            variant="ghost"
            @click="dismissError"
          />
        </template>
      </UAlert>

      <div
        v-if="loading && !hasData"
        data-lore-loading
        aria-busy="true"
        class="flex flex-col gap-2"
      >
        <USkeleton class="h-5 w-32" />
        <USkeleton class="h-16 w-full" />
        <USkeleton class="h-16 w-full" />
      </div>
      <template v-else>
        <div v-if="loading" data-lore-loading aria-busy="true" class="flex flex-col gap-1">
          <USkeleton class="h-3 w-28" />
        </div>
        <div class="flex min-w-0 flex-wrap items-start gap-x-8 gap-y-6">
          <StarredSection
            class="max-w-2xl flex-1 basis-72"
            :chat-id="chatId"
            :show-error="false"
            :locked="lorebooksEditing"
            @update:editing="setStarredEditing"
          />
          <ChatLorebooksSection
            class="max-w-2xl flex-1 basis-72"
            :chat-id="chatId"
            :show-error="false"
            :locked="starredEditing"
            @update:editing="setLorebooksEditing"
          />
        </div>
      </template>
    </template>
  </div>
</template>
