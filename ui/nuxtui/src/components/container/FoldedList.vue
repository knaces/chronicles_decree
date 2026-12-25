<script setup lang="ts">
// A bulleted list of messages. The first few show and the rest open on request,
// so hundreds of messages never push the page away. `itemHook` names a data
// attribute for each item.
import { computed, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';

const FOLDED = 4;

const props = defineProps<{ items: readonly string[]; itemHook?: string }>();

const open = ref(false);
const foldable = computed(() => props.items.length > FOLDED + 1);
const shown = computed(() =>
  foldable.value && !open.value ? props.items.slice(0, FOLDED) : props.items,
);
const itemAttrs = computed(() => (props.itemHook ? { [props.itemHook]: '' } : {}));
</script>

<template>
  <div>
    <ul class="m-0 list-disc pl-4 text-meta">
      <li v-for="(item, index) in shown" :key="index" v-bind="itemAttrs" class="wrap-anywhere">
        {{ item }}
      </li>
    </ul>
    <UButton
      v-if="foldable"
      type="button"
      data-folded-list-toggle
      :label="open ? 'Show fewer' : `Show all ${props.items.length}`"
      :aria-expanded="open"
      size="xs"
      color="neutral"
      variant="link"
      class="touch-target px-0"
      @click="open = !open"
    />
  </div>
</template>
