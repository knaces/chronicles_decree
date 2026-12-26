<script setup lang="ts">
// A scrolling region that shows when there is more: Nuxt UI's ScrollArea, whose
// text fades out at an edge it goes on past, beside the browser's own scrollbar.
import { computed, ref } from 'vue';
import type { ComponentPublicInstance } from 'vue';
import { useResizeObserver } from '@vueuse/core';
import UScrollArea from '@nuxt/ui/components/ScrollArea.vue';

defineSlots<{ default?: () => unknown }>();

const area = ref<ComponentPublicInstance | null>(null);
const element = computed<HTMLElement | null>(() => area.value?.$el ?? null);

// ScrollArea looks again when it scrolls or is resized itself, not when its content grows.
useResizeObserver(
  computed(() => element.value?.firstElementChild as HTMLElement | null | undefined),
  () => element.value?.dispatchEvent(new Event('scroll')),
);

defineExpose({ element });
</script>

<template>
  <UScrollArea ref="area" shadow class="min-h-0 min-w-0" :ui="{ viewport: 'block' }">
    <slot />
  </UScrollArea>
</template>
