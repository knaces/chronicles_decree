<script setup lang="ts">
// Says which settings of a section are only the start of a new chat.
withDefaults(defineProps<{ text?: string }>(), {
  text: 'New chats start with these. A chat you already have keeps its own.',
});
</script>

<template>
  <p data-new-chats-note class="col-span-full m-0 text-xs text-muted">{{ text }}</p>
</template>
