<script setup lang="ts">
// A shared lorebook of the open chat to read, the one of its universe or one of
// the library, with a switch per entry for this chat.
import { computed } from 'vue';
import ReaderDialog from '@/components/library/ReaderDialog.vue';
import type { ToRead } from '@/components/library/ReaderDialog.vue';
import { useChatSwitches } from '@/composables/chat-switches';
import { useChatStore } from '@/stores';

const props = defineProps<{ chatId: string }>();
const reading = defineModel<ToRead | null>({ required: true });

const chat = useChatStore();
const entries = useChatSwitches('toggles.lore_entries');
const { saving } = entries;
const books = useChatSwitches('toggles.lorebook');

const own = computed(() => (chat.settings && chat.activeChatId === props.chatId ? entries.switches() : undefined));
const bookOff = computed(() => reading.value?.kind === 'universe' && books.switches().universe === false);
</script>

<template>
  <ReaderDialog
    v-model="reading"
    :switches="own"
    :book-off="bookOff"
    :disabled="saving !== ''"
    @update:switches="entries.save($event, 'entries', 'The entry')"
  />
</template>
