<script setup lang="ts">
// Floats on the edge of the message box while the user has the members paused,
// so nobody forgets it while typing. A press lets them go on.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { icons } from '@/design/icons';
import { usePartyRunStore } from '@/stores';

const party = usePartyRunStore();

const text = computed(() => {
  const at = party.view;
  if (at.state === 'writing') return at.pausing ? 'Pausing after this reply' : '';
  // Waiting for the user after each reply is how the chat is set, not a pause to forget.
  return at.state === 'paused' && at.reason !== 'your_turn' ? 'Paused' : '';
});
</script>

<template>
  <span v-if="text" class="absolute -top-3 right-3 z-10 inline-flex">
    <UButton
      type="button"
      data-party-paused-tag
      :label="text"
      :icon="icons.pause"
      :aria-label="`${text}. Go on`"
      title="Press to let the members go on"
      size="xs"
      color="warning"
      variant="solid"
      class="hit-target rounded-full shadow-sm"
      @mousedown.prevent
      @click="party.resume()"
    />
  </span>
</template>
