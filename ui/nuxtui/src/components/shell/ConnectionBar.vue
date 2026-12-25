<script setup lang="ts">
// The one place that says syncing stopped. In flow above the page, so it never
// covers controls and never replaces what is on screen.
import UBanner from '@nuxt/ui/components/Banner.vue';
import { useHealthStore } from '@/stores';

const health = useHealthStore();
</script>

<template>
  <UBanner
    v-if="health.connection !== 'ok'"
    role="status"
    data-connection-bar
    color="warning"
    icon="i-lucide-cloud-off"
    title="Can't reach the server. Showing saved data and reconnecting."
    :ui="{ root: 'shrink-0', container: 'h-auto min-h-8 py-1', title: 'whitespace-normal' }"
  />
</template>
