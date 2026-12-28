<script setup lang="ts">
// Why manual compression has no method now, with links to where that is changed.
import { computed } from 'vue';
import ULink from '@nuxt/ui/components/Link.vue';
import { useManualCompression, useSessionStore } from '@/stores';

const props = defineProps<{ what: string }>();

const manual = useManualCompression();
const session = useSessionStore();
const install = computed(() => manual.block === 'not_installed' && session.isAdmin);
</script>

<template>
  <p data-compress-unavailable class="m-0 text-xs text-muted">
    {{ props.what }} is not available. {{ manual.hint }}
    <ULink to="/settings/compression" class="underline">Compression settings</ULink><template v-if="install">,
    <ULink to="/server/companion" class="underline" data-compress-install>how to install it</ULink></template>
  </p>
</template>
