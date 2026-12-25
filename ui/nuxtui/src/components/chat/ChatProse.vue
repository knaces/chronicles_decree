<script setup lang="ts">
// A chat message's text as it is shown: the chat's display rules, then macro
// names and markdown. Stored text, the edit box and copy keep the source.
import { injectViewMacros } from '@/composables/view-macros';
import { useDisplayText } from '@/composables/view-display';
import type { DisplayTarget } from '@/stores/displayText';
import MarkdownProse from './MarkdownProse.vue';

const props = withDefaults(
  defineProps<{ text: string; target: DisplayTarget; streaming?: boolean }>(),
  { streaming: false },
);

const macros = injectViewMacros();
const shown = useDisplayText(() => ({
  target: props.target,
  text: props.text,
  streaming: props.streaming,
}));
</script>

<template>
  <MarkdownProse :text="shown" :macros="macros" :streaming="props.streaming" />
</template>
