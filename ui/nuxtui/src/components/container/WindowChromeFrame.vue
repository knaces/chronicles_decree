<script setup lang="ts">
// Window-chrome-aware AppContainer wrapper. Inside a window host that provides
// WindowChrome (window-hosted library.editor) it renders the window variant,
// Close, and the single Dock action; otherwise it renders the normal page
// variant. Container layer stays presentational (injected chrome only).
import { computed, inject } from 'vue';
import type { PropType } from 'vue';
import AppContainer from './AppContainer.vue';
import WindowDockButton from './WindowDockButton.vue';
import { WINDOW_CHROME_KEY } from './window-chrome';
import type { ContainerVariant, SurfaceTab } from './types';

const props = withDefaults(
  defineProps<{
    title: string;
    variant?: ContainerVariant;
    tabs?: SurfaceTab[];
    activeTab?: string;
    back?: boolean;
    split?: boolean;
    closable?: boolean;
  }>(),
  {
    variant: 'page',
    tabs: () => [],
    activeTab: undefined,
    back: undefined,
    split: false,
    closable: undefined,
  },
);

defineSlots<{
  /** Text-only visible title (no headings/landmarks; controls go in `actions`). */
  title?: () => string | number | null | undefined;
  context?: () => unknown;
  actions?: () => unknown;
  tabs?: () => unknown;
  body?: () => unknown;
  footer?: () => unknown;
}>();

const emit = defineEmits<{
  'update:activeTab': [id: string];
  close: [];
  back: [];
}>();

const chrome = inject(WINDOW_CHROME_KEY, null);
const resolvedVariant = computed<ContainerVariant>(() => (chrome ? 'window' : props.variant));
const resolvedClosable = computed<boolean | undefined>(() =>
  chrome ? (chrome.closable ?? true) : props.closable,
);

function onClose(): void {
  if (chrome?.close) chrome.close();
  else emit('close');
}
</script>

<template>
  <AppContainer
    :variant="resolvedVariant"
    :data-window-chrome="chrome ? 'true' : undefined"
    :title="title"
    :tabs="tabs"
    :active-tab="activeTab"
    :back="back"
    :split="split"
    :closable="resolvedClosable"
    @close="onClose"
    @back="emit('back')"
    @update:active-tab="emit('update:activeTab', $event)"
  >
    <template v-if="$slots.title" #title><slot name="title" /></template>
    <template v-if="$slots.context" #context><slot name="context" /></template>
    <template v-if="$slots.actions || chrome?.dock" #actions>
      <slot name="actions" />
      <WindowDockButton v-if="chrome?.dock" :dock="chrome.dock" />
    </template>
    <template v-if="$slots.tabs" #tabs><slot name="tabs" /></template>
    <template #body><slot name="body" /></template>
    <template v-if="$slots.footer" #footer><slot name="footer" /></template>
  </AppContainer>
</template>
