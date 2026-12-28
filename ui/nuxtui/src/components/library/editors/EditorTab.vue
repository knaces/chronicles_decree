<script setup lang="ts">
// The content of one editor tab (use-editor-tab.ts): built when the tab is
// first opened, then kept and hidden. Attributes go to its element.
import UCard from '@nuxt/ui/components/Card.vue';
import { provideShown } from '@/components/container/shown';
import { useEditorTabState } from './use-editor-tab';

const props = defineProps<{
  id: string;
  /** In the frame of a card. */
  card?: boolean;
}>();
defineSlots<{ default?: () => unknown }>();

const { activeTab, built } = useEditorTabState();
provideShown(() => activeTab.value === props.id);
</script>

<template>
  <UCard v-if="built(props.id) && props.card" v-show="activeTab === props.id" as="section"><slot /></UCard>
  <section v-else-if="built(props.id)" v-show="activeTab === props.id"><slot /></section>
</template>
