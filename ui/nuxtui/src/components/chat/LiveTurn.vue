<script setup lang="ts">
// Live overlay for the current turn: one row per provisional stage plus a
// pending skeleton while the job has not produced a stage yet.
import { computed } from 'vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import type { LiveStageVM } from '@/stores';
import LiveStageRow from './LiveStageRow.vue';

const props = withDefaults(
  defineProps<{
    stages: LiveStageVM[];
    pending?: boolean;
    turnKey?: string | null;
  }>(),
  { pending: false, turnKey: null },
);

const active = computed(
  () =>
    props.pending === true ||
    props.stages.some((stage) => stage.state === 'start' || stage.state === 'streaming'),
);
</script>

<template>
  <div
    class="live-turn flex flex-col gap-2"
    role="group"
    aria-label="Live generation"
    :aria-busy="active ? 'true' : 'false'"
  >
    <LiveStageRow
      v-for="stage in props.stages"
      :key="stage.id"
      :stage="stage"
      :turn-key="props.turnKey"
    />

    <div
      v-if="props.pending && props.stages.length === 0"
      class="flex flex-col gap-2 rounded-md border border-default p-2"
      aria-label="Waiting for generation"
    >
      <USkeleton class="h-3.5 w-[92%]" />
      <USkeleton class="h-3.5 w-[70%]" />
      <span class="text-meta text-muted">Starting generation...</span>
    </div>
  </div>
</template>
