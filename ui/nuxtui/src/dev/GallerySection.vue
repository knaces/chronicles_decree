<script setup lang="ts">
// Local labeled section wrapper for the dev-only skeleton gallery
// (src/dev/SkeletonsView.vue). Presentational only.
defineProps<{
  id: string;
  title: string;
  hint?: string;
}>();
</script>

<template>
  <section :aria-labelledby="id" class="flex w-full flex-col gap-3">
    <div class="flex flex-col gap-1">
      <h2 :id="id" class="text-heading-sm text-highlighted">{{ title }}</h2>
      <p v-if="hint" class="text-compact text-muted">{{ hint }}</p>
    </div>
    <slot />
  </section>
</template>
