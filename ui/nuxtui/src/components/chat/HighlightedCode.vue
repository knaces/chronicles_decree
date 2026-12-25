<script setup lang="ts">
// The text of one code block, coloured once its grammar is there. The last
// colouring stays until the next one is ready, never older text than shown.
import { shallowRef, watch, type VNode } from 'vue';
import { highlightCode } from './code-highlight';

const props = defineProps<{ code: string; language: string }>();

const coloured = shallowRef<{ code: string; nodes: (VNode | string)[] } | null>(null);
const Nodes = () => coloured.value?.nodes;

watch(
  () => [props.code, props.language] as const,
  async ([code, language]) => {
    const nodes = await highlightCode(code, language);
    if (code !== props.code || language !== props.language) return;
    coloured.value = nodes ? { code, nodes } : null;
  },
  { immediate: true },
);
</script>

<template>
  <code
    v-if="coloured?.code === props.code"
    :class="`language-${props.language}`"
    data-highlighted
  ><Nodes /></code>
  <code v-else :class="`language-${props.language}`">{{ props.code }}</code>
</template>
