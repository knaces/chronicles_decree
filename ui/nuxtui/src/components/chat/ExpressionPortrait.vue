<script setup lang="ts">
// The picture of a reply's feeling, beside its text. With choices it is also
// the control that picks another by hand.
import { computed } from 'vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue';

const props = withDefaults(
  defineProps<{
    src: string;
    name: string;
    speaker: string;
    items?: DropdownMenuItem[];
  }>(),
  { items: undefined },
);

const label = computed(() => `${props.speaker}: ${props.name}`);
const frame = 'block w-16 shrink-0 self-start rounded-md sm:w-28';
const picture = 'aspect-[2/3] w-full rounded-md bg-elevated object-contain';
</script>

<template>
  <UDropdownMenu v-if="props.items" :items="props.items">
    <button
      type="button"
      data-expression
      :class="[frame, 'cursor-pointer focus-visible:outline-2 focus-visible:outline-primary']"
      :aria-label="`${label}. Choose another expression`"
      :title="props.name"
    >
      <img :src="props.src" :alt="label" :class="picture" loading="lazy" />
    </button>
  </UDropdownMenu>
  <div v-else data-expression :class="frame" :title="props.name">
    <img :src="props.src" :alt="label" :class="picture" loading="lazy" />
  </div>
</template>
