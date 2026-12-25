<script setup lang="ts">
// Shared window-chrome Dock action button (single owner of `data-window-dock`
// markup): accessible label, optional icon/size props, and an always-available
// >=44px touch target (`touch-target`) across page and window chrome.
import UButton from '@nuxt/ui/components/Button.vue';
import type { WindowChromeDock } from './window-chrome';

withDefaults(
  defineProps<{
    dock: WindowChromeDock;
    icon?: string;
    size?: 'xs' | 'sm';
    disabled?: boolean;
  }>(),
  { icon: '', size: 'sm', disabled: false },
);
</script>

<template>
  <UButton
    data-window-dock
    :disabled="disabled"
    :label="dock.label"
    :aria-label="dock.ariaLabel || dock.label"
    :icon="icon || undefined"
    color="neutral"
    variant="soft"
    :size="size"
    class="touch-target"
    @click="dock.onClick()"
  />
</template>
