<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { Button, Message, SelectButton, Tag, useToast } from 'openvue';
import { useGuidedStore, useJobsStore } from '@/stores';
import type { NotificationFilter } from '@/stores';
import type { SurfaceContext } from '@/surfaces';
import {
  attemptLabel,
  canStopJob,
  canDismissJob,
  formatElapsed,
  isLiveJob,
  jobElapsedMs,
  jobKindLabel,
  jobOpenTarget,
  jobStateLabel,
  jobStateSeverity,
  jobTitle,
  retryLabel,
} from '../jobs/job-helpers';
import type { JobView } from '../jobs/job-helpers';
import { jobQueueDetail } from './surface-utils';

// Notifications panel: Active/Completed groups from the jobs store, All/Chat/
// Images filter, clear completed, cap 50 enforced by the store, compact job
// summary rows, click opens chat/media, and live/terminal quick actions.

defineProps<{ context?: SurfaceContext }>();

const router = useRouter();
const jobs = useJobsStore();
const guided = useGuidedStore();
const toast = useToast();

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

const filters: Array<{ value: NotificationFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'chat', label: 'Chat' },
  { value: 'images', label: 'Images' },
];

function onFilterSelect(value: unknown): void {
  if (value === 'all' || value === 'chat' || value === 'images') setFilter(value);
}

const groups = computed(() => jobs.notifications);
const totalCount = computed(() => groups.value.active.length + groups.value.completed.length);
const busyId = ref<string | null>(null);

function setFilter(filter: NotificationFilter): void {
  jobs.setNotificationFilter(filter);
}

function elapsedFor(job: JobView): string {
  return formatElapsed(jobElapsedMs(job, now.value));
}

function retryFor(job: JobView): string | null {
  return retryLabel(job, now.value);
}

function queueFor(job: JobView): string | null {
  return jobQueueDetail(job);
}

function attemptsFor(job: JobView): string | null {
  return attemptLabel(job);
}

function canOpen(job: JobView): boolean {
  return jobOpenTarget(jobs.openJob(job)).type !== 'none';
}

async function openJob(job: JobView): Promise<void> {
  const target = jobOpenTarget(jobs.openJob(job));
  if (target.type === 'none') return;
  if (target.type === 'guided') {
    guided.openJob(job.id);
    return;
  }
  try {
    await router.push({ path: target.path, query: target.query });
  } catch {
    toast.add({
      severity: 'error',
      summary: 'Could not open job location',
      detail: jobTitle(job),
      life: 3000,
      group: 'job',
    });
  }
}

async function stopJob(job: JobView): Promise<void> {
  if (busyId.value) return;
  busyId.value = job.id;
  try {
    const result = await jobs.cancelJob(job);
    if (!result.ok) {
      toast.add({
        severity: 'error',
        summary: 'Could not cancel job',
        detail: result.error?.message ?? result.reason ?? jobTitle(job),
        life: 3000,
        group: 'job',
      });
    }
  } finally {
    busyId.value = null;
  }
}

function dismissJob(job: JobView): void {
  jobs.dismissJob(job.id);
}
</script>

<template>
  <section class="notifications-panel u-col u-gap-3 u-grow u-scroll-y" style="padding: 0.55rem" aria-label="Notifications">
    <header class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap; justify-content: space-between">
      <div class="u-flex u-gap-2" style="align-items: center; min-width: 0">
        <strong class="u-truncate">Notifications</strong>
        <span class="u-muted" style="font-size: 0.78rem">{{ totalCount }} shown</span>
      </div>
      <Button
        label="Clear completed"
        size="small"
        text
        :disabled="groups.completed.length === 0"
        @click="jobs.clearCompleted()"
      />
    </header>

    <SelectButton
      :model-value="jobs.notificationFilter"
      :options="filters"
      option-label="label"
      option-value="value"
      :allow-empty="false"
      size="small"
      aria-label="Filter notifications"
      @update:model-value="onFilterSelect"
    />

    <Message v-if="totalCount === 0" severity="info" :closable="false">
      No {{ jobs.notificationFilter === 'all' ? '' : `${jobs.notificationFilter} ` }}notifications.
      Job activity appears here as you send messages and generate images.
    </Message>

    <template v-else>
      <section v-if="groups.active.length > 0" class="u-col u-gap-2" aria-label="Active jobs">
        <h3 class="notif-heading">Active ({{ groups.active.length }})</h3>
        <div
          v-for="job in groups.active"
          :key="job.id"
          class="notif-row u-flex u-gap-2"
        >
          <button
            type="button"
            class="notif-main u-col u-grow"
            :disabled="!canOpen(job)"
            :aria-label="`Open job ${jobTitle(job)}`"
            @click="openJob(job)"
          >
            <span class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <strong class="u-truncate" style="font-size: 0.84rem">{{ jobTitle(job) }}</strong>
              <Tag :value="jobStateLabel(job.state)" :severity="jobStateSeverity(job.state)" />
            </span>
            <span class="u-muted notif-meta">
              {{ jobKindLabel(job.kind) }}
              <template v-if="queueFor(job)"> - {{ queueFor(job) }}</template>
              <template v-if="attemptsFor(job)"> - {{ attemptsFor(job) }}</template>
              <template v-if="retryFor(job)"> - {{ retryFor(job) }}</template>
              <template v-if="isLiveJob(job)"> - {{ elapsedFor(job) }} elapsed</template>
            </span>
          </button>
          <div class="u-flex u-gap-1" style="align-items: center">
            <Button
              v-if="canStopJob(job)"
              label="Stop"
              size="small"
              text
              :loading="busyId === job.id"
              :aria-label="`Stop ${jobTitle(job)}`"
              @click="stopJob(job)"
            />
          </div>
        </div>
      </section>

      <section v-if="groups.completed.length > 0" class="u-col u-gap-2" aria-label="Completed jobs">
        <h3 class="notif-heading">Completed ({{ groups.completed.length }})</h3>
        <div
          v-for="job in groups.completed"
          :key="job.id"
          class="notif-row u-flex u-gap-2"
        >
          <button
            type="button"
            class="notif-main u-col u-grow"
            :disabled="!canOpen(job)"
            :aria-label="`Open job ${jobTitle(job)}`"
            @click="openJob(job)"
          >
            <span class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <strong class="u-truncate" style="font-size: 0.84rem">{{ jobTitle(job) }}</strong>
              <Tag :value="jobStateLabel(job.state)" :severity="jobStateSeverity(job.state)" />
            </span>
            <span class="u-muted notif-meta">
              {{ jobKindLabel(job.kind) }} - took {{ elapsedFor(job) }}
              <template v-if="job.state === 'error' && job.error">
                - {{ job.error }}
              </template>
              <template v-if="job.state === 'error' && job.request_id">
                - request {{ job.request_id }}
              </template>
            </span>
          </button>
          <div class="u-flex u-gap-1" style="align-items: center">
            <Button
              v-if="canDismissJob(job)"
              label="Dismiss"
              size="small"
              text
              :aria-label="`Dismiss ${jobTitle(job)}`"
              @click="dismissJob(job)"
            />
          </div>
        </div>
      </section>
    </template>
  </section>
</template>

<style scoped>
.notifications-panel {
  min-width: 0;
  min-height: 0;
}
.notif-heading {
  margin: 0;
  font-size: 0.76rem;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.notif-row {
  padding: 0.4rem 0.5rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  border-radius: 7px;
  align-items: center;
  min-width: 0;
}
.notif-main {
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  padding: 0.1rem 0;
  cursor: pointer;
  font: inherit;
  gap: 0.15rem;
  min-width: 0;
}
.notif-main:disabled {
  cursor: default;
  opacity: 0.85;
}
.notif-main:focus-visible {
  outline: 2px solid var(--p-primary-color, currentColor);
  outline-offset: 2px;
  border-radius: 4px;
}
.notif-meta {
  font-size: 0.74rem;
  overflow-wrap: anywhere;
}
</style>
