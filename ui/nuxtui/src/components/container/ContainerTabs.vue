<script setup lang="ts">
// Optional container tabs row for ROUTE/navigation tabs (one UTabs owner;
// `:content="false"` intentionally renders no tabpanels and no trigger
// aria-controls: the router/container body owns the active target, e.g.
// Settings top-level tabs navigate `/settings/:tab`). It only emits the
// selected tab id; Admin inner section tabs do not use this row (they are
// local-state vendor UTabs content panels in SettingsAdminTab). The row is a
// horizontally scrollable labelled region with non-shrinking 44px triggers so
// every tab stays reachable at 320px without page overflow.
import { computed } from 'vue';
import UTabs from '@nuxt/ui/components/Tabs.vue';
import type { SurfaceTab } from './types';

const props = defineProps<{
  tabs: SurfaceTab[];
  activeId?: string;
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
    role="region"
    aria-label="Tabs"
    tabindex="0"
    class="min-w-0 max-w-full shrink-0 overflow-x-auto overflow-y-hidden px-2 pt-1"
  >
    <UTabs
      :items="items"
      :model-value="activeId"
      :content="false"
      variant="link"
      color="primary"
      size="sm"
      class="min-w-0"
      :ui="{ list: 'w-max min-w-full', trigger: 'min-h-11 shrink-0' }"
      @update:model-value="onChange"
    />
  </div>
</template>
