<script setup lang="ts">
// A search hit's text with the matched runs marked.
import type { ChatSearchSnippetPart } from '@/contracts/wire.generated';

defineProps<{ parts: readonly ChatSearchSnippetPart[] }>();
</script>

<template>
  <span data-search-snippet><template
      v-for="(part, index) in parts"
      :key="index"
    ><mark v-if="part.match" class="bg-primary/20 text-highlighted">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></span>
</template>
