<script setup lang="ts">
// One click back to the last open chat, from any page that is not over it.
import { computed, onMounted } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { icons } from '@/design/icons';
import { useChatsStore } from '@/stores';

const chats = useChatsStore();
const last = computed(() => (chats.lastChatId ? chats.get(chats.lastChatId) : undefined));

onMounted(() => chats.init());
</script>

<template>
  <UButton
    v-if="last"
    :to="`/chat/${encodeURIComponent(last.id)}`"
    :icon="icons.messageSquare"
    color="primary"
    variant="soft"
    class="touch-target min-w-0 max-w-80 max-md:gap-1 max-md:px-1.5"
    :title="`Return to ${last.name || 'the last chat'}`"
    data-return-to-chat
  >
    <span class="truncate">Return<span class="max-md:hidden"> to {{ last.name || 'the last chat' }}</span></span>
  </UButton>
</template>
