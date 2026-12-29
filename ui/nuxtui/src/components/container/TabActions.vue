<script setup lang="ts">
// Buttons of the open tab, shown at the right end of the page's tab row
// (tab-actions.ts), or in place, on the right, where there is no such row.
import { computed } from 'vue';
import { injectTabActions } from './tab-actions';

const place = injectTabActions();
const target = computed(() => place?.value ?? null);
</script>

<template>
  <Teleport :to="target" :disabled="!target">
    <div class="flex shrink-0 items-center justify-end gap-1 empty:hidden" data-tab-actions>
      <slot />
    </div>
  </Teleport>
</template>
