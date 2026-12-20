<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Button, Menu, Panel, Tag, useToast } from 'openvue';
import { ChevronDownIcon, ChevronRightIcon } from '@/design';
import { useChatStore, useGuidedStore, useJobsStore } from '@/stores';
import type { SurfaceContext } from '@/surfaces';
import { openOverlay } from '@/surfaces';
import JobCard from './JobCard.vue';
import {
  canOpenTarget,
  dockPillLabel,
  isTerminalJob,
  jobOpenTarget,
  jobStateSeverity,
  jobTitle,
  jobToastContent,
} from './job-helpers';
import type { JobView } from './job-helpers';
import { useRouter } from 'vue-router';

// Job dock: collapsed pill (count + worst status) and expanded panel with up
// to 3 cards plus overflow. Terminal job toasts are emitted here (suppressed
// while the job card is visible in an expanded dock, one per job).

const jobs = useJobsStore();
const chat = useChatStore();
const guided = useGuidedStore();
const router = useRouter();
const toast = useToast();

const overflowMenu = ref<{ toggle: (event: Event) => void } | null>(null);

const pill = computed(() =>
  dockPillLabel({
    count: jobs.dockCount,
    worst: jobs.dockWorstStatus,
    overflowCount: jobs.dockOverflowCount,
  }),
);
const worstSeverity = computed(() => jobStateSeverity(jobs.dockWorstStatus));
const dockIds = computed(() => new Set(jobs.dockJobs.map((job) => job.id)));

const overflowJobs = computed<JobView[]>(() => {
  const dock = dockIds.value;
  const active = jobs.activeJobs.filter((job) => !dock.has(job.id));
  const completed = jobs.completedJobs.filter((job) => !dock.has(job.id));
  return [...active, ...completed].slice(0, 12);
});

function openTarget(target: ReturnType<typeof jobOpenTarget>, jobId?: string): void {
  if (target.type === 'none') return;
  if (target.type === 'guided') {
    if (jobId) guided.openJob(jobId);
    else guided.openDialog();
    return;
  }
  void router.push({ path: target.path, query: target.query });
}

const overflowItems = computed(() => {
  const items: Array<{
    label: string;
    command?: () => void;
    separator?: boolean;
  }> = overflowJobs.value.map((job) => ({
    label: `${jobTitle(job)} (${job.state})`,
    command: () => openTarget(jobOpenTarget(jobs.openJob(job)), job.id),
  }));
  const actionable = overflowJobs.value.some((job) => canOpenTarget(jobOpenTarget(jobs.openJob(job))));
  if (actionable) items.push({ separator: true, label: '' });
  items.push({ label: 'Open notifications', command: () => openNotifications() });
  return items;
});

function toggleOverflow(event: MouseEvent): void {
  overflowMenu.value?.toggle(event);
}

function onCollapsedChange(collapsed: boolean): void {
  if (collapsed === jobs.dockExpanded) jobs.toggleDock();
}

function openNotifications(): void {
  const ctx: SurfaceContext = { surfaceId: 'notifications' };
  const chatId = chat.activeChatId;
  if (chatId) ctx.chatId = chatId;
  openOverlay('notifications', ctx);
}

// --- Terminal toasts --------------------------------------------------------

watch(
  () => jobs.recentTerminals,
  (pending) => {
    if (pending.length === 0) return;
    for (const job of [...pending]) {
      if (jobs.shouldToast(job)) {
        const content = jobToastContent(job);
        const life = jobs.toastDurationMs(job);
        toast.add({
          id: `job-toast-${job.id}`,
          severity: content.severity,
          summary: content.summary,
          detail: content.detail,
          life: life ?? 0,
          closable: job.state === 'error',
          group: 'job',
        });
      }
      jobs.ackTerminal(job.id);
    }
  },
  { immediate: true },
);

// --- Deduped live announcements for terminal transitions ---------------------

const announcement = ref('');
const announced = new Set<string>();
let announceInitialized = false;

watch(
  () => jobs.jobs.map((job) => `${job.id}:${job.state}`),
  () => {
    for (const job of jobs.jobs) {
      if (!isTerminalJob(job)) continue;
      const key = `${job.id}:${job.state}`;
      if (announced.has(key)) continue;
      announced.add(key);
      if (!announceInitialized) continue;
      const content = jobToastContent(job);
      announcement.value = `${content.summary}: ${jobTitle(job)}`;
    }
    announceInitialized = true;
  },
  { immediate: true },
);
</script>

<template>
  <section class="job-dock" aria-label="Jobs">
    <div class="u-sr-only" role="status" aria-live="polite">{{ announcement }}</div>

    <Panel
      class="job-dock-panel"
      :header="`Jobs: ${pill}`"
      :toggleable="true"
      :collapsed="!jobs.dockExpanded"
      :toggle-button-props="{ ariaLabel: jobs.dockExpanded ? 'Collapse jobs dock' : `Open jobs dock: ${pill}` }"
      @update:collapsed="onCollapsedChange"
    >
      <template #toggleicon="{ collapsed }">
        <ChevronRightIcon v-if="collapsed" width="14" height="14" aria-hidden="true" />
        <ChevronDownIcon v-else width="14" height="14" aria-hidden="true" />
      </template>
      <template #header="{ collapsed }">
        <div v-if="collapsed" class="u-flex u-gap-2" style="align-items: center; min-width: 0">
          <span class="u-truncate">{{ pill }}</span>
          <Tag :value="jobs.dockWorstStatus === 'idle' ? 'Idle' : jobs.dockWorstStatus" :severity="worstSeverity" />
        </div>
        <div v-else class="u-flex u-gap-2" style="align-items: center; min-width: 0; flex-wrap: wrap">
          <strong class="u-truncate">Jobs</strong>
          <Tag :value="`${jobs.activeCount} active`" severity="info" />
          <Tag v-if="jobs.completedCount > 0" :value="`${jobs.completedCount} recent`" severity="secondary" />
        </div>
      </template>
      <template #icons>
        <Button v-if="jobs.dockExpanded" label="Notifications" size="small" text @click="openNotifications" />
      </template>

      <div v-if="jobs.dockJobs.length === 0" class="u-muted job-dock-empty">
        No active or recent jobs.
      </div>
      <div v-else class="u-col u-gap-2 job-dock-cards">
        <JobCard v-for="job in jobs.dockJobs" :key="job.id" :job="job" />
      </div>

      <div v-if="jobs.dockOverflowCount > 0" class="u-flex u-gap-1" style="align-items: center">
        <Button
          :label="`+${jobs.dockOverflowCount} more`"
          size="small"
          text
          aria-haspopup="true"
          @click="toggleOverflow"
        />
        <Menu ref="overflowMenu" :model="overflowItems" popup append-to="body" />
      </div>
    </Panel>
  </section>
</template>

<style scoped>
.job-dock {
  min-width: 0;
  position: relative;
}
.job-dock-empty {
  padding: 0.5rem 0.25rem;
  font-size: 0.82rem;
}
.job-dock-cards {
  min-height: 0;
}
</style>
