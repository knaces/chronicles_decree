<script setup lang="ts">
// The bars above a form: here in general, inside the scrolling body on a short
// screen (short-form.ts). Teleport moves the actual elements, so nothing in them
// starts over when a phone is turned, and the fields stay where they are.
import { computed } from 'vue';
import { useEventListener, useMediaQuery, useResizeObserver } from '@vueuse/core';
import { SHORT_FORM_MEDIA_QUERY } from './short-form';

const props = defineProps<{ place: HTMLElement | null }>();
const short = useMediaQuery(SHORT_FORM_MEDIA_QUERY);
const target = computed(() => (short.value ? props.place : null));

// Not every browser keeps the place when something above it grows, and the bars
// do so in steps while the layout around them changes. So the place is kept from
// where the fields start. At the top it stays at the top, with the bars in view.
const body = computed(() => props.place?.parentElement ?? null);
let scrolled = 0;
useEventListener(body, 'scroll', () => {
  if (body.value && props.place) scrolled = body.value.scrollTop - props.place.offsetHeight;
}, { passive: true });
// The first report comes without a change, and may come between a jump to a field
// and its scroll event.
let height = 0;
useResizeObserver(() => props.place, () => {
  if (!props.place || props.place.offsetHeight === height) return;
  height = props.place.offsetHeight;
  if (body.value?.scrollTop) body.value.scrollTop = scrolled + height;
});
</script>

<template>
  <Teleport :to="target" :disabled="!target"><slot /></Teleport>
</template>
