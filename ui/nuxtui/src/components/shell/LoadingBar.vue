<script setup lang="ts">
// The one sign that a click is being worked on: a thin line at the top for a
// page or a read that takes a while. It lies over the page, so nothing moves.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import UProgress from '@nuxt/ui/components/Progress.vue';
import { pendingPath } from '@/app/pending-route';
import { useHealthStore, useReadingStore } from '@/stores';

/** Pages and cards of a local server show in under 0.2 s; the bar would only flicker there. */
const SHOW_AFTER_MS = 250;
/** Once there, long enough to be seen as a bar and not as a flash. */
const STAY_MS = 300;

const health = useHealthStore();
const reading = useReadingStore();

const waiting = computed(() => pendingPath.value !== null || reading.reading);
const shown = ref(false);
let shownAt = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

watch(
  waiting,
  (now) => {
    clearTimeout(timer);
    if (now === shown.value) return;
    const delay = now ? SHOW_AFTER_MS : Math.max(0, shownAt + STAY_MS - Date.now());
    timer = setTimeout(() => {
      shown.value = now;
      if (now) shownAt = Date.now();
    }, delay);
  },
  { immediate: true },
);
onBeforeUnmount(() => clearTimeout(timer));
</script>

<template>
  <!-- Without a connection the bar that says so speaks instead. -->
  <UProgress
    v-if="shown && health.connection === 'ok'"
    data-loading-bar
    size="xs"
    :get-value-label="() => 'Loading'"
    class="pointer-events-none fixed inset-x-0 top-0 z-50"
    :ui="{ base: 'rounded-none bg-transparent' }"
  />
</template>
