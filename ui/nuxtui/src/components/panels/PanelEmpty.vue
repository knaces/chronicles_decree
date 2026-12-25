<script setup lang="ts">
// What a chat panel says while it has nothing: its name and what will be there.
import UEmpty from '@nuxt/ui/components/Empty.vue';

defineProps<{ icon: string; title: string; text: string }>();
</script>

<template>
  <UEmpty
    data-panel-empty
    :icon="icon"
    :title="title"
    :description="text"
    variant="naked"
    size="sm"
    class="min-w-0 py-6"
  >
    <template v-if="$slots.default" #actions><slot /></template>
  </UEmpty>
</template>
