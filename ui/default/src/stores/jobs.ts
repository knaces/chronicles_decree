import { defineStore } from 'pinia';
import { computed, reactive, ref, watch } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { sync } from '@/sync';
import type { JobDoc } from '@/sync';
import type { ActionOwner } from '../contracts/wire.generated';
import {
  COMPLETED_CAP,
  DOCK_CAP,
  dockWorstStatus as dockWorstStatusOf,
  groupNotifications,
  isTerminalTransition,
  jobLocation,
  selectActiveJobs,
  selectCompletedJobs,
  selectDockJobs,
  selectQueuedJobs,
  shouldToast as shouldToastPure,
  toastDurationMs as toastDurationMsPure,
} from './jobs-core';
import type { DockWorstStatus, JobLocation, NotificationFilter } from './jobs-core';
import { toUiError } from './helpers';
import type { ActionResult, JobState, UiError } from './types';

// Jobs store: mirrors Dexie job records, derives active/completed/dock lists,
// tracks terminal transitions for toasts, and routes cancel actions by owner.

export interface CancelableJob {
  id: string;
  kind: string;
  owner?: ActionOwner | null;
  chat_id?: string | null;
  chatId?: string | null;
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

  const jobs = computed<JobDoc[]>(() => jobDocs.value ?? []);

  const activeJobs = computed(() => selectActiveJobs(jobDocs.value ?? []));
  const queuedJobs = computed(() => selectQueuedJobs(jobDocs.value ?? []));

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

  const activeCount = computed(() => activeJobs.value.length);
  const completedCount = computed(() => completedJobs.value.length);

  // --- Terminal transition detection ----------------------------------------

  const lastSeenStates = new Map<string, JobState>();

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
            recentTerminals.value = [...recentTerminals.value, job];
          }
        }
        if (job.state === 'queued' || job.state === 'running' || job.state === 'done' || job.state === 'cancelled' || job.state === 'error') {
          lastSeenStates.set(job.id, job.state);
        }
      }
      for (const id of [...lastSeenStates.keys()]) {
        if (!present.has(id)) lastSeenStates.delete(id);
      }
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

  function toastDurationMs(job: Pick<JobDoc, 'state'>): number | null {
    return toastDurationMsPure(job);
  }

  /** Acknowledge a terminal notification (consumes its pending toast). */
  function ackTerminal(jobId: string): void {
    acknowledgedIds.add(jobId);
    recentTerminals.value = recentTerminals.value.filter((entry) => entry.id !== jobId);
  }

  /** Suppress toast display for one job without dismissing its card. */
  function suppressToast(jobId: string): void {
    toastSuppressedJobIds.add(jobId);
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
    dismissedJobIds.add(jobId);
    ackTerminal(jobId);
  }

  function clearCompleted(): void {
    for (const job of jobDocs.value ?? []) {
      if (job.state === 'done' || job.state === 'cancelled' || job.state === 'error') {
        clearedCompletedIds.add(job.id);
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

  // --- Job actions -----------------------------------------------------------

  /** Route cancel by job owner: chat -> cancel action; guided/character/universe -> owner actions. */
  async function cancelJob(job: CancelableJob): Promise<ActionResult> {
    const ownerKind = job.owner?.kind ?? '';
    const ownerId = job.owner?.id ?? '';
    lastError.value = null;
    try {
      const chatId = job.chatId ?? job.chat_id ?? null;
      if (chatId) {
        // Cancel runs in its own outbox group so the active stream's group
        // lock cannot hold it until the generation naturally ends.
        await sync.stopChat(chatId, { group: `chat:${chatId}:cancel` });
        return { ok: true };
      }
      if (job.kind === 'guided' || ownerKind === 'guided') {
        await sync.guidedCancel({ group: 'guided:cancel' });
        return { ok: true };
      }
      if ((ownerKind === 'character' || ownerKind === 'universe') && ownerId) {
        const routeId =
          ownerKind === 'universe' ? 'universes.actions.submit' : 'characters.actions.submit';
        await sync.submitAction(
          routeId,
          { id: ownerId },
          { type: 'cancel', payload: {} },
          { group: `${ownerKind}:${ownerId}:actions` },
        );
        return { ok: true };
      }
      return { ok: false, reason: 'This job cannot be cancelled from the UI' };
    } catch (err) {
      const ui = toUiError(err);
      lastError.value = ui;
      return { ok: false, error: ui };
    }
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
    toastDurationMs,
    openJob,
    // actions
    init,
    cancelJob,
    clearCompleted,
    dismissJob,
    ackTerminal,
    suppressToast,
    unsuppressToast,
    pruneToasts,
    toggleDock,
    setDockExpanded,
    setNotificationFilter,
    clearError,
  };
});
