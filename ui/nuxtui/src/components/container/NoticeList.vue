<script setup lang="ts">
// A warning made of several messages: a title with their count, and the folded
// list.
import UAlert from '@nuxt/ui/components/Alert.vue';
import FoldedList from './FoldedList.vue';

const props = defineProps<{ title: string; items: readonly string[]; itemHook?: string }>();
</script>

<template>
  <UAlert
    v-if="props.items.length > 0"
    color="warning"
    variant="subtle"
    :title="props.items.length > 1 ? `${props.title} (${props.items.length})` : props.title"
  >
    <template #description>
      <FoldedList :items="props.items" :item-hook="props.itemHook" />
    </template>
  </UAlert>
</template>
