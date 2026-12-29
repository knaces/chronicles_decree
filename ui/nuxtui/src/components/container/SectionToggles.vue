<script setup lang="ts">
// One button for the sections of the surrounding group: Expand all as long as any
// is closed, else Collapse all. One section has its own header for that. In a
// narrow bar or window only the icon shows.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { icons } from '@/design/icons';
import { injectSectionGroup } from './sections';

const group = injectSectionGroup();
const shown = computed(() => (group?.sections.size ?? 0) > 1);
const expands = computed(() => [...(group?.sections ?? [])].some((section) => !section.isOpen()));
const label = computed(() => (expands.value ? 'Expand all' : 'Collapse all'));
</script>

<template>
  <UButton
    v-if="shown"
    :title="`${label} sections`"
    :icon="expands ? icons.chevronsDown : icons.chevronsUp"
    size="xs"
    color="neutral"
    variant="ghost"
    class="touch-target shrink-0"
    :data-section-toggles="expands ? 'expand' : 'collapse'"
    @click="group?.setAll(expands)"
  >
    <span class="max-sm:sr-only @max-3xl/editor-bar:sr-only @max-5xl/tab-bar:sr-only">{{ label }}</span>
  </UButton>
</template>
