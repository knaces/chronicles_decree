<script setup lang="ts">
// Expand all / Collapse all for the sections of the surrounding group. One
// section has its own header for that.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { icons } from '@/design/icons';
import { injectSectionGroup } from './sections';

const group = injectSectionGroup();
const shown = computed(() => (group?.sections.size ?? 0) > 1);
</script>

<template>
  <div v-if="shown" class="flex shrink-0 items-center gap-1" data-section-toggles>
    <UButton
      label="Expand all"
      :icon="icons.chevronsDown"
      size="xs"
      color="neutral"
      variant="ghost"
      class="touch-target"
      data-sections-expand
      @click="group?.setAll(true)"
    />
    <UButton
      label="Collapse all"
      :icon="icons.chevronsUp"
      size="xs"
      color="neutral"
      variant="ghost"
      class="touch-target"
      data-sections-collapse
      @click="group?.setAll(false)"
    />
  </div>
</template>
