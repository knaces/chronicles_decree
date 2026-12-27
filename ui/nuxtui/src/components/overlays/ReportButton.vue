<script setup lang="ts">
// Opens a problem report about one failed thing. The report is shown first and
// never sent by the app.
import UButton from '@nuxt/ui/components/Button.vue';
import { icons } from '@/design/icons';
import { useProblemReportStore } from '@/stores/problemReport';
import type { ProblemReportTarget } from '@/stores/problemReport';

const props = withDefaults(
  defineProps<{ target: ProblemReportTarget; variant?: 'ghost' | 'outline' }>(),
  { variant: 'ghost' },
);
</script>

<template>
  <UButton
    data-problem-report-open
    :icon="icons.bug"
    label="Report"
    title="Write a report to share with someone who can help. You read it first; nothing is sent."
    size="xs"
    color="neutral"
    :variant="props.variant"
    @click="useProblemReportStore().open(props.target)"
  />
</template>
