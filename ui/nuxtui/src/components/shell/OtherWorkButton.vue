<script setup lang="ts">
// Work that is not of the open chat (another chat's replies, guided add, library
// pictures), in the header of the dialog that covers the app's status button.
// Shown only while something runs or has failed unseen; it leads to Activity.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { icons } from '@/design/icons';
import { useJobsStore } from '@/stores';

const props = defineProps<{ chatId: string }>();

const jobs = useJobsStore();
const running = computed(() => jobs.activeItems.filter((item) => item.chatId !== props.chatId).length);
const failed = computed(() => jobs.unseenFailures.length);
const label = computed(() =>
  [...(running.value > 0 ? [`${running.value} running`] : []), ...(failed.value > 0 ? [`${failed.value} failed`] : [])].join(', '),
);
</script>

<template>
  <UButton
    v-if="label"
    to="/activity"
    :icon="failed > 0 ? icons.warning : icons.activity"
    :label="label"
    :color="failed > 0 ? 'error' : 'neutral'"
    variant="soft"
    size="sm"
    active-class=""
    title="Work outside this chat: progress, errors and cancel"
    class="touch-target shrink-0"
    data-other-work
  />
</template>
