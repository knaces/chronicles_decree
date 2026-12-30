<script setup lang="ts">
// Empty state for detail regions; the surrounding header owns any
// call-to-action (no buttons here).
import UIcon from '@nuxt/ui/components/Icon.vue';
import { icons } from '@/design/icons';

withDefaults(defineProps<{ text?: string; icon?: string }>(), { text: 'Nothing to show.', icon: icons.pointer });
</script>

<template>
  <div
    data-detail-empty
    class="flex h-full min-h-0 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted"
  >
    <UIcon :name="icon" class="size-8 text-dimmed" aria-hidden="true" />
    <p><slot>{{ text }}</slot></p>
  </div>
</template>
