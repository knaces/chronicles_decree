<script setup lang="ts">
// What the server is doing right now, read again every few seconds while the
// Users section is open and the window is visible.
import { computed, onMounted } from 'vue';
import { useDocumentVisibility, useIntervalFn } from '@vueuse/core';
import { useAdminStore } from '@/stores';
import { loadFigures } from './admin-users-core';

const POLL_MS = 5000;

const admin = useAdminStore();
const visibility = useDocumentVisibility();
const figures = computed(() => (admin.load ? loadFigures(admin.previousLoad, admin.load) : []));

onMounted(() => void admin.loadLoad());
useIntervalFn(() => {
  if (visibility.value === 'visible') void admin.loadLoad();
}, POLL_MS);
</script>

<template>
  <section data-admin-load class="flex min-w-0 flex-col gap-1">
    <div class="flex min-w-0 flex-wrap items-baseline gap-x-5 gap-y-1">
      <h3 class="text-sm font-semibold text-highlighted">Server now</h3>
      <dl v-if="figures.length > 0" class="contents">
        <div v-for="figure in figures" :key="figure.key" :data-load-figure="figure.key" class="flex items-baseline gap-1.5 text-sm">
          <dt class="text-muted">{{ figure.label }}</dt>
          <dd class="tabular-nums text-highlighted">{{ figure.value }}</dd>
        </div>
      </dl>
      <span v-if="admin.loadError" class="text-sm text-error" role="status">{{ admin.loadError.message }}</span>
    </div>
    <p class="m-0 text-meta text-muted">
      Processor and memory are those of this program alone, without the companion. Work is replies, pictures, speech
      and guided add.
    </p>
  </section>
</template>
