<script setup lang="ts">
// Says why nothing is heard, where the reason is not in front of the user: a
// sound asked for while all is muted, and a browser that waits for a press.
// Mounted once inside UApp, in popouts too. Renders no visible DOM.
import { watch } from 'vue';
import { useToast } from '@nuxt/ui/composables/useToast';
import { icons } from '@/design/icons';
import { useSoundStore } from '@/stores';

const MUTED_ID = 'sound-muted';
const PRESS_ID = 'sound-press';

const sound = useSoundStore();
const toast = useToast();

watch(
  () => sound.refused,
  (refused) => {
    if (!refused) {
      toast.remove(MUTED_ID);
      return;
    }
    // Pressed again, the one on screen stays: a removal ends late and would take the new one along.
    toast.add({
      id: MUTED_ID,
      title: 'All sound is muted',
      icon: icons.soundOff,
      color: 'warning',
      actions: [{ label: 'Unmute and play', color: 'primary', variant: 'soft', onClick: sound.unmuteAndPlay }],
    });
  },
);

let told = false;
watch(
  () => sound.waitsForPress,
  (waits) => {
    if (!waits) toast.remove(PRESS_ID);
    else if (!told) {
      told = true;
      toast.add({
        id: PRESS_ID,
        title: 'Click anywhere to hear new replies',
        description: 'Your browser allows no sound before the first click or key on a page.',
        icon: icons.readAloud,
        color: 'info',
        duration: 0,
      });
    }
  },
);
</script>

<template>
  <span hidden data-sound-notices />
</template>
