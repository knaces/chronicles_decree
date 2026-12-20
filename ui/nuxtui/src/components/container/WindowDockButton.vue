<script setup lang="ts">
// Shared window-chrome Dock action button (single owner of `data-window-dock`
// markup): accessible label, optional icon/size props, and an always-available
// >=44px touch target (`min-h-11`) across WindowChromeFrame, PopoutView, and
// self-dialog media surfaces.
import UButton from '@nuxt/ui/components/Button.vue';
import type { WindowChromeDock } from './window-chrome';

withDefaults(
  defineProps<{
    dock: WindowChromeDock;
    icon?: string;
    size?: 'xs' | 'sm';
  }>(),
  { icon: '', size: 'sm' },
);
</script>

<template>
  <UButton
    data-window-dock
    :label="dock.label"
    :aria-label="dock.ariaLabel || dock.label"
    :icon="icon || undefined"
    color="neutral"
    variant="soft"
    :size="size"
    class="min-h-11"
    @click="dock.onClick()"
  />
</template>
