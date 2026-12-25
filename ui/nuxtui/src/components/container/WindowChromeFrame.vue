<script setup lang="ts">
// Editor/panel frame. A real browser window uses the standard Nuxt UI page
// shell; nested editors retain their panel container composition.
import { computed, inject } from 'vue';
import type { PropType } from 'vue';
import AppContainer from './AppContainer.vue';
import WindowDockButton from './WindowDockButton.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UPage from '@nuxt/ui/components/Page.vue';
import UPageBody from '@nuxt/ui/components/PageBody.vue';
import UPageHeader from '@nuxt/ui/components/PageHeader.vue';
import ContainerTabs from './ContainerTabs.vue';
import { useTitle } from '@vueuse/core';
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
const hasWindowChrome = computed(() => chrome !== null);
const dock = computed(() => chrome?.dock ?? null);
const resolvedClosable = computed<boolean | undefined>(() =>
  chrome ? (chrome.closable ?? true) : props.closable,
);

// The browser window is named after the record it shows.
if (hasWindowChrome.value) useTitle(() => props.title);

function onClose(): void {
  if (chrome?.close) chrome.close();
  else emit('close');
}
</script>

<template>
  <AppContainer
    v-if="!hasWindowChrome"
    :variant="props.variant"
    :title="title"
    :tabs="tabs"
    :active-tab="activeTab"
    :back="back"
    :split="split"
    :closable="props.closable"
    @close="onClose"
    @back="emit('back')"
    @update:active-tab="emit('update:activeTab', $event)"
  >
    <template v-if="$slots.title" #title><slot name="title" /></template>
    <template v-if="$slots.context" #context><slot name="context" /></template>
    <template v-if="$slots.actions" #actions><slot name="actions" /></template>
    <template v-if="$slots.tabs" #tabs><slot name="tabs" /></template>
    <template #body><slot name="body" /></template>
    <template v-if="$slots.footer" #footer><slot name="footer" /></template>
  </AppContainer>
  <UPage v-else data-window-page class="h-full min-h-0 min-w-0">
    <UPageHeader :title="title" :as="{ root: 'header', title: 'h1' }">
      <template v-if="$slots.title" #title><slot name="title" /></template>
      <template #links>
        <slot name="actions" />
        <WindowDockButton v-if="dock" :dock="dock" />
        <UButton
          v-if="resolvedClosable"
          data-window-chrome-close
          label="Close"
          aria-label="Close"
          color="neutral"
          variant="ghost"
          class="touch-target"
          @click="onClose"
        />
      </template>
      <template v-if="$slots.context" #description><slot name="context" /></template>
    </UPageHeader>
    <template v-if="$slots.tabs">
      <slot name="tabs" />
    </template>
    <ContainerTabs
      v-else
      :tabs="tabs"
      :active-id="activeTab"
      @update:active-id="emit('update:activeTab', $event)"
    />
    <UPageBody class="min-h-0 min-w-0 flex-1 overflow-y-auto">
      <slot name="body" />
    </UPageBody>
    <slot name="footer" />
  </UPage>
</template>
