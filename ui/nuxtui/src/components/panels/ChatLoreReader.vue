<script setup lang="ts">
// A shared lorebook of the open chat to read, the one of its universe or one of
// the library, with a switch per entry for this chat.
import ReaderDialog from '@/components/library/ReaderDialog.vue';
import type { ToRead } from '@/components/library/ReaderDialog.vue';
import { useLoreEntrySwitches } from '@/composables/lore-entry-switches';

const props = defineProps<{ chatId: string }>();
const reading = defineModel<ToRead | null>({ required: true });
const switches = useLoreEntrySwitches(() => props.chatId, () => reading.value?.kind === 'universe');
</script>

<template>
  <ReaderDialog v-model="reading" :chat-id="props.chatId" v-bind="switches" />
</template>
