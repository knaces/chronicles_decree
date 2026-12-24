<script setup lang="ts">
// Optional container tabs row for ROUTE/navigation tabs (one UTabs owner;
// `:content="false"` intentionally renders no tabpanels and no trigger
// aria-controls: the router/container body owns the active target, e.g.
// Settings top-level tabs navigate `/settings/:tab`). It only emits the
// selected tab id; Admin inner section tabs do not use this row (they are
// local-state vendor UTabs content panels in SettingsAdminTab). The row is a
// horizontally scrollable labelled region with non-shrinking 44px triggers so
// every tab stays reachable at 320px without page overflow.
import { computed, nextTick, ref, watch } from 'vue';
import UTabs from '@nuxt/ui/components/Tabs.vue';
import type { SurfaceTab } from './types';

const props = defineProps<{
  tabs: SurfaceTab[];
  activeId?: string;
}>();

const emit = defineEmits<{ 'update:activeId': [id: string] }>();

const rowRef = ref<HTMLElement | null>(null);

// Keep the active trigger visible inside the horizontal tab scroller at narrow
// widths; skip when geometry is unavailable (unit renderers).
async function revealActiveTab(): Promise<void> {
  await nextTick();
  const row = rowRef.value;
  if (!row) return;
  const active = row.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
  if (!active) return;
  const rowRect = row.getBoundingClientRect();
  const tabRect = active.getBoundingClientRect();
  if (rowRect.width <= 0 || tabRect.width <= 0) return;
  const pad = 8;
  if (tabRect.left < rowRect.left) {
    row.scrollLeft = Math.max(0, row.scrollLeft - (rowRect.left - tabRect.left) - pad);
  } else if (tabRect.right > rowRect.right) {
    row.scrollLeft += tabRect.right - rowRect.right + pad;
  }
}

watch(
  () => [props.activeId, props.tabs.length] as const,
  () => {
    void revealActiveTab();
  },
  { flush: 'post', immediate: true },
);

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
    ref="rowRef"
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
      :ui="{ root: 'items-stretch', list: 'w-max min-w-full', trigger: 'min-h-11 shrink-0' }"
      @update:model-value="onChange"
    />
  </div>
</template>
