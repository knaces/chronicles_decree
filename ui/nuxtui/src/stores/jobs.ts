import { defineStore } from 'pinia';
import { computed, reactive, ref, watch } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { sync } from '@/sync';
import type { JobDoc, RecordDoc } from '@/sync';
import type { ActionOwner, ActionResponse } from '../contracts/wire.generated';
import {
  COMPLETED_CAP,
  DOCK_CAP,
  dockWorstStatus as dockWorstStatusOf,
  groupNotifications,
  isTerminalTransition,
  jobLocation,
  selectActiveActivity,
  selectActiveJobs,
  selectCompletedJobs,
  selectDockJobs,
  selectQueuedActions,
  selectQueuedJobs,
  shouldToast as shouldToastPure,
  shouldToastTerminal as shouldToastTerminalPure,
  toastDurationMs as toastDurationMsPure,
} from './jobs-core';
import type {
  ActivityActiveItem,
  DockWorstStatus,
  JobLocation,
  NotificationFilter,
  QueuedActionRow,
} from './jobs-core';
import { toUiError } from './helpers';
import type { ActionResult, JobState, UiError } from './types';
import { DEDUPE_CAP, markBounded } from '@/shared/dedupe';

// Jobs store: mirrors Dexie job records + chat_actions record mirrors, derives
// active/completed/dock lists and the Activity active list (jobs + queued
// actions), tracks terminal transitions for toasts, and routes cancel actions
// by owner.

export interface CancelableJob {
  id: string;
  kind: string;
  owner?: ActionOwner | null;
  chat_id?: string | null;
  chatId?: string | null;
  action_id?: string | null;
}

interface CancelRouteTarget {
  actionId?: string;
  chatId: string | null;
  ownerKind: string;
  ownerId: string;
  kind: string;
  reason: string;
}

export const useJobsStore = defineStore('jobs', () => {
  const lastError = ref<UiError | null>(null);
  const initialized = ref(false);
  const dockExpanded = ref(false);
  const notificationFilter = ref<NotificationFilter>('all');

  /** Local session sets (never persisted). */
  const clearedCompletedIds = reactive(new Set<string>());
  const dismissedJobIds = reactive(new Set<string>());
  const acknowledgedIds = reactive(new Set<string>());
  const toastSuppressedJobIds = reactive(new Set<string>());
  /** Queue of terminal transitions awaiting the shell/JobDock toast host. */
  const recentTerminals = ref<JobDoc[]>([]);

  const jobDocs = useObservable(sync.observeJobs(), {
    initialValue: [] as JobDoc[],
    onError: (err: unknown) => {
      lastError.value = toUiError(err);
    },
  });

  /** Loaded chat action records (`chat_actions`: record id = chatId, data = ActionResponse[]). */
  const actionRecords = useObservable(sync.observeRecords<ActionResponse[]>('chat_actions'), {
    initialValue: [] as RecordDoc<ActionResponse[]>[],
    onError: (err: unknown) => {
      lastError.value = toUiError(err);
    },
  });

  const jobs = computed<JobDoc[]>(() => jobDocs.value ?? []);

  const activeJobs = computed(() => selectActiveJobs(jobDocs.value ?? []));
  const queuedJobs = computed(() => selectQueuedJobs(jobDocs.value ?? []));
  /** Active (queued/running) non-cancel actions from chat_actions mirrors, sorted createdAt/seq. */
  const queuedActions = computed<QueuedActionRow[]>(() =>
    selectQueuedActions(actionRecords.value ?? []),
  );
  /** Activity Active list: running jobs, queued jobs, then queued action rows. */
  const activeItems = computed<ActivityActiveItem[]>(() =>
    selectActiveActivity(jobDocs.value ?? [], queuedActions.value),
  );

  const hiddenIds = computed<Set<string>>(() => {
    const set = new Set<string>();
    for (const id of clearedCompletedIds) set.add(id);
    for (const id of dismissedJobIds) set.add(id);
    return set;
  });

  /** Terminal jobs newest first (cap 50), excluding cleared/dismissed. */
  const completedJobs = computed<JobDoc[]>(() =>
    selectCompletedJobs(jobDocs.value ?? [], COMPLETED_CAP, hiddenIds.value),
  );

  /** Dock cards: up to 3, active first then recent terminal (cleared/dismissed hidden). */
  const dockJobs = computed<JobDoc[]>(() =>
    selectDockJobs(jobDocs.value ?? [], { excludeIds: hiddenIds.value, cap: DOCK_CAP }),
  );
  const dockWorstStatus = computed<DockWorstStatus>(() => dockWorstStatusOf(dockJobs.value));
  const dockCount = computed<number>(() => dockJobs.value.length);
  /** Visible jobs beyond the 3 dock cards (overflow indicator). */
  const dockOverflowCount = computed<number>(() => {
    const docs = jobDocs.value ?? [];
    const visibleActive = docs.filter(
      (job) =>
        (job.state === 'queued' || job.state === 'running') && !hiddenIds.value.has(job.id),
    ).length;
    const visibleTerminal = selectCompletedJobs(docs, Number.MAX_SAFE_INTEGER, hiddenIds.value).length;
    return Math.max(0, visibleActive + visibleTerminal - DOCK_CAP);
  });

  /** Notification panel groups (Active/Completed, filter, cap 50). */
  const notifications = computed(() =>
    groupNotifications(jobDocs.value ?? [], {
      filter: notificationFilter.value,
      clearedIds: clearedCompletedIds,
      dismissedIds: dismissedJobIds,
      cap: COMPLETED_CAP,
    }),
  );

  /** Queued actions count as active queue work alongside live job docs. */
  const activeCount = computed(() => activeItems.value.length);
  const completedCount = computed(() => completedJobs.value.length);

  // --- Terminal transition detection ----------------------------------------

  const lastSeenStates = new Map<string, JobState>();
  const knownJobIds = new Set<string>();

  /** Job disappeared from the mirror: drop its bounded session dedupe entries. */
  function pruneJobDedupe(jobId: string): void {
    clearedCompletedIds.delete(jobId);
    dismissedJobIds.delete(jobId);
    acknowledgedIds.delete(jobId);
    toastSuppressedJobIds.delete(jobId);
    if (recentTerminals.value.some((entry) => entry.id === jobId)) {
      recentTerminals.value = recentTerminals.value.filter((entry) => entry.id !== jobId);
    }
  }

  watch(
    jobDocs,
    (list) => {
      const docs = list ?? [];
      const present = new Set<string>();
      for (const job of docs) {
        present.add(job.id);
        const prev = lastSeenStates.get(job.id);
        if (isTerminalTransition(prev, job)) {
          if (
            !acknowledgedIds.has(job.id) &&
            !dismissedJobIds.has(job.id) &&
            !recentTerminals.value.some((entry) => entry.id === job.id)
          ) {
            const next = [...recentTerminals.value, job];
            recentTerminals.value =
              next.length > DEDUPE_CAP ? next.slice(next.length - DEDUPE_CAP) : next;
          }
        }
        if (job.state === 'queued' || job.state === 'running' || job.state === 'done' || job.state === 'cancelled' || job.state === 'error') {
          lastSeenStates.set(job.id, job.state);
        }
      }
      for (const id of [...lastSeenStates.keys()]) {
        if (!present.has(id)) lastSeenStates.delete(id);
      }
      for (const id of [...knownJobIds]) {
        if (!present.has(id)) {
          knownJobIds.delete(id);
          pruneJobDedupe(id);
        }
      }
      for (const id of present) knownJobIds.add(id);
    },
    { immediate: true },
  );

  /** Pure toast gate using the store's current dock/ack/suppression state. */
  function shouldToast(job: Pick<JobDoc, 'id' | 'state'>): boolean {
    return shouldToastPure(job, {
      dockExpanded: dockExpanded.value,
      dockJobIds: dockJobs.value.map((entry) => entry.id),
      acknowledgedIds,
      suppressedIds: toastSuppressedJobIds,
    });
  }

  /** Terminal toast gate gated by owning-surface visibility + session ack/suppression. */
  function shouldToastTerminal(
    job: Pick<JobDoc, 'id' | 'state' | 'kind'> & { chat_id?: string; chatId?: string | null },
    ctx: { activityVisible: boolean; mediaVisible: boolean; chatVisibleIds: readonly string[] },
  ): boolean {
    return shouldToastTerminalPure(job, {
      activityVisible: ctx.activityVisible,
      mediaVisible: ctx.mediaVisible,
      chatVisibleIds: ctx.chatVisibleIds,
      acknowledged: acknowledgedIds.has(job.id),
      suppressed: toastSuppressedJobIds.has(job.id),
    });
  }

  function toastDurationMs(job: Pick<JobDoc, 'state'>): number | null {
    return toastDurationMsPure(job);
  }

  /**
   * Consume a pending terminal notification (store-owned toast dedupe):
   * atomically claims `jobId` in the bounded acknowledged set and drains its
   * queue entries. Returns true only for the first consumption; callers gate
   * visibility with `shouldToastTerminal` before consuming.
   */
  function consumeTerminal(jobId: string): boolean {
    if (typeof jobId !== 'string' || jobId.length === 0) return false;
    const fresh = !acknowledgedIds.has(jobId);
    if (fresh) markBounded(acknowledgedIds, jobId);
    if (recentTerminals.value.some((entry) => entry.id === jobId)) {
      recentTerminals.value = recentTerminals.value.filter((entry) => entry.id !== jobId);
    }
    return fresh;
  }

  /** Suppress toast display for one job without dismissing its card. */
  function suppressToast(jobId: string): void {
    markBounded(toastSuppressedJobIds, jobId);
  }

  function unsuppressToast(jobId: string): void {
    toastSuppressedJobIds.delete(jobId);
  }

  /** Drop pending toasts already acknowledged/suppressed/non-terminal. */
  function pruneToasts(): void {
    recentTerminals.value = recentTerminals.value.filter(
      (job) =>
        !acknowledgedIds.has(job.id) &&
        !toastSuppressedJobIds.has(job.id) &&
        !dismissedJobIds.has(job.id) &&
        (job.state === 'done' || job.state === 'cancelled' || job.state === 'error'),
    );
  }

  function dismissJob(jobId: string): void {
    markBounded(dismissedJobIds, jobId);
    consumeTerminal(jobId);
  }

  function clearCompleted(): void {
    for (const job of jobDocs.value ?? []) {
      if (job.state === 'done' || job.state === 'cancelled' || job.state === 'error') {
        markBounded(clearedCompletedIds, job.id);
      }
    }
    recentTerminals.value = recentTerminals.value.filter(
      (job) => job.state === 'queued' || job.state === 'running',
    );
  }

  function toggleDock(): void {
    dockExpanded.value = !dockExpanded.value;
  }

  function setDockExpanded(expanded: boolean): void {
    dockExpanded.value = expanded;
  }

  function setNotificationFilter(filter: NotificationFilter): void {
    notificationFilter.value = filter;
  }

  // --- Job / action cancel routing -------------------------------------------

  async function runCancelRoute(target: CancelRouteTarget): Promise<ActionResult> {
    lastError.value = null;
    try {
      if (target.chatId) {
        // Cancel runs in its own outbox group so the active stream's group
        // lock cannot hold it until the generation naturally ends.
        await sync.stopChat(target.chatId, {
          group: `chat:${target.chatId}:cancel`,
          actionId: target.actionId,
        });
        return { ok: true };
      }
      if (target.kind === 'guided' || target.ownerKind === 'guided') {
        await sync.guidedCancel({ group: 'guided:cancel', actionId: target.actionId });
        return { ok: true };
      }
      if ((target.ownerKind === 'character' || target.ownerKind === 'universe') && target.ownerId) {
        const routeId =
          target.ownerKind === 'universe'
            ? 'universes.actions.submit'
            : 'characters.actions.submit';
        await sync.submitAction(
          routeId,
          { id: target.ownerId },
          { type: 'cancel', payload: target.actionId ? { action_id: target.actionId } : {} },
          { group: `${target.ownerKind}:${target.ownerId}:actions` },
        );
        return { ok: true };
      }
      return { ok: false, reason: target.reason };
    } catch (err) {
      const ui = toUiError(err);
      lastError.value = ui;
      return { ok: false, error: ui };
    }
  }

  /** Route cancel by job owner: chat -> cancel action; guided/character/universe -> owner actions. */
  async function cancelJob(job: CancelableJob): Promise<ActionResult> {
    return runCancelRoute({
      actionId: job.action_id ?? undefined,
      chatId: job.chatId ?? job.chat_id ?? null,
      ownerKind: job.owner?.kind ?? '',
      ownerId: job.owner?.id ?? '',
      kind: job.kind,
      reason: 'This job cannot be cancelled from the UI',
    });
  }

  /** Route cancel for one queued chat action by its owner. */
  async function cancelQueuedAction(action: QueuedActionRow): Promise<ActionResult> {
    const ownerKind = action.owner?.kind ?? '';
    const ownerId = action.owner?.id ?? '';
    const chatId =
      ownerKind === 'chat'
        ? action.chatId || ownerId || null
        : null;
    return runCancelRoute({
      actionId: action.id,
      chatId,
      ownerKind,
      ownerId,
      kind: action.kind,
      reason: 'This action cannot be cancelled from the UI',
    });
  }

  /** Cancel one Activity Active row: jobs keep owner routing; actions route by owner. */
  async function cancelActivityItem(item: ActivityActiveItem): Promise<ActionResult> {
    if (item.source === 'job') return cancelJob(item.job);
    return cancelQueuedAction(item.action);
  }

  /** Return the navigation descriptor for "Open" on a card (component routes it). */
  function openJob(job: JobDoc): JobLocation {
    return jobLocation(job);
  }

  /** Observable subscription is established at setup; init marks readiness. */
  function init(): void {
    initialized.value = true;
  }

  function clearError(): void {
    lastError.value = null;
  }

  return {
    // state
    jobs,
    activeJobs,
    queuedJobs,
    queuedActions,
    activeItems,
    completedJobs,
    notifications,
    dockJobs,
    dockWorstStatus,
    dockCount,
    dockOverflowCount,
    activeCount,
    completedCount,
    dockExpanded,
    notificationFilter,
    recentTerminals,
    clearedCompletedIds,
    dismissedJobIds,
    acknowledgedIds,
    toastSuppressedJobIds,
    initialized,
    lastError,
    // helpers
    shouldToast,
    shouldToastTerminal,
    toastDurationMs,
    openJob,
    // actions
    init,
    cancelJob,
    cancelActivityItem,
    clearCompleted,
    dismissJob,
    consumeTerminal,
    suppressToast,
    unsuppressToast,
    pruneToasts,
    toggleDock,
    setDockExpanded,
    setNotificationFilter,
    clearError,
  };
});
