<script setup lang="ts">
import { computed } from 'vue';
import { Skeleton } from 'openvue';
import type { LiveStageVM } from '@/stores';
import LiveStageRow from './LiveStageRow.vue';

const props = defineProps<{
  stages: LiveStageVM[];
  pending?: boolean;
}>();

const active = computed(
  () =>
    props.pending === true ||
    props.stages.some(
      (stage) => stage.state === 'start' || stage.state === 'streaming',
    ),
);
</script>

<template>
  <section
    class="live-turn u-col u-gap-2"
    aria-label="Live generation"
    :aria-busy="active ? 'true' : 'false'"
  >
    <LiveStageRow v-for="stage in props.stages" :key="stage.id" :stage="stage" />
    <div
      v-if="props.pending && props.stages.length === 0"
      class="live-turn__pending u-col u-gap-2"
      aria-label="Waiting for generation"
    >
      <Skeleton width="92%" height="0.9rem" />
      <Skeleton width="70%" height="0.9rem" />
      <span class="u-muted live-turn__pending-label">Starting generation...</span>
    </div>
  </section>
</template>

<style scoped>
.live-turn__pending {
  padding: 0.5rem 0.75rem;
  border: 1px dashed var(--p-content-border-color, rgba(127, 127, 127, 0.35));
  border-radius: 8px;
}
.live-turn__pending-label {
  font-size: 0.78rem;
}
</style>
