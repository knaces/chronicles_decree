<script setup lang="ts">
// The note in the composer that opens the player. It shows while music is on;
// `compact` leaves the way in to the composer's menu.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UPopover from '@nuxt/ui/components/Popover.vue';
import { icons } from '@/design/icons';
import { useMusicStore } from '@/stores';
import MusicPlayer from './MusicPlayer.vue';

const props = defineProps<{ compact?: boolean }>();

const music = useMusicStore();
const waiting = computed(() => music.status === 'blocked');
const shown = computed(() => music.open || (music.mode !== 'off' && (!props.compact || waiting.value)));
const label = computed(() => {
  if (waiting.value) return 'Music: press to start it';
  return music.current && music.status === 'playing' ? `Music: ${music.current.name}` : 'Music';
});
</script>

<template>
  <UPopover
    v-if="shown"
    v-model:open="music.open"
    :content="{ side: 'top', align: 'end', collisionPadding: 8 }"
    :ui="{ content: 'flex max-h-(--reka-popover-content-available-height)' }"
  >
    <UButton
      type="button"
      :icon="icons.music"
      :color="music.status === 'playing' || waiting ? 'primary' : 'neutral'"
      variant="ghost"
      size="sm"
      square
      class="touch-target touch-square"
      :class="waiting ? 'animate-pulse' : ''"
      :aria-label="label"
      :title="label"
      data-composer-music
    />
    <template #content><MusicPlayer @close="music.open = false" /></template>
  </UPopover>
</template>
