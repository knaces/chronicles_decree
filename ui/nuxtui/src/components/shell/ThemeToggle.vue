<script setup lang="ts">
// Top-bar appearance menu: the trigger icon reflects the synced
// `ui.prefs.theme` preference (light/dark/system); selecting an option is
// the single write path through `uiState.setPref('theme', ...)`, which the
// uiState watcher applies through the color-mode bridge.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { TopBarMenuItem } from '@/components/container/types';
import { icons } from '@/design/icons';
import type { IconRef } from '@/design/icons';
import { useUiStateStore } from '@/stores';
import type { ThemePreference } from '@/stores';

interface ThemeOption {
  label: string;
  value: ThemePreference;
  icon: IconRef;
}

const THEME_OPTIONS: readonly ThemeOption[] = [
  { label: 'Light', value: 'light', icon: icons.sun },
  { label: 'Dark', value: 'dark', icon: icons.moon },
  { label: 'System', value: 'system', icon: icons.monitor },
];

const uiState = useUiStateStore();

const theme = computed<ThemePreference>(() => uiState.prefs.theme);
const triggerIcon = computed<IconRef>(
  () => THEME_OPTIONS.find((option) => option.value === theme.value)?.icon ?? icons.monitor,
);

const items = computed<TopBarMenuItem[]>(() =>
  THEME_OPTIONS.map((option) => ({
    label: option.label,
    icon: theme.value === option.value ? icons.check : option.icon,
    onSelect: () => {
      void uiState.setPref('theme', option.value);
    },
  })),
);
</script>

<template>
  <UDropdownMenu :items="items">
    <UButton
      :icon="triggerIcon"
      color="neutral"
      variant="outline"
      square
      class="min-h-11 min-w-11"
      aria-label="Appearance"
      data-theme-toggle
    />
  </UDropdownMenu>
</template>
