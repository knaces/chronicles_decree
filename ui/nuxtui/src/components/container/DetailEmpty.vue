<script setup lang="ts">
// Text-only empty state for detail regions; the surrounding header owns any
// call-to-action (no icons or buttons here).
withDefaults(defineProps<{ text?: string }>(), { text: 'Nothing to show.' });
</script>

<template>
  <div
    data-detail-empty
    class="flex h-full min-h-0 items-center justify-center p-6 text-center text-sm text-muted"
  >
    <p><slot>{{ text }}</slot></p>
  </div>
</template>
