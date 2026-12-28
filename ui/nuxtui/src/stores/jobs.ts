import { defineStore } from 'pinia';
import { computed, reactive, ref, watch } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { sync } from '@/sync';
import type { JobDoc, RecordDoc } from '@/sync';
import type { ActionOwner, ActionResponse } from '../contracts/wire.generated';
import {
  COMPLETED_CAP,
  isTerminalJob,
  isTerminalTransition,
  jobChatId,
  selectActiveActivity,
  selectCompletedJobs,
  selectQueuedActions,
  selectUnseenFailures,
  timestampOf,
  shouldToastTerminal as shouldToastTerminalPure,
  toastDurationMs as toastDurationMsPure,
} from './jobs-core';
import type {
  ActivityActiveItem,
  QueuedActionRow,
} from './jobs-core';
import { toUiError } from './helpers';
import { useUiStateStore } from './uiState';
import type { ActionResult, JobState, UiError } from './types';
import { DEDUPE_CAP, markBounded } from '@/shared/dedupe';

// Jobs store: mirrors Dexie job records + chat_actions record mirrors, derives
// active/completed lists and the Activity active list (jobs + queued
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
  const uiState = useUiStateStore();
  const lastError = ref<UiError | null>(null);
  const initialized = ref(false);

  /** Local session sets (never persisted). */
  const clearedCompletedIds = reactive(new Set<string>());
  const acknowledgedIds = reactive(new Set<string>());
  /** Queue of terminal transitions awaiting the shell toast host. */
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

  /** Active (queued/running) non-cancel actions from chat_actions mirrors, sorted createdAt/seq. */
  const queuedActions = computed<QueuedActionRow[]>(() =>
    selectQueuedActions(actionRecords.value ?? []),
  );
  /** Activity Active list: running jobs, queued jobs, then queued action rows. */
  const activeItems = computed<ActivityActiveItem[]>(() =>
    selectActiveActivity(jobDocs.value ?? [], queuedActions.value),
  );

  /** Terminal jobs newest first (cap 50), excluding cleared; null is every chat and none. */
  function completedIn(chatId: string | null): JobDoc[] {
    return selectCompletedJobs(jobDocs.value ?? [], COMPLETED_CAP, clearedCompletedIds, chatId);
  }

  /** Queued actions count as active queue work alongside live job docs. */
  const activeCount = computed(() => activeItems.value.length);

  const unseenFailures = computed(() =>
    selectUnseenFailures(jobDocs.value ?? [], uiState.prefs.failuresSeenAt, clearedCompletedIds),
  );

  /** The Activity page showed them. */
  function markFailuresSeen(): void {
    if (unseenFailures.value.length === 0) return;
    void uiState.setPref('failuresSeenAt', Math.max(...unseenFailures.value.map(timestampOf)));
  }

  // --- Terminal transition detection ----------------------------------------

  const lastSeenStates = new Map<string, JobState>();
  const knownJobIds = new Set<string>();

  /** Job disappeared from the mirror: drop its bounded session dedupe entries. */
  function pruneJobDedupe(jobId: string): void {
    clearedCompletedIds.delete(jobId);
    acknowledgedIds.delete(jobId);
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

  /** Terminal toast gate gated by owning-surface visibility + session ack. */
  function shouldToastTerminal(
    job: Pick<JobDoc, 'id' | 'state' | 'kind' | 'artifacts'> & { chat_id?: string; chatId?: string | null },
    ctx: { activityVisible: boolean; mediaVisible: boolean; chatVisibleIds: readonly string[] },
  ): boolean {
    return shouldToastTerminalPure(job, {
      activityVisible: ctx.activityVisible,
      mediaVisible: ctx.mediaVisible,
      chatVisibleIds: ctx.chatVisibleIds,
      acknowledged: acknowledgedIds.has(job.id),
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

  /** Take finished work off the list: one chat's, or all of it (null). */
  function clearCompleted(chatId: string | null): void {
    const cleared = (job: JobDoc) =>
      isTerminalJob(job) && (chatId === null || jobChatId(job) === chatId);
    for (const job of jobDocs.value ?? []) {
      if (cleared(job)) markBounded(clearedCompletedIds, job.id);
    }
    recentTerminals.value = recentTerminals.value.filter((job) => !cleared(job));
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
    queuedActions,
    activeItems,
    completedIn,
    activeCount,
    unseenFailures,
    recentTerminals,
    clearedCompletedIds,
    acknowledgedIds,
    initialized,
    lastError,
    // helpers
    shouldToastTerminal,
    toastDurationMs,
    // actions
    init,
    cancelJob,
    cancelActivityItem,
    clearCompleted,
    markFailuresSeen,
    consumeTerminal,
    clearError,
  };
});
