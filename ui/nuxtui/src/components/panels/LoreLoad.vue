<script setup lang="ts">
// Reads the lore of the open chat, its lorebook and its stars, for the Lore
// panel and the Lorebooks dialog: what they show meanwhile, and what went wrong.
import { computed, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { useChatLoreStore, useChatStore } from '@/stores';

const props = defineProps<{ chatId?: string }>();

const chat = useChatStore();
const lore = useChatLoreStore();
const id = computed(() => props.chatId || chat.activeChatId || '');
watch(id, (now) => now && void lore.load(now), { immediate: true });

const loading = computed(() => lore.loading && lore.starred.length === 0 && lore.entries.length === 0);

function retry(): void {
  lore.clearError();
  void lore.load(id.value);
}

useOutcomeToasts({ failed: () => lore.error?.message });
</script>

<template>
  <UAlert
    v-if="!id"
    data-lore-unavailable
    color="info"
    variant="subtle"
    title="No chat selected"
    description="Open a chat to see its starred entries and lorebooks."
    role="status"
    class="m-3 w-auto"
  />
  <template v-else>
    <UAlert
      v-if="lore.error"
      data-lore-error
      color="error"
      variant="subtle"
      :title="lore.error.message"
      :description="lore.error.requestId ? `Request ID: ${lore.error.requestId}` : undefined"
      role="alert"
      class="m-3 mb-0 w-auto shrink-0"
    >
      <template #actions>
        <UButton data-lore-error-retry label="Retry" size="xs" color="error" variant="outline" @click="retry" />
        <UButton data-lore-error-dismiss label="Dismiss" size="xs" color="neutral" variant="ghost" @click="lore.clearError()" />
      </template>
    </UAlert>
    <div v-if="loading" data-lore-loading aria-busy="true" class="flex flex-col gap-2 p-3">
      <USkeleton class="h-5 w-32" />
      <USkeleton class="h-16 w-full" />
      <USkeleton class="h-16 w-full" />
    </div>
    <slot v-else />
  </template>
</template>
