<script setup lang="ts">
// A text of the guide, in the app's own type instead of the chat's.
import MarkdownProse from '@/components/chat/MarkdownProse.vue';
import GuideLink from './GuideLink.vue';

const props = defineProps<{ text: string }>();
</script>

<template>
  <MarkdownProse :text="props.text" :own-links="GuideLink" class="guide-text text-sm" />
</template>

<style scoped>
.guide-text {
  --font-chat: var(--font-sans);
  --text-chat: var(--text-sm);
  --chat-gap: 0.625rem;
}
</style>
