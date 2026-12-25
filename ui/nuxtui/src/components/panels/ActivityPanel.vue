<script setup lang="ts">
// Activity surface body (chat.activity panel, global dialog, popout): Active
// list (running/queued jobs + queued chat actions across owners) and Completed
// list (cap 50 from the jobs store, newest first) with filters, clear, media
// thumbnails, Open routing, and ownership-gated Cancel. Host-agnostic: no page
// chrome, no internal scroll (the host scrolls), no fabricated progress or
// queue positions.
import { computed, onBeforeUnmount, onMounted, reactive, ref, useId } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import { formatTimestamp } from '@/components/chat/helpers';
import {
  ACTIVITY_FILTER_TABS,
  activityElapsedLabel,
  activityKindLabel,
  activityPhaseLabel,
  activityStagesLabel,
  activityPriorityLabel,
  activityRetryLabel,
  activityStatusColor,
  activityStatusLabel,
  activityTargetLabel,
  cleanText,
  filterCompletedByTab,
  isImageJob,
  jobChatId,
  jobThumbnailImageId,
  visibleChatIdsForRoute,
} from '@/components/activity/activity-helpers';
import type {
  ActivityFilterTab,
  ActivityJobDoc,
  ActivityStatusColor,
} from '@/components/activity/activity-helpers';
import { useTargetNames } from '@/composables/use-target-names';
import { icons } from '@/design/icons';
import { activityOwnership, jobActivityOpenTarget } from '@/stores/jobs-core';
import type {
  ActivityActiveItem,
  ActivityOwnership,
  JobActivityOpenTarget,
} from '@/stores/jobs-core';
import { errorMessage } from '@/shared/errors';
import { closeOverlay } from '@/surfaces/overlay';
import { useChatStore, useGuidedStore, useJobsStore, useMediaStore } from '@/stores';
import { formatUiErrorMeta } from '@/stores/helpers';
import type { UiErrorMeta } from '@/stores/helpers';
import type { SurfaceContext } from '@/surfaces/types';

const GUIDED_UNSTARTED_REASON = 'The guided job has not started yet';
const OWNED_HINT = 'Stop in the composer';

const props = defineProps<{ context?: SurfaceContext }>();

const jobs = useJobsStore();
const uid = useId();
const chat = useChatStore();
const media = useMediaStore();
const guided = useGuidedStore();
const route = useRoute();
const router = useRouter();

// --- Injected clock (1s tick; tests drive with fake timers/system time) ----

const nowMs = ref(Date.now());
let clockTimer: ReturnType<typeof setInterval> | null = null;

onMounted(() => {
  clockTimer = setInterval(() => {
    nowMs.value = Date.now();
  }, 1000);
});

onBeforeUnmount(() => {
  if (clockTimer !== null) {
    clearInterval(clockTimer);
    clockTimer = null;
  }
});

// --- Store projections ------------------------------------------------------

const activeItems = computed<ActivityActiveItem[]>(() => jobs.activeItems ?? []);
const completedJobs = computed<ActivityJobDoc[]>(() => jobs.completedJobs ?? []);
const jobsError = computed(() => jobs.lastError ?? null);
const jobsErrorMeta = computed(() => formatUiErrorMeta(jobsError.value));
const hasCompleted = computed(() => completedJobs.value.length > 0);
const visibleChatIds = computed(() =>
  visibleChatIdsForRoute({ routeName: route.name, activeChatId: chat.activeChatId }),
);

const completedFilter = ref<ActivityFilterTab>('all');
const filteredCompletedJobs = computed(() =>
  filterCompletedByTab(completedJobs.value, completedFilter.value),
);

function setFilter(tab: ActivityFilterTab): void {
  completedFilter.value = tab;
}

function clearCompletedList(): void {
  if (!hasCompleted.value) return;
  jobs.clearCompleted();
}

// --- Open targets / routing -------------------------------------------------

function resolveOpenTarget(item: ActivityActiveItem | ActivityJobDoc): JobActivityOpenTarget {
  const direct = jobActivityOpenTarget(item);
  if (direct) return direct;
  const fallbackChatId = props.context?.chatId;
  if (typeof fallbackChatId === 'string' && fallbackChatId.length > 0) {
    return jobActivityOpenTarget(item, { chatId: fallbackChatId });
  }
  return null;
}

async function openTarget(target: JobActivityOpenTarget): Promise<void> {
  if (!target) return;
  if (target.type === 'guided') {
    if (!target.jobId) return;
    guidedOpenError.value = null;
    const result = await guided.openGuidedJob(target.jobId);
    if (!result.ok) {
      guidedOpenError.value = result.reason ?? 'Unable to open the guided result.';
      return;
    }
    closeOverlay();
    return;
  }
  try {
    if (target.type === 'chat') {
      const query: Record<string, string> = {};
      if (target.row) query.row = target.row;
      if (target.turnId) query.turn = target.turnId;
      await router.push({ path: `/chat/${encodeURIComponent(target.chatId)}`, query });
      closeOverlay();
      return;
    }
    if (target.type === 'entity') {
      const segment = target.entityKind === 'universe' ? 'universes' : 'characters';
      await router.push(`/library/${segment}/${encodeURIComponent(target.entityId)}`);
      closeOverlay();
    }
  } catch {
    // Failed/aborted navigation leaves the Activity surface (and overlay) in place.
  }
}

function openTargetDisabled(target: JobActivityOpenTarget): boolean {
  return target !== null && target.type === 'guided' && !target.jobId;
}

const guidedOpenError = ref<string | null>(null);

// --- Cancel (ownership-gated) ----------------------------------------------

const cancellingKeys = reactive<Record<string, true>>({});
const cancelErrors = reactive<Record<string, string>>({});

async function cancelItem(item: ActivityActiveItem): Promise<void> {
  const key = item.key;
  if (cancellingKeys[key]) return;
  cancellingKeys[key] = true;
  delete cancelErrors[key];
  try {
    const result = await jobs.cancelActivityItem(item);
    if (!result || result.ok !== true) {
      cancelErrors[key] =
        result?.reason ??
        result?.error?.message ??
        jobs.lastError?.message ??
        'Cancel failed';
    }
  } catch (err) {
    cancelErrors[key] = errorMessage(err, 'Cancel failed');
  } finally {
    delete cancellingKeys[key];
  }
}

// --- Active row view-models -------------------------------------------------

interface ActiveRowVM {
  item: ActivityActiveItem;
  key: string;
  title: string;
  targetLabel: string;
  statusLabel: string;
  statusColor: ActivityStatusColor;
  phaseLabel: string | null;
  stagesLabel: string | null;
  priorityLabel: string | null;
  elapsedLabel: string;
  attemptLabel: string | null;
  retryLabel: string | null;
  errorSummary: string | null;
  jobErrorMeta: UiErrorMeta | null;
  openTarget: JobActivityOpenTarget;
  ownership: ActivityOwnership;
  cancelling: boolean;
  cancelError: string;
}

function jobOfItem(item: ActivityActiveItem): ActivityJobDoc | null {
  return item.source === 'job' ? item.job : null;
}

const activeRows = computed<ActiveRowVM[]>(() => {
  const visible = visibleChatIds.value;
  return activeItems.value.map((item) => {
    const job = jobOfItem(item);
    const retry = activityRetryLabel(item, nowMs.value);
    return {
      item,
      key: item.key,
      title: activityKindLabel(item),
      targetLabel: activityTargetLabel(item, targetNames),
      statusLabel: activityStatusLabel(item),
      statusColor: activityStatusColor(item),
      phaseLabel: activityPhaseLabel(item),
      stagesLabel: activityStagesLabel(item),
      priorityLabel: activityPriorityLabel(item),
      elapsedLabel: activityElapsedLabel(item, nowMs.value),
      attemptLabel: retry.attemptLabel,
      retryLabel: retry.retryLabel,
      errorSummary: retry.errorSummary,
      jobErrorMeta: formatUiErrorMeta({
        message: job?.error,
        code: job?.code,
        requestId: job?.request_id,
      }),
      openTarget: resolveOpenTarget(item),
      ownership: activityOwnership(item, { visibleChatIds: visible }),
      cancelling: cancellingKeys[item.key] === true,
      cancelError: cancelErrors[item.key] ?? '',
    };
  });
});

// --- Completed row view-models + thumbnails --------------------------------

const targetNames = useTargetNames();
const brokenThumbs = reactive(new Set<string>());

function markThumbError(key: string): void {
  brokenThumbs.add(key);
}

interface ThumbnailVM {
  src: string;
  alt: string;
  chatId: string;
  imageId: string;
}

interface CompletedRowVM {
  job: ActivityJobDoc;
  key: string;
  title: string;
  targetLabel: string;
  statusLabel: string;
  statusColor: ActivityStatusColor;
  elapsedLabel: string;
  errorMeta: UiErrorMeta | null;
  finishedLabel: string;
  openTarget: JobActivityOpenTarget;
  isImageJob: boolean;
  thumbnail: ThumbnailVM | null;
  inLightbox: boolean;
}

function thumbnailFor(job: ActivityJobDoc, imageId: string | null, key: string): ThumbnailVM | null {
  if (!imageId) return null;
  const activeChatId = cleanText(chat.activeChatId);
  if (!activeChatId) return null;
  if (jobChatId(job) !== activeChatId) return null;
  if (brokenThumbs.has(key)) return null;
  const images = Array.isArray(chat.images) ? chat.images : [];
  const image = images.find((candidate) => candidate && candidate.id === imageId);
  if (!image) return null;
  const src = chat.imageUrl(image, activeChatId);
  if (typeof src !== 'string' || src.length === 0) return null;
  const prompt = cleanText(image.prompt);
  return {
    src,
    alt: prompt ?? 'Generated picture',
    chatId: activeChatId,
    imageId,
  };
}

function isLightboxTarget(chatId: string, imageId: string): boolean {
  const target = media.lightbox ?? null;
  return target !== null && target.chatId === chatId && target.imageId === imageId;
}

const completedRows = computed<CompletedRowVM[]>(() =>
  filteredCompletedJobs.value.map((job) => {
    const key = `job:${job.id}`;
    const imageId = jobThumbnailImageId(job);
    const thumbnail = thumbnailFor(job, imageId, key);
    return {
      job,
      key,
      title: activityKindLabel(job),
      targetLabel: activityTargetLabel(job, targetNames),
      statusLabel: activityStatusLabel(job),
      statusColor: activityStatusColor(job),
      elapsedLabel: activityElapsedLabel(job, nowMs.value),
      errorMeta: formatUiErrorMeta({
        message: job.error,
        code: job.code,
        requestId: job.request_id,
      }),
      finishedLabel: formatTimestamp(job.finished_at ?? job.updated_at ?? job.localUpdatedAt),
      openTarget: resolveOpenTarget(job),
      isImageJob: isImageJob(job),
      thumbnail,
      inLightbox: thumbnail ? isLightboxTarget(thumbnail.chatId, thumbnail.imageId) : false,
    };
  }),
);
</script>

<template>
  <div data-activity-panel class="flex min-w-0 flex-col gap-4 p-3">
    <UAlert
      v-if="jobsErrorMeta"
      data-activity-error
      color="error"
      variant="subtle"
      :title="jobsErrorMeta.message"
      :description="jobsErrorMeta.meta || undefined"
      role="alert"
    />

    <UAlert
      v-if="guidedOpenError"
      data-activity-guided-open-error
      color="error"
      variant="subtle"
      :title="guidedOpenError"
      role="alert"
    />

    <section
      data-activity-active
      aria-labelledby="activity-active-heading"
      class="flex min-w-0 flex-col gap-2"
    >
      <div class="flex items-center justify-between gap-2">
        <h3 id="activity-active-heading" class="text-sm font-semibold text-highlighted">Active</h3>
      </div>

      <p v-if="activeRows.length === 0" class="text-meta text-muted" data-activity-active-empty>
        No active jobs
      </p>

      <ul v-else class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] items-start gap-2">
        <li
          v-for="(row, rowIndex) in activeRows"
          :key="row.key"
          class="min-w-0"
        >
          <UCard
          :data-activity-item="row.key"
          :ui="{ body: 'flex min-w-0 flex-col gap-2 p-2 sm:p-2' }"
          class="min-w-0"
        >
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div class="flex min-w-0 flex-wrap items-center gap-2">
              <span class="text-sm font-medium text-highlighted" data-activity-title>
                {{ row.title }}
              </span>
              <UBadge
                :label="row.statusLabel"
                :color="row.statusColor"
                variant="subtle"
                size="sm"
                data-activity-status
              />
              <span v-if="row.stagesLabel" class="text-meta text-muted" data-activity-stages>
                {{ row.stagesLabel }}
              </span>
              <span v-if="row.phaseLabel" class="text-meta text-muted" data-activity-phase>
                {{ row.phaseLabel }}
              </span>
              <span v-if="row.priorityLabel" class="text-meta text-muted" data-activity-priority>
                {{ row.priorityLabel }}
              </span>
            </div>
            <span class="text-meta tabular-nums text-muted" data-activity-elapsed>
              {{ row.elapsedLabel }}
            </span>
          </div>

          <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-meta text-muted">
            <span data-activity-target>{{ row.targetLabel }}</span>
            <span v-if="row.attemptLabel" data-activity-attempt>{{ row.attemptLabel }}</span>
            <span v-if="row.retryLabel" data-activity-retry>{{ row.retryLabel }}</span>
          </div>

          <p
            v-if="row.errorSummary"
            class="text-meta text-error"
            data-activity-attempt-error
          >
            {{ row.errorSummary }}
          </p>

          <div
            v-if="row.jobErrorMeta"
            class="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta"
            data-activity-job-details
          >
            <span v-if="row.jobErrorMeta.message" class="text-error" data-activity-job-error>
              {{ row.jobErrorMeta.message }}
            </span>
            <span v-if="row.jobErrorMeta.meta" class="text-muted" data-activity-job-meta>
              {{ row.jobErrorMeta.meta }}
            </span>
          </div>

          <p
            v-if="row.ownership === 'owned'"
            class="text-meta text-muted"
            data-activity-owned-hint
          >
            {{ OWNED_HINT }}
          </p>

          <div class="flex flex-wrap items-center gap-2">
            <template v-if="row.openTarget">
              <UButton
                data-activity-open
                label="Open"
                size="xs"
                color="neutral"
                variant="outline"
                class="touch-target"
                :disabled="openTargetDisabled(row.openTarget)"
                :aria-describedby="
                  row.openTarget.type === 'guided' && !row.openTarget.jobId
                    ? `${uid}-guided-active-${rowIndex}`
                    : undefined
                "
                @click="openTarget(row.openTarget)"
              />
              <span
                v-if="row.openTarget.type === 'guided' && !row.openTarget.jobId"
                :id="`${uid}-guided-active-${rowIndex}`"
                class="text-meta text-muted"
                data-activity-guided-reason
              >
                {{ GUIDED_UNSTARTED_REASON }}
              </span>
            </template>
            <UButton
              v-if="row.ownership === 'cancellable'"
              data-activity-cancel
              label="Cancel"
              size="xs"
              color="error"
              variant="outline"
              class="touch-target"
              :loading="row.cancelling"
              :disabled="row.cancelling"
              @click="cancelItem(row.item)"
            />
          </div>

          <p
            v-if="row.cancelError"
            class="text-meta text-error"
            role="alert"
            data-activity-cancel-error
          >
            {{ row.cancelError }}
          </p>
          </UCard>
        </li>
      </ul>
    </section>

    <section
      data-activity-completed
      aria-labelledby="activity-completed-heading"
      class="flex min-w-0 flex-col gap-2"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 id="activity-completed-heading" class="text-sm font-semibold text-highlighted">
          Completed
        </h3>
        <UButton
          data-activity-clear
          label="Clear completed"
          size="xs"
          color="neutral"
          variant="ghost"
          class="touch-target"
          :disabled="!hasCompleted"
          @click="clearCompletedList"
        />
      </div>

      <div class="flex flex-wrap items-center gap-1" role="group" aria-label="Filter completed jobs">
        <UButton
          v-for="tab in ACTIVITY_FILTER_TABS"
          :key="tab.value"
          :data-activity-filter="tab.value"
          :label="tab.label"
          size="xs"
          color="neutral"
          :variant="completedFilter === tab.value ? 'soft' : 'ghost'"
          :aria-pressed="completedFilter === tab.value ? 'true' : 'false'"
          class="touch-target"
          @click="setFilter(tab.value)"
        />
      </div>

      <p
        v-if="completedRows.length === 0"
        class="text-meta text-muted"
        data-activity-completed-empty
      >
        {{ hasCompleted ? 'No completed jobs match this filter' : 'No completed jobs' }}
      </p>

      <ul v-else class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] items-start gap-2">
        <li
          v-for="(row, rowIndex) in completedRows"
          :key="row.key"
          class="min-w-0"
        >
          <UCard
          :data-activity-item="row.key"
          :ui="{ body: 'flex min-w-0 flex-col gap-2 p-2 sm:p-2' }"
          class="min-w-0"
        >
          <div class="flex items-start justify-between gap-2">
            <div class="flex min-w-0 items-center gap-2">
              <template v-if="row.thumbnail">
                <img
                  data-activity-thumb
                  :src="row.thumbnail.src"
                  :alt="row.thumbnail.alt"
                  class="size-10 shrink-0 rounded-md object-cover"
                  :class="row.inLightbox ? 'ring-2 ring-primary' : ''"
                  @error="markThumbError(row.key)"
                />
              </template>
              <span
                v-else-if="row.isImageJob"
                data-activity-thumb
                class="flex size-10 shrink-0 items-center justify-center rounded-md border border-default bg-elevated"
                role="img"
                aria-label="Image thumbnail unavailable"
              >
                <UIcon :name="icons.eye" class="size-4 text-muted" aria-hidden="true" />
              </span>

              <div class="flex min-w-0 flex-col">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="text-sm font-medium text-highlighted" data-activity-title>
                    {{ row.title }}
                  </span>
                  <UBadge
                    :label="row.statusLabel"
                    :color="row.statusColor"
                    variant="subtle"
                    size="sm"
                    data-activity-status
                  />
                </div>
                <span class="truncate text-meta text-muted" :title="row.targetLabel" data-activity-target>{{ row.targetLabel }}</span>
              </div>
            </div>
            <div class="flex shrink-0 flex-col items-end gap-1 text-meta text-muted">
              <span class="tabular-nums" data-activity-elapsed>{{ row.elapsedLabel }}</span>
              <span v-if="row.finishedLabel" data-activity-finished>{{ row.finishedLabel }}</span>
            </div>
          </div>

          <div
            v-if="row.errorMeta"
            class="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta"
            data-activity-job-details
          >
            <span v-if="row.errorMeta.message" class="text-error" data-activity-job-error>
              {{ row.errorMeta.message }}
            </span>
            <span v-if="row.errorMeta.meta" class="text-muted" data-activity-job-meta>
              {{ row.errorMeta.meta }}
            </span>
          </div>

          <div v-if="row.openTarget" class="flex flex-wrap items-center gap-2">
            <UButton
              data-activity-open
              label="Open"
              size="xs"
              color="neutral"
              variant="outline"
              class="touch-target"
              :disabled="openTargetDisabled(row.openTarget)"
              :aria-describedby="
                row.openTarget.type === 'guided' && !row.openTarget.jobId
                  ? `${uid}-guided-completed-${rowIndex}`
                  : undefined
              "
              @click="openTarget(row.openTarget)"
            />
            <span
              v-if="row.openTarget.type === 'guided' && !row.openTarget.jobId"
              :id="`${uid}-guided-completed-${rowIndex}`"
              class="text-meta text-muted"
              data-activity-guided-reason
            >
              {{ GUIDED_UNSTARTED_REASON }}
            </span>
          </div>
          </UCard>
        </li>
      </ul>
    </section>
  </div>
</template>
