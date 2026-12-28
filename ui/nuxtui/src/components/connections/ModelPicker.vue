<script setup lang="ts">
// Model of a connection: pick from the service's list or type an id, with
// price, order and plan filter where the list has them.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInputMenu from '@nuxt/ui/components/InputMenu.vue';
import { icons } from '@/design/icons';
import ModelListControls from './ModelListControls.vue';
import { modelCostText } from './model-list-helpers';
import type { ModelList } from './use-model-list';

const props = defineProps<{ list: ModelList; canFetch: boolean }>();
const model = defineModel<string>({ required: true });

// The list belongs to the form; search, order and filter are set here.
const list = computed(() => props.list);
const cost = computed(() => {
  const chosen = list.value.find(model.value);
  return chosen ? modelCostText(chosen) : '';
});

function pick(next: unknown): void {
  const id = next === null || next === undefined ? '' : String(next);
  list.value.search = id;
  model.value = id;
}
</script>

<template>
  <div class="flex min-w-0 items-center gap-2">
    <UInputMenu
      data-connection-model
      mode="autocomplete"
      :model-value="model"
      :items="list.items"
      value-key="value"
      ignore-filter
      open-on-click
      :loading="list.loading"
      placeholder="Search or type a model id"
      class="min-w-0 flex-1"
      @update:open="list.onMenuOpen"
      @update:model-value="pick"
    >
      <template #empty>{{ list.emptyText }}</template>
      <template #item-description="{ item }">
        {{ item.description }}
        <span v-if="item.cost" data-model-cost class="block truncate" :title="item.cost">{{ item.cost }}</span>
      </template>
    </UInputMenu>
    <UButton
      data-connection-fetch-models
      type="button"
      :icon="icons.refreshCw"
      aria-label="Fetch models"
      title="Read the model list again"
      color="neutral"
      variant="outline"
      square
      class="touch-target touch-square shrink-0 justify-center"
      :loading="list.loading"
      :disabled="!canFetch"
      @click="list.fetch"
    />
  </div>
  <p v-if="cost" data-connection-model-cost class="m-0 mt-1 text-xs text-muted">{{ cost }}</p>
  <ModelListControls v-model:sort="list.sort" v-model:included="list.included" :models="list.models" />
  <p v-if="list.status" data-connection-models-status class="mt-1 text-xs text-muted" role="status">
    {{ list.status }}
  </p>
  <p v-if="list.error" data-connection-models-error class="mt-1 text-xs text-error" role="alert">
    {{ list.error }}
  </p>
</template>
