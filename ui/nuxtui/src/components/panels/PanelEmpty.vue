<script setup lang="ts">
// What a chat panel says while it has nothing: its name and what will be there.
import GuideButton from '@/components/container/GuideButton.vue';
import UEmpty from '@nuxt/ui/components/Empty.vue';

defineProps<{ icon: string; title: string; text: string; guide?: string }>();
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
    <template v-if="$slots.default || guide" #actions><slot /><GuideButton v-if="guide" :guide="guide" /></template>
  </UEmpty>
</template>
