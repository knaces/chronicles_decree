<script setup lang="ts">
// Under a text for the AI: what reads the tags it asks for. Nothing, and
// nothing is loaded, for a text without a tag.
import { computed } from 'vue';
import { askedTags } from '@/shared/reply-tags';
import TagReaderLines from './TagReaderLines.vue';

const props = withDefaults(defineProps<{ text: string; chatId?: string; cardRegex?: unknown }>(), {
  chatId: '',
  cardRegex: undefined,
});
const tags = computed(() => askedTags(props.text));
</script>

<template>
  <TagReaderLines v-if="tags.length > 0" :tags="tags" :chat-id="props.chatId" :card-regex="props.cardRegex" />
</template>
