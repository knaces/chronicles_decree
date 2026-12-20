<script setup lang="ts">
// Host-agnostic placeholder body for every Phase 1 surface. Feature bodies
// swap their registry `load` in later phases; this component never renders its
// own header/footer chrome.
import { computed } from 'vue';
import DetailEmpty from '@/components/container/DetailEmpty.vue';
import { getSurface } from '@/surfaces/registry';
import type { SurfaceContext } from '@/surfaces/types';

const props = defineProps<{ context?: SurfaceContext }>();

const definition = computed(() =>
  props.context ? getSurface(props.context.surfaceId) : undefined,
);
const title = computed(
  () => definition.value?.title(props.context) ?? props.context?.surfaceId ?? 'Surface',
);
const defaultHost = computed(() => definition.value?.defaultHost ?? 'unknown');
</script>

<template>
  <div
    data-surface-placeholder
    :data-surface-id="context?.surfaceId"
    :data-default-host="defaultHost"
    class="flex h-full min-h-0 flex-col"
  >
    <DetailEmpty>
      {{ title }} is a placeholder surface. Default host: {{ defaultHost }}.
    </DetailEmpty>
  </div>
</template>
