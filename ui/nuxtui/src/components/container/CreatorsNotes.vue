<script setup lang="ts">
// The creator's notes of a definition in a list or a picker: one short line, the
// whole text on hover, and nothing where there are none.
import { computed } from 'vue';

const props = defineProps<{ text?: string | undefined }>();

/** More than a line can show. Imported notes can be pages long, in every row of a list. */
const MOST = 240;
const line = computed(() => (props.text ?? '').slice(0, MOST));
</script>

<template>
  <!-- A menu is as wide as its widest row. A long line must not stretch it over the window. -->
  <span v-if="line" data-creators-notes class="block max-w-full min-w-0 truncate in-[[role=option]]:max-w-[max(24rem,calc(var(--reka-combobox-trigger-width)-3rem))]" :title="props.text">{{ line }}</span>
</template>
