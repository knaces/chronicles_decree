<script setup lang="ts">
// Opens the guide on one topic, where people get stuck. `guide` is a topic or
// `topic#part`; a test checks that both exist.
import UButton from '@nuxt/ui/components/Button.vue';
import { icons } from '@/design/icons';
import { openGuide } from '@/guide/state';

const props = withDefaults(defineProps<{ guide: string; label?: string }>(), { label: 'More in the guide' });

function open(): void {
  const [topic, part] = props.guide.split('#');
  openGuide(topic, part);
}
</script>

<template>
  <UButton
    :data-guide-open="props.guide"
    type="button"
    :icon="icons.circleHelp"
    :label="props.label"
    size="xs"
    color="neutral"
    variant="ghost"
    class="touch-target"
    @click="open"
  />
</template>
