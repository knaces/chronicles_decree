<script setup lang="ts">
// `chat.lore` panel body: loads the open chat's notes, lorebooks and entries,
// then shows Notes above the list of lorebooks, or one open lorebook in their
// place. Library lorebooks are not edited here.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import ChatLorebookView from './ChatLorebookView.vue';
import ChatLorebooksSection from './ChatLorebooksSection.vue';
import NotesSection from './NotesSection.vue';
import { useChatLoreStore, useChatStore } from '@/stores';
import type { SurfaceContext } from '@/surfaces/types';

const props = defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const lore = useChatLoreStore();

const chatId = computed<string | null>(() => {
  const raw = props.context?.chatId ?? chat.activeChatId;
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
});

const openBookId = ref<string | null>(null);

watch(
  chatId,
  (id, previous) => {
    if (id === previous) return;
    openBookId.value = null;
    if (!id) return;
    void lore.load(id);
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
  await lore.load(id);
}

function dismissError(): void {
  lore.clearError();
}

useOutcomeToasts({ failed: () => errorInfo.value?.title });

const noteEditing = ref(false);
const openBook = computed(() => lore.books.find((book) => book.id === openBookId.value) ?? null);
</script>

<template>
  <ChatLorebookView v-if="openBook" :key="openBook.id" :book="openBook" @back="openBookId = null" />
  <div v-else data-lore-panel class="flex min-w-0 flex-col gap-4 p-3">
    <UAlert
      v-if="!chatId"
      data-lore-unavailable
      color="info"
      variant="subtle"
      title="No chat selected"
      description="Open a chat to see its notes and lorebooks."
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
          <NotesSection class="max-w-2xl flex-1 basis-72" @update:editing="noteEditing = $event" />
          <ChatLorebooksSection
            class="max-w-2xl flex-1 basis-72"
            :locked="noteEditing"
            @open="openBookId = $event"
          />
        </div>
      </template>
    </template>
  </div>
</template>
