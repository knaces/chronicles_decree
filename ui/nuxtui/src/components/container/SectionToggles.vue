<script setup lang="ts">
// Expand all / Collapse all for the sections of the surrounding group. One
// section has its own header for that. In a narrow bar or window only the icons show.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { icons } from '@/design/icons';
import { injectSectionGroup } from './sections';

const LABEL = 'max-sm:sr-only @max-3xl/editor-bar:sr-only';
const group = injectSectionGroup();
const shown = computed(() => (group?.sections.size ?? 0) > 1);
</script>

<template>
  <div v-if="shown" class="flex shrink-0 items-center gap-1" data-section-toggles>
    <UButton
      title="Expand all sections"
      :icon="icons.chevronsDown"
      size="xs"
      color="neutral"
      variant="ghost"
      class="touch-target"
      data-sections-expand
      @click="group?.setAll(true)"
    >
      <span :class="LABEL">Expand all</span>
    </UButton>
    <UButton
      title="Collapse all sections"
      :icon="icons.chevronsUp"
      size="xs"
      color="neutral"
      variant="ghost"
      class="touch-target"
      data-sections-collapse
      @click="group?.setAll(false)"
    >
      <span :class="LABEL">Collapse all</span>
    </UButton>
  </div>
</template>
