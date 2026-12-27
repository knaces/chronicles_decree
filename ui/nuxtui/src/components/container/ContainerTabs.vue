<script setup lang="ts">
// Optional container tabs row for ROUTE/navigation tabs (one UTabs owner;
// `:content="false"` intentionally renders no tabpanels and no trigger
// aria-controls: the router/container body owns the active target, e.g.
// Settings top-level tabs navigate `/settings/:tab`). It only emits the
// selected tab id; Admin inner section tabs do not use this row (they are
// local-state vendor UTabs content panels in SettingsAdminTab). Triggers wrap
// onto further rows so every tab stays visible at any width (`WRAPPING_TABS`). Focus alone never navigates (manual activation): a leave prompt that
// is answered with Stay puts focus back on the tab that was clicked.
import { computed } from 'vue';
import UTabs from '@nuxt/ui/components/Tabs.vue';
import type { SurfaceTab } from './types';
import { WRAPPING_TABS } from './wrapping-tabs';

const props = defineProps<{
  tabs: SurfaceTab[];
  activeId?: string;
  /** Inside a bar that draws the border itself. */
  bare?: boolean;
}>();

const emit = defineEmits<{ 'update:activeId': [id: string] }>();

const items = computed(() =>
  props.tabs.map((tab) => ({
    label: tab.label,
    icon: tab.icon,
    value: tab.id,
  })),
);

function onChange(value: string | number) {
  emit('update:activeId', String(value));
}
</script>

<template>
  <div
    v-if="tabs.length"
    data-container-tabs
    class="min-w-0 max-w-full"
    :class="bare ? '' : 'shrink-0 border-b border-default px-2 pt-1'"
  >
    <UTabs
      :items="items"
      :model-value="activeId"
      :content="false"
      activation-mode="manual"
      variant="link"
      color="primary"
      size="sm"
      class="min-w-0"
      :ui="{
        root: 'items-stretch',
        list: `${WRAPPING_TABS.list} border-b-0`,
        indicator: WRAPPING_TABS.indicator,
        trigger: `${WRAPPING_TABS.trigger} px-2 py-2 sm:px-2.5`,
      }"
      @update:model-value="onChange"
    />
  </div>
</template>
