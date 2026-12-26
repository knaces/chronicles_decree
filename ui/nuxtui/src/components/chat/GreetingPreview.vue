<script setup lang="ts">
// A greeting or reply as the chat will show it: formatted, with names filled in.
import ExpandablePreview from '@/components/container/ExpandablePreview.vue';
import { useGreetingMacros } from '@/composables/view-macros';
import type { Card } from '@/contracts/wire.generated';
import MarkdownProse from './MarkdownProse.vue';

const props = withDefaults(
  defineProps<{
    text: string;
    universe: Card | null;
    /** Name of the persona picked for a new chat; the profile's persona without it. */
    userName?: string;
    label?: string;
  }>(),
  { userName: undefined, label: 'Opening message' },
);

const macros = useGreetingMacros(
  () => props.universe,
  () => props.userName,
);
</script>

<template>
  <ExpandablePreview :label="props.label">
    <MarkdownProse :text="props.text" :macros="macros" />
  </ExpandablePreview>
</template>
