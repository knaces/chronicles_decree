<script setup lang="ts">
// A switch or checkbox that carries its own label, with its explanation beside it.
import FieldHelp from './FieldHelp.vue';

defineProps<{ label: string; text: string }>();
</script>

<template>
  <div class="inline-flex min-w-0 items-center gap-1">
    <slot />
    <FieldHelp :text="text" :label="label" />
  </div>
</template>
