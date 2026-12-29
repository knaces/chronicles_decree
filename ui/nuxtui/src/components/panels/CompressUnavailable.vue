<script setup lang="ts">
// Why manual compression has no method now, with links to where that is changed.
import { computed } from 'vue';
import ULink from '@nuxt/ui/components/Link.vue';
import { useManualCompression, useSessionStore } from '@/stores';

const props = defineProps<{ what: string }>();

const manual = useManualCompression();
const session = useSessionStore();
/** What an administrator does about it under Server, Companion. */
const remedy = computed(() => {
  if (!session.isAdmin) return '';
  if (manual.block === 'not_installed') return 'how to install it';
  return manual.block === 'off' ? 'switch it on' : '';
});
</script>

<template>
  <p data-compress-unavailable class="m-0 text-xs text-muted">
    {{ props.what }} is not available. {{ manual.hint }}
    <ULink to="/settings/compression" class="underline">Compression settings</ULink><template v-if="remedy">,
    <ULink to="/server/companion" class="underline" data-compress-install>{{ remedy }}</ULink></template>
  </p>
</template>
