<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { Button, Message, Tag } from 'openvue';
import { useJobsStore } from '@/stores';
import type { SurfaceContext } from '@/surfaces';
import {
  isThrottledJob,
  jobKindLabel,
  jobStateLabel,
  jobStateSeverity,
  jobTitle,
  retryLabel,
  selectQueuePanelJobs,
} from '../jobs/job-helpers';
import type { JobView } from '../jobs/job-helpers';
import { jobQueueDetail } from './surface-utils';

// Queue panel: compact list of queued and paused/retrying jobs only, with
// queue position or retry countdown and a per-job Cancel action.

defineProps<{ context?: SurfaceContext }>();

const jobs = useJobsStore();
const busyId = ref<string | null>(null);
const actionError = ref<string | null>(null);

const now = ref(Date.now());
let timer: ReturnType<typeof setInterval> | null = null;
onMounted(() => {
  timer = setInterval(() => {
    now.value = Date.now();
  }, 1000);
});
onBeforeUnmount(() => {
  if (timer !== null) clearInterval(timer);
});

const queueJobs = computed<JobView[]>(() => selectQueuePanelJobs<JobView>(jobs.activeJobs));

function queueText(job: JobView): string | null {
  return jobQueueDetail(job);
}

function retryText(job: JobView): string | null {
  return retryLabel(job, now.value);
}

function pausedState(job: JobView): boolean {
  return isThrottledJob(job);
}

async function cancel(job: JobView): Promise<void> {
  if (busyId.value) return;
  busyId.value = job.id;
  actionError.value = null;
  try {
    const result = await jobs.cancelJob(job);
    if (!result.ok) {
      actionError.value = result.error?.message ?? result.reason ?? 'Could not cancel job';
    }
  } finally {
    busyId.value = null;
  }
}
</script>

<template>
  <section class="queue-panel u-col u-gap-2 u-grow u-scroll-y" style="padding: 0.55rem" aria-label="Queue">
    <header class="u-flex u-gap-2" style="align-items: center; justify-content: space-between">
      <strong style="font-size: 0.88rem">Queue</strong>
      <span class="u-muted" style="font-size: 0.75rem">
        {{ queueJobs.length }} waiting
      </span>
    </header>

    <Message v-if="actionError" severity="error" :closable="false">{{ actionError }}</Message>

    <Message v-if="queueJobs.length === 0" severity="info" :closable="false">
      Queue is empty - no queued, paused, or retrying jobs.
    </Message>

    <div v-else class="u-col u-gap-2">
      <div v-for="job in queueJobs" :key="job.id" class="queue-row u-flex u-gap-2">
        <div class="u-col u-grow" style="min-width: 0; gap: 0.15rem">
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <strong class="u-truncate" style="font-size: 0.82rem">{{ jobTitle(job) }}</strong>
            <Tag
              :value="pausedState(job) ? 'Paused' : jobStateLabel(job.state)"
              :severity="pausedState(job) ? 'warn' : jobStateSeverity(job.state)"
            />
          </div>
          <span class="u-muted" style="font-size: 0.74rem">
            {{ jobKindLabel(job.kind) }}
            <template v-if="queueText(job)"> - {{ queueText(job) }}</template>
            <template v-if="retryText(job)"> - {{ retryText(job) }}</template>
          </span>
        </div>
        <Button
          label="Cancel"
          size="small"
          text
          severity="danger"
          :loading="busyId === job.id"
          :aria-label="`Cancel ${jobTitle(job)}`"
          @click="cancel(job)"
        />
      </div>
    </div>
  </section>
</template>

<style scoped>
.queue-panel {
  min-width: 0;
  min-height: 0;
}
.queue-row {
  padding: 0.4rem 0.5rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  border-radius: 7px;
  align-items: center;
  min-width: 0;
}
</style>
