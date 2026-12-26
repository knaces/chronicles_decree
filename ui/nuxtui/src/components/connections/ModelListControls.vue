<script setup lang="ts">
// Order and plan filter of the model picker, each only where the provider's
// list has something to go by.
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import type { ModelInfoDTO } from '@/contracts/wire.generated';
import { listsPrices, listsSubscription } from './model-list-helpers';
import type { ModelSort } from './model-list-helpers';

defineProps<{ models: readonly ModelInfoDTO[] }>();
const sort = defineModel<ModelSort>('sort', { required: true });
const included = defineModel<boolean>('included', { required: true });

const sortItems = [
  { label: 'List by name', value: 'name' },
  { label: 'List cheapest first', value: 'price' },
];
</script>

<template>
  <div
    v-if="listsPrices(models) || listsSubscription(models)"
    data-model-list-controls
    class="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5"
  >
    <USelect
      v-if="listsPrices(models)"
      v-model="sort"
      data-model-sort
      :items="sortItems"
      size="xs"
      aria-label="Order of the model list"
      class="w-40"
    />
    <UCheckbox
      v-if="listsSubscription(models)"
      v-model="included"
      data-model-included
      size="sm"
      label="Only what the subscription includes"
    />
  </div>
</template>
