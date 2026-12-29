<script setup lang="ts">
// Where an open record is drawn: in the app one bar with its name, tabs and
// actions (EditorBar, h2) over the body and footer; in its own browser window
// that window's page frame (h1, Dock and Close). The sections of the form form
// one group, with Expand all and Collapse all at the end of the actions.
import { inject } from 'vue';
import ContainerBody from './ContainerBody.vue';
import EditorBar from './EditorBar.vue';
import SectionToggles from './SectionToggles.vue';
import ShortFormBars from './ShortFormBars.vue';
import WindowChromeFrame from './WindowChromeFrame.vue';
import { provideSectionGroup } from './sections';
import { provideBarsPlace } from './short-form';
import { WINDOW_CHROME_KEY } from './window-chrome';
import type { SurfaceTab } from './types';

const props = withDefaults(
  defineProps<{
    title: string;
    tabs?: SurfaceTab[];
    activeTab?: string;
    dirty?: boolean;
    /** The body scrolls its own panes. */
    split?: boolean;
    /** What the open sections are remembered under. */
    group?: string;
  }>(),
  { tabs: () => [], activeTab: undefined, dirty: false, split: false, group: 'page' },
);
const emit = defineEmits<{ 'update:activeTab': [id: string] }>();
defineSlots<{ actions?: () => unknown; body?: () => unknown; footer?: () => unknown }>();

provideSectionGroup(props.group);
const barsPlace = provideBarsPlace();
const inWindow = inject(WINDOW_CHROME_KEY, null) !== null;
</script>

<template>
  <WindowChromeFrame
    v-if="inWindow"
    :title="title"
    :tabs="tabs"
    :active-tab="activeTab"
    @update:active-tab="emit('update:activeTab', $event)"
  >
    <template #actions><slot name="actions" /><SectionToggles /></template>
    <template #body><slot name="body" /></template>
    <template v-if="$slots.footer" #footer><slot name="footer" /></template>
  </WindowChromeFrame>
  <section
    v-else
    data-app-container
    class="flex min-h-0 min-w-0 flex-1 flex-col bg-default text-default"
  >
    <ShortFormBars :place="barsPlace">
      <EditorBar
        :title="title"
        :tabs="tabs"
        :active-tab="activeTab"
        :dirty="dirty"
        @update:active-tab="emit('update:activeTab', $event)"
      >
        <template #actions><slot name="actions" /><SectionToggles /></template>
      </EditorBar>
    </ShortFormBars>
    <ContainerBody :split="split"><slot name="body" /></ContainerBody>
    <slot name="footer" />
  </section>
</template>
