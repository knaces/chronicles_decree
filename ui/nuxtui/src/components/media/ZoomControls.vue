<script setup lang="ts">
// The zoom buttons of a picture viewer, beside the current size.
import UButton from '@nuxt/ui/components/Button.vue';

defineProps<{ scale: number }>();
const emit = defineEmits<{ in: []; out: []; reset: [] }>();
</script>

<template>
  <div class="flex flex-wrap items-center gap-2" role="group" aria-label="Zoom">
    <span data-lightbox-zoom-level class="text-meta text-muted tabular-nums">{{ Math.round(scale * 100) }}%</span>
    <UButton
      data-lightbox-zoom-out
      label="Zoom out"
      size="sm"
      color="neutral"
      variant="ghost"
      class="touch-target touch-square"
      :disabled="scale <= 1"
      @click="emit('out')"
    />
    <UButton
      data-lightbox-zoom-in
      label="Zoom in"
      size="sm"
      color="neutral"
      variant="ghost"
      class="touch-target touch-square"
      @click="emit('in')"
    />
    <UButton
      data-lightbox-zoom-reset
      label="Reset zoom"
      size="sm"
      color="neutral"
      variant="ghost"
      class="touch-target touch-square"
      :disabled="scale === 1"
      @click="emit('reset')"
    />
  </div>
</template>
