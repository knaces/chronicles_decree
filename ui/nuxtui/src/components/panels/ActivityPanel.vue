<script setup lang="ts">
// Activity surface body (chat.activity panel, dialog, popout, Activity page).
// With a chat in its context it lists that chat's work only, else everybody's:
// an Active list (running/queued jobs + queued chat actions) and a Completed
// list (cap 50, newest first) with filters, clear, media
// thumbnails, Open routing, and ownership-gated Cancel. Host-agnostic: no page
// chrome, no internal scroll (the host scrolls), no fabricated progress or
// queue positions.
import { computed, onBeforeUnmount, onMounted, reactive, ref, useId, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useChatRoute } from '@/app/chat-route';
import { useOpenInApp } from '@/app/open-in-app';
import PanelEmpty from '@/components/panels/PanelEmpty.vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UTabs from '@nuxt/ui/components/Tabs.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import { formatTimestamp } from '@/components/chat/helpers';
import {
  ACTIVITY_FILTER_TABS,
  CHAT_ACTIVITY_FILTER_TABS,
  activityElapsedLabel,
  activityKindLabel,
  activityOpeningWords,
  activityStagesLabel,
  activityStageLines,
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
  ActivityLive,
  ActivityStageLine,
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
import { isTextJobKind } from '@/shared/jobs';
import {
  useChatStore,
  useChatsStore,
  useCollectionsStore,
  useGuidedStore,
  useJobsStore,
  useMediaStore,
} from '@/stores';
import { formatUiErrorMeta } from '@/stores/helpers';
import type { UiErrorMeta } from '@/stores/helpers';
import type { SurfaceContext } from '@/surfaces/types';

const GUIDED_UNSTARTED_REASON = 'The guided job has not started yet';
const OWNED_HINT = 'Stop in the composer';
/** A shorter wait is ordinary, so other work is not named as its reason. */
const HELD_AFTER_MS = 3000;

const props = defineProps<{ context?: SurfaceContext }>();

const jobs = useJobsStore();
const uid = useId();
const chat = useChatStore();
const media = useMediaStore();
const guided = useGuidedStore();
const { shownRouteName } = useChatRoute();
const router = useRouter();
const openInApp = useOpenInApp();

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

/** The chat whose work is listed; null lists all work. */
const scope = computed(() => cleanText(props.context?.chatId));
const inScope = (item: ActivityActiveItem) => scope.value === null || item.chatId === scope.value;

const activeItems = computed<ActivityActiveItem[]>(() => jobs.activeItems.filter(inScope));
const completedJobs = computed<ActivityJobDoc[]>(() => jobs.completedIn(scope.value));
const jobsError = computed(() => jobs.lastError ?? null);
const jobsErrorMeta = computed(() => formatUiErrorMeta(jobsError.value));
const hasCompleted = computed(() => completedJobs.value.length > 0);
const visibleChatIds = computed(() =>
  visibleChatIdsForRoute({ routeName: shownRouteName.value, activeChatId: chat.activeChatId }),
);

const filters = computed(() => [
  ...(scope.value === null ? ACTIVITY_FILTER_TABS : CHAT_ACTIVITY_FILTER_TABS),
]);
const completedFilter = ref<ActivityFilterTab>('all');
const filteredCompletedJobs = computed(() =>
  filterCompletedByTab(completedJobs.value, completedFilter.value),
);

function setFilter(tab: ActivityFilterTab): void {
  completedFilter.value = tab;
}

function clearCompletedList(): void {
  if (!hasCompleted.value) return;
  jobs.clearCompleted(scope.value);
}

// --- Open targets / routing -------------------------------------------------

function resolveOpenTarget(item: ActivityActiveItem | ActivityJobDoc): JobActivityOpenTarget {
  return jobActivityOpenTarget(item, { chatId: scope.value });
}

async function openTarget(target: JobActivityOpenTarget): Promise<void> {
  if (!target) return;
  if (target.type === 'guided') {
    if (!target.jobId) return;
    guidedOpenError.value = null;
    // Its record opens first, so the draft can be added to it from here.
    const path = guided.recordPathOf(target.jobId);
    if (path !== null && router.currentRoute.value.path !== path) {
      const failure = await router.push(path).catch((error: unknown) => error);
      if (failure) return;
    }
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
      await openInApp({ path: `/chat/${encodeURIComponent(target.chatId)}`, query });
      closeOverlay();
      return;
    }
    if (target.type === 'entity') {
      const segment = target.entityKind === 'universe' ? 'universes' : 'characters';
      await openInApp(`/library/${segment}/${encodeURIComponent(target.entityId)}`);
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
  stages: ActivityStageLine[];
  waiting: string;
  stagesLabel: string | null;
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

/** Live text of the open chat; replies of other chats show their job state only. */
const liveByJob = computed(() => new Map(chat.liveDocs.map((doc) => [doc.jobId, doc])));

function waitingText(item: ActivityActiveItem, live: ActivityLive | undefined): string {
  const job = jobOfItem(item);
  if (job?.state !== 'running') return 'Waits for its turn';
  if (live?.throttled || job.throttled) return 'The provider asked to wait';
  if (live && live.stages.length === 0) return 'Waiting for the provider to answer';
  return '';
}

function speakerName(stage: ActivityStageLine): string {
  const member = chat.party?.members.find((entry) => entry.id === stage.memberId);
  return member?.name ?? (stage.author || 'Reply');
}

const STAGE_ICON: Record<ActivityStageLine['tone'], string> = {
  waiting: icons.clock,
  writing: icons.pencil,
  done: icons.check,
  failed: icons.warning,
};

const activeRows = computed<ActiveRowVM[]>(() => {
  const visible = visibleChatIds.value;
  return activeItems.value.map((item) => {
    const job = jobOfItem(item);
    const live = job ? liveByJob.value.get(job.id) : undefined;
    const retry = activityRetryLabel(item, nowMs.value);
    return {
      item,
      key: item.key,
      title: activityKindLabel(item),
      targetLabel: activityTargetLabel(item, targetNames),
      statusLabel: activityStatusLabel(item),
      statusColor: activityStatusColor(item),
      stages: activityStageLines(live),
      waiting: waitingText(item, live),
      stagesLabel: activityStagesLabel(item),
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

// --- What the chat's reply waits for ---------------------------------------

/** A reply was asked for and nothing runs for it yet. */
const replyPending = computed(
  () =>
    scope.value !== null &&
    scope.value === chat.activeChatId &&
    chat.isGenerating &&
    !activeItems.value.some((item) => isTextJobKind(item.kind)),
);
const chatWaits = computed(
  () =>
    scope.value !== null &&
    !activeItems.value.some((item) => item.state === 'running') &&
    (replyPending.value || activeItems.value.length > 0),
);
const waitsSince = ref(0);
watch(
  chatWaits,
  (waits) => {
    waitsSince.value = waits ? Date.now() : 0;
  },
  { immediate: true },
);

/** Running work of other chats, guided add and the library. */
const otherWork = computed(() =>
  scope.value === null
    ? []
    : jobs.activeItems.filter((item) => !inScope(item) && item.state === 'running'),
);
const heldBy = computed(() =>
  chatWaits.value && nowMs.value - waitsSince.value >= HELD_AFTER_MS
    ? otherWork.value
        .map((item) => `${activityKindLabel(item)} (${activityTargetLabel(item, targetNames)})`)
        .join(', ')
    : '',
);
const showAllLink = computed(() => scope.value !== null && shownRouteName.value !== 'popout');

// --- Completed row view-models + thumbnails --------------------------------

const targetNames = useTargetNames();
// The list of everything names records that no page may have loaded yet.
onMounted(() => {
  if (scope.value !== null) return;
  const collections = useCollectionsStore();
  void collections.ensureLoaded('universes');
  void collections.ensureLoaded('characters');
  const chats = useChatsStore();
  if (chats.chats.length === 0) void chats.refresh();
});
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
  openingWords: string;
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
  if (image?.status !== 'ready') return null;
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
      openingWords: activityOpeningWords(job),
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
        <h3 id="activity-active-heading" class="text-sm font-semibold text-highlighted">Now</h3>
        <UButton
          v-if="showAllLink"
          data-activity-all
          to="/activity"
          :label="otherWork.length > 0 ? `All activity (${otherWork.length} running)` : 'All activity'"
          title="Work of other chats, guided add and the library"
          size="xs"
          color="neutral"
          variant="ghost"
          class="touch-target"
          @click="closeOverlay()"
        />
      </div>

      <p v-if="replyPending" class="m-0 text-sm text-toned" role="status" data-activity-pending>
        Waiting for the provider to answer
      </p>
      <p v-if="heldBy" class="m-0 text-meta text-muted" data-activity-held>
        Other work is running and may have to finish first: {{ heldBy }}
      </p>

      <PanelEmpty
        v-if="activeRows.length === 0 && !replyPending"
        data-activity-active-empty
        :icon="icons.activity"
        title="Nothing is running"
        :text="
          scope === null
            ? 'Replies, pictures, guided add and library work show up here while they run.'
            : 'While a reply is written you see here who is thinking or writing, how far they are, and any wait or retry. Pictures of this chat show up too.'
        "
      />

      <ul v-else-if="activeRows.length > 0" class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] items-start gap-2">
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

          <p v-if="row.waiting" class="m-0 text-meta text-toned" data-activity-waiting>
            {{ row.waiting }}
          </p>
          <ul
            v-if="row.stages.length > 0"
            class="m-0 flex list-none flex-col gap-1 p-0"
            data-activity-live-stages
          >
            <li
              v-for="stage in row.stages"
              :key="stage.id"
              class="flex min-w-0 items-baseline gap-2 text-meta"
              :data-activity-stage="stage.tone"
            >
              <UIcon
                :name="STAGE_ICON[stage.tone]"
                class="size-3.5 shrink-0 self-center"
                :class="{
                  'text-dimmed': stage.tone === 'waiting',
                  'animate-pulse text-info motion-reduce:animate-none': stage.tone === 'writing',
                  'text-success': stage.tone === 'done',
                  'text-error': stage.tone === 'failed',
                }"
              />
              <span class="min-w-0 truncate font-medium text-highlighted">{{ speakerName(stage) }}</span>
              <span class="min-w-0 tabular-nums text-muted">{{ stage.label }}</span>
            </li>
          </ul>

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
          Finished
        </h3>
        <UButton
          data-activity-clear
          label="Clear"
          size="xs"
          color="neutral"
          variant="ghost"
          class="touch-target"
          :disabled="!hasCompleted"
          @click="clearCompletedList"
        />
      </div>

      <UTabs
        v-if="hasCompleted"
        data-activity-filter
        :items="filters"
        :model-value="completedFilter"
        :content="false"
        size="xs"
        color="neutral"
        variant="pill"
        aria-label="Filter finished work"
        class="max-w-full self-start"
        :ui="{ list: 'flex-wrap' }"
        @update:model-value="setFilter($event as ActivityFilterTab)"
      />

      <p
        v-if="completedRows.length === 0"
        class="text-meta text-muted"
        data-activity-completed-empty
      >
        {{ hasCompleted ? 'Nothing of this kind' : 'Nothing finished yet' }}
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

          <p
            v-if="row.openingWords"
            class="m-0 line-clamp-2 text-meta text-toned"
            data-activity-opening
          >
            {{ row.openingWords }}
          </p>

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
