<script setup lang="ts">
// How a generated picture was made: its whole prompt and settings, closed until
// asked for.
import { computed, ref } from 'vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import type { EntityMediaMade } from '@/contracts/wire.generated';
import { icons } from '@/design/icons';

const props = defineProps<{ made: EntityMediaMade }>();
const open = ref(false);

const facts = computed(() => {
  const { made } = props;
  return [
    made.model,
    made.width && made.height ? `${made.width} x ${made.height}` : '',
    made.seed ? `seed ${made.seed}` : '',
    made.steps ? `${made.steps} steps` : '',
    made.cfg ? `CFG ${made.cfg}` : '',
  ].filter(Boolean).join(', ');
});
</script>

<template>
  <UCollapsible v-model:open="open" class="min-w-0" data-picture-made>
    <button
      type="button"
      class="touch-target flex cursor-pointer items-center gap-1 rounded-md text-meta text-muted focus-visible:outline-2 focus-visible:outline-primary"
    >
      <UIcon :name="icons.chevronRight" class="size-4 shrink-0 transition-transform" :class="open && 'rotate-90'" aria-hidden="true" />
      How it was made
    </button>
    <template #content>
      <div class="flex min-w-0 flex-col gap-1 pt-1 pl-5 text-meta">
        <p class="m-0 whitespace-pre-wrap wrap-anywhere">{{ made.prompt }}</p>
        <p v-if="made.negative" class="m-0 whitespace-pre-wrap text-muted wrap-anywhere">Not in it: {{ made.negative }}</p>
        <p v-if="facts" class="m-0 text-muted">{{ facts }}</p>
      </div>
    </template>
  </UCollapsible>
</template>
