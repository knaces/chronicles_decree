<script setup lang="ts">
// Top-bar display menu: theme and, in a chat, how wide the messages are. The trigger icon reflects the synced
// `ui.prefs.theme` preference (light/dark/system); selecting an option is
// the single write path through `uiState.setPref('theme', ...)`, which the
// uiState watcher applies through the color-mode bridge.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { TopBarMenuItem } from '@/components/container/types';
import { icons } from '@/design/icons';
import type { IconRef } from '@/design/icons';
import { READING_WIDTHS, useReadingWidth } from '@/composables/reading-width';
import { useUiStateStore } from '@/stores';
import type { ThemePreference } from '@/stores';
import { LOOKS } from '@/shared/theme';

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

const props = defineProps<{ readingWidth?: boolean }>();
const { width } = useReadingWidth();
const uiState = useUiStateStore();

const theme = computed<ThemePreference>(() => uiState.prefs.theme);
const triggerIcon = computed<IconRef>(
  () => THEME_OPTIONS.find((option) => option.value === theme.value)?.icon ?? icons.monitor,
);

const themeItems = computed<TopBarMenuItem[]>(() =>
  THEME_OPTIONS.map((option) => ({
    label: option.label,
    icon: theme.value === option.value ? icons.check : option.icon,
    onSelect: () => {
      void uiState.setPref('theme', option.value);
    },
  })),
);
const items = computed<TopBarMenuItem[][]>(() => [
  ...(props.readingWidth
    ? [
        [
          { label: 'Message width', type: 'label' as const },
          ...READING_WIDTHS.map(({ value, label }) => ({
            label,
            icon: width.value === value ? icons.check : icons.readingWidth,
            onSelect: () => {
              width.value = value;
            },
          })),
        ],
      ]
    : []),
  [{ label: 'Theme', type: 'label' as const }, ...themeItems.value],
  [
    { label: 'Colors', type: 'label' as const },
    ...LOOKS.map(({ value, label }) => ({
      label,
      icon: uiState.prefs.look === value ? icons.check : icons.palette,
      onSelect: () => {
        void uiState.setPref('look', value);
      },
    })),
  ],
]);
</script>

<template>
  <UTooltip text="Display">
  <UDropdownMenu :items="items">
    <UButton
      :icon="triggerIcon"
      color="neutral"
      variant="soft"
      square
      class="touch-target touch-square"
      aria-label="Display"
      title="Display"
      data-theme-toggle
    />
  </UDropdownMenu>
  </UTooltip>
</template>
