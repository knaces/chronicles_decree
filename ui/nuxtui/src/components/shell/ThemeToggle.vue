<script setup lang="ts">
// Top-bar Display menu: the two text sizes, in a chat how wide the messages are,
// light or dark, and the look. Everything applies while the menu stays open;
// the rest of the appearance is one link away in Settings. The trigger icon
// shows the synced `ui.prefs.theme`. `uiState.setPref` is the write path for
// theme and look, `useAppearance` for the sizes.
import { computed, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UPopover from '@nuxt/ui/components/Popover.vue';
import UToggleGroup from '@nuxt/ui/components/ToggleGroup.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import SizeField from '@/components/settings/SizeField.vue';
import { icons } from '@/design/icons';
import type { IconRef } from '@/design/icons';
import { READING_WIDTHS, useReadingWidth } from '@/composables/reading-width';
import type { ReadingWidthPreset } from '@/composables/reading-width';
import { useAppearance } from '@/composables/use-appearance';
import { useUiStateStore } from '@/stores';
import type { ThemePreference } from '@/stores';
import { APP_SIZE, CHAT_SIZE, DEFAULT_APPEARANCE } from '@/shared/appearance';
import { LOOKS } from '@/shared/theme';

const THEMES: { label: string; value: ThemePreference; icon: IconRef }[] = [
  { label: 'Light', value: 'light', icon: icons.sun },
  { label: 'Dark', value: 'dark', icon: icons.moon },
  { label: 'System', value: 'system', icon: icons.monitor },
];

const props = defineProps<{ readingWidth?: boolean }>();
const { width } = useReadingWidth();
const uiState = useUiStateStore();
const { appearance, set } = useAppearance();
const open = ref(false);
const menu = ref<HTMLElement | null>(null);

const triggerIcon = computed<IconRef>(
  () => THEMES.find((option) => option.value === uiState.prefs.theme)?.icon ?? icons.monitor,
);

const widths = [...READING_WIDTHS];
const looks = [...LOOKS];

// The menu itself takes the focus: a number field would open a phone's keyboard.
const content = {
  align: 'end' as const,
  side: 'bottom' as const,
  onOpenAutoFocus: (event: Event): void => {
    event.preventDefault();
    menu.value?.focus();
  },
};

// Pressing the chosen one again sends nothing: one is always on.
function choose(key: 'theme' | 'look', value: unknown): void {
  if (value) void uiState.setPref(key, value);
}
function chooseWidth(value: unknown): void {
  if (value) width.value = value as ReadingWidthPreset;
}
</script>

<template>
  <UPopover
    v-model:open="open"
    :content="content"
    :ui="{ content: 'flex max-h-(--reka-popover-content-available-height)' }"
  >
    <UTooltip text="Display">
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
    </UTooltip>
    <template #content>
      <div
        ref="menu"
        role="group"
        aria-label="Display"
        tabindex="-1"
        class="flex w-80 max-w-(--reka-popover-content-available-width) flex-col gap-3 overflow-y-auto p-3 text-sm outline-none"
        data-display-menu
      >
        <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <span class="font-medium text-highlighted">Chat text</span>
          <SizeField
            label="Chat text size"
            :range="CHAT_SIZE"
            :fallback="DEFAULT_APPEARANCE.chatSize"
            :model-value="appearance.chatSize"
            data-chat-size
            @update:model-value="(value) => set('chatSize', value)"
          />
        </div>
        <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <span class="font-medium text-highlighted">App text</span>
          <SizeField
            label="App text size"
            :range="APP_SIZE"
            :fallback="DEFAULT_APPEARANCE.appSize"
            :model-value="appearance.appSize"
            data-app-size
            @update:model-value="(value) => set('appSize', value)"
          />
        </div>
        <div v-if="props.readingWidth" class="flex flex-col gap-1">
          <span class="font-medium text-highlighted">Message width</span>
          <UToggleGroup
            :items="widths"
            :model-value="width"
            aria-label="Message width"
            variant="outline"
            size="sm"
            class="flex-wrap"
            :ui="{ item: 'touch-target' }"
            data-reading-widths
            @update:model-value="chooseWidth"
          />
        </div>
        <div class="flex flex-col gap-1">
          <span class="font-medium text-highlighted">Theme</span>
          <UToggleGroup
            :items="THEMES"
            :model-value="uiState.prefs.theme"
            aria-label="Theme"
            variant="outline"
            size="sm"
            class="flex-wrap"
            :ui="{ item: 'touch-target' }"
            data-themes
            @update:model-value="(value: unknown) => choose('theme', value)"
          />
        </div>
        <div class="flex flex-col gap-1">
          <span class="font-medium text-highlighted">Colors</span>
          <UToggleGroup
            :items="looks"
            :model-value="uiState.prefs.look"
            aria-label="Colors"
            variant="outline"
            size="sm"
            class="flex-wrap"
            :ui="{ item: 'touch-target' }"
            data-looks
            @update:model-value="(value: unknown) => choose('look', value)"
          />
        </div>
        <UButton
          to="/settings/appearance"
          label="Fonts, spacing and more"
          :icon="icons.settings"
          color="neutral"
          variant="soft"
          size="sm"
          class="touch-target self-start"
          data-appearance-link
          @click="open = false"
        />
      </div>
    </template>
  </UPopover>
</template>
