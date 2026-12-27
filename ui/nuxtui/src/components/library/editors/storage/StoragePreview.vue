<script setup lang="ts">
// How a display will look in the State panel, drawn by the server from the card
// as it is being edited and shown by the panel's own part.
import { computed, onBeforeUnmount, ref } from 'vue';
import { watchDebounced } from '@vueuse/core';
import UAlert from '@nuxt/ui/components/Alert.vue';
import { stateSections } from '@/components/context/state-view';
import type { StateSection } from '@/components/context/state-view';
import StateDisplay from '@/components/panels/StateDisplay.vue';
import { errorWithReasons } from '@/shared/errors';
import { previewStorage } from '@/stores';
import { previewDefinition } from './storage-core';
import type { JsonObject } from '@/contracts/common';
import type { StorageCard } from '@/composables/use-picture-galleries';

const props = defineProps<{ definition: JsonObject; display: JsonObject; card: StorageCard }>();

const wanted = computed(() => previewDefinition(props.definition, props.display));
const section = ref<StateSection | null>(null);
const error = ref('');
let latest = 0;

watchDebounced(
  () => JSON.stringify(wanted.value.definition),
  async () => {
    const run = ++latest;
    const result = await previewStorage(wanted.value.definition, props.card);
    if (run !== latest) return;
    error.value = 'error' in result ? errorWithReasons(result.error) : '';
    if ('shown' in result) {
      const { records, definitions, layouts, pictures } = result.shown;
      section.value = stateSections(records, definitions, layouts, pictures)[0] ?? null;
    }
  },
  { debounce: 300, immediate: true },
);
onBeforeUnmount(() => {
  latest += 1;
});
</script>

<template>
  <div class="flex min-w-0 flex-col gap-2" data-storage-preview>
    <p class="m-0 text-sm font-medium text-default">Preview</p>
    <UAlert v-if="error" color="warning" variant="subtle" title="It cannot be drawn yet" :description="error" />
    <div v-if="section" class="min-w-0 max-w-96 rounded-lg border border-default bg-default p-3">
      <p class="m-0 mb-2 break-words text-sm font-semibold text-highlighted">{{ section.title }}</p>
      <StateDisplay :section="section" disabled preview />
    </div>
    <p v-if="wanted.example" class="m-0 text-xs text-muted">
      With made-up values: the table has no starting entries.
    </p>
  </div>
</template>
