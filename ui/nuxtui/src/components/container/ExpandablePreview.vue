<script setup lang="ts">
// A long text shown for a look: the first lines, and a button to open it
// all the way (one scroll per page, so the box itself does not scroll). Short content takes only its own height.
import { ref } from 'vue';
import { useResizeObserver } from '@vueuse/core';
import UButton from '@nuxt/ui/components/Button.vue';

const props = defineProps<{ label: string }>();

const box = ref<HTMLElement | null>(null);
const content = ref<HTMLElement | null>(null);
const expanded = ref(false);
const overflows = ref(false);

useResizeObserver([box, content], () => {
  const el = box.value;
  if (el && !expanded.value) overflows.value = el.scrollHeight > el.clientHeight + 1;
});
</script>

<template>
  <div class="flex min-w-0 flex-col gap-1">
    <div
      ref="box"
      data-expandable-preview
      role="region"
      :aria-label="props.label"
      class="min-w-0 rounded-md border border-default p-3 text-sm text-default wrap-anywhere"
      :class="!expanded && ['max-h-56 overflow-hidden', overflows && 'mask-b-from-75%']"
    >
      <div ref="content"><slot /></div>
    </div>
    <UButton
      v-if="overflows"
      data-expandable-preview-toggle
      type="button"
      :label="expanded ? 'Show less' : 'Show all'"
      :aria-expanded="expanded"
      size="xs"
      color="neutral"
      variant="link"
      class="touch-target self-start px-0"
      @click="expanded = !expanded"
    />
  </div>
</template>
