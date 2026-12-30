<script setup lang="ts">
// Mutes everything the app lets sound, in all windows of this browser
// (`stores/sound.ts`). It stands in the top bar of every page and chat.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import { icons } from '@/design/icons';
import { useSoundStore } from '@/stores';

const sound = useSoundStore();
const label = computed(() =>
  sound.muted ? 'All sound is muted. Press to turn it on' : 'Mute all sound: voices and music',
);
</script>

<template>
  <UTooltip :text="label">
    <UButton
      :icon="sound.muted ? icons.soundOff : icons.soundOn"
      :color="sound.muted ? 'warning' : 'neutral'"
      variant="soft"
      square
      class="touch-target touch-square"
      aria-label="Mute all sound"
      :aria-pressed="sound.muted"
      :title="label"
      data-mute
      @click="sound.muted = !sound.muted"
    />
  </UTooltip>
</template>
