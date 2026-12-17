import type { JobDoc } from '@/sync';
import type { JobState } from './types';

// Pure job selectors, dock rules, notification grouping, and toast gating.
// Server JobResponse: numeric unix-ms timestamps, owner {kind,id}, priority,
// phase, retry_attempt/attempt_errors; no queue_position/operation fields.

export const DOCK_CAP = 3;
export const COMPLETED_CAP = 50;
export const TOAST_DONE_MS = 5000;
export const TOAST_CANCELLED_MS = 5000;

export type JobKind = string;

export type NotificationFilter = 'all' | 'chat' | 'images';
export type JobCategory = 'chat' | 'images' | 'other';
export type DockWorstStatus = 'idle' | JobState;

const KNOWN_STATES: ReadonlySet<string> = new Set([
  'queued',
  'running',
  'done',
  'cancelled',
  'error',
]);

export function isJobState(value: string): value is JobState {
  return KNOWN_STATES.has(value);
}

export function isLiveJob(job: Pick<JobDoc, 'state'>): boolean {
  return job.state === 'queued' || job.state === 'running';
}

export function isTerminalJob(job: Pick<JobDoc, 'state'>): boolean {
  return job.state === 'done' || job.state === 'cancelled' || job.state === 'error';
}

export function isTextJobKind(kind: string): boolean {
  return kind === 'reply' || kind === 'continue' || kind === 'regenerate';
}

export function jobCategory(job: Pick<JobDoc, 'kind'>): JobCategory {
  if (isTextJobKind(job.kind)) return 'chat';
  if (job.kind === 'image' || job.kind === 'entity_image') return 'images';
  return 'other';
}

function timestampOf(job: JobDoc): number {
  if (typeof job.finished_at === 'number' && Number.isFinite(job.finished_at)) return job.finished_at;
  if (typeof job.updated_at === 'number' && Number.isFinite(job.updated_at)) return job.updated_at;
  return job.localUpdatedAt ?? 0;
}

function priorityOf(job: JobDoc): number {
  return typeof job.priority === 'number' && Number.isFinite(job.priority) ? job.priority : 0;
}

function createdOf(job: JobDoc): number {
  return typeof job.created_at === 'number' && Number.isFinite(job.created_at) ? job.created_at : 0;
}

function compareActive(a: JobDoc, b: JobDoc): number {
  const aRunning = a.state === 'running' ? 0 : 1;
  const bRunning = b.state === 'running' ? 0 : 1;
  if (aRunning !== bRunning) return aRunning - bRunning;
  const ap = priorityOf(a);
  const bp = priorityOf(b);
  if (ap !== bp) return bp - ap;
  const ac = createdOf(a);
  const bc = createdOf(b);
  if (ac !== bc) return ac - bc;
  if (a.localUpdatedAt !== b.localUpdatedAt) return b.localUpdatedAt - a.localUpdatedAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function compareTerminalNewestFirst(a: JobDoc, b: JobDoc): number {
  const at = timestampOf(a);
  const bt = timestampOf(b);
  if (at !== bt) return bt - at;
  if (a.localUpdatedAt !== b.localUpdatedAt) return b.localUpdatedAt - a.localUpdatedAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function selectActiveJobs(jobs: readonly JobDoc[]): JobDoc[] {
  return jobs.filter(isLiveJob).sort(compareActive);
}

export function selectQueuedJobs(jobs: readonly JobDoc[]): JobDoc[] {
  return jobs
    .filter((job) => job.state === 'queued')
    .sort((a, b) => {
      const ap = priorityOf(a);
      const bp = priorityOf(b);
      if (ap !== bp) return bp - ap;
      const ac = createdOf(a);
      const bc = createdOf(b);
      if (ac !== bc) return ac - bc;
      return compareTerminalNewestFirst(a, b);
    });
}

/** Terminal jobs newest first, capped (default 50). */
export function selectCompletedJobs(
  jobs: readonly JobDoc[],
  cap = COMPLETED_CAP,
  excludeIds?: ReadonlySet<string>,
): JobDoc[] {
  return jobs
    .filter((job) => isTerminalJob(job) && !(excludeIds?.has(job.id) ?? false))
    .sort(compareTerminalNewestFirst)
    .slice(0, cap);
}

/** Dock order: active first (running then queued), then recent terminal outcomes. */
export function selectDockJobs(
  jobs: readonly JobDoc[],
  opts: { excludeIds?: ReadonlySet<string>; cap?: number } = {},
): JobDoc[] {
  const cap = opts.cap ?? DOCK_CAP;
  const exclude = opts.excludeIds;
  const active = selectActiveJobs(jobs).filter((job) => !(exclude?.has(job.id) ?? false));
  const terminal = jobs
    .filter((job) => isTerminalJob(job) && !(exclude?.has(job.id) ?? false))
    .sort(compareTerminalNewestFirst);
  return [...active, ...terminal].slice(0, cap);
}

const SEVERITY: Record<string, number> = {
  error: 5,
  running: 4,
  queued: 3,
  cancelled: 2,
  done: 1,
};

/** Worst status among the given jobs (error > running > queued > cancelled > done). */
export function dockWorstStatus(jobs: readonly JobDoc[]): DockWorstStatus {
  let worst: DockWorstStatus = 'idle';
  let score = 0;
  for (const job of jobs) {
    const value = SEVERITY[job.state] ?? 0;
    if (value > score && isJobState(job.state)) {
      score = value;
      worst = job.state;
    }
  }
  return worst;
}

export function filterByCategory(jobs: readonly JobDoc[], filter: NotificationFilter): JobDoc[] {
  if (filter === 'all') return [...jobs];
  return jobs.filter((job) => jobCategory(job) === filter);
}

export interface NotificationGroups {
  active: JobDoc[];
  completed: JobDoc[];
}

/** Notification panel groups: active + completed (cap 50), filtered and un-cleared. */
export function groupNotifications(
  jobs: readonly JobDoc[],
  opts: {
    filter: NotificationFilter;
    clearedIds?: ReadonlySet<string>;
    dismissedIds?: ReadonlySet<string>;
    cap?: number;
  },
): NotificationGroups {
  const visible = jobs.filter(
    (job) =>
      !(opts.dismissedIds?.has(job.id) ?? false) &&
      !(isTerminalJob(job) && (opts.clearedIds?.has(job.id) ?? false)),
  );
  const filtered = filterByCategory(visible, opts.filter);
  return {
    active: selectActiveJobs(filtered),
    completed: selectCompletedJobs(
      filtered,
      opts.cap ?? COMPLETED_CAP,
      opts.clearedIds,
    ),
  };
}

export interface ToastContext {
  /** True when the dock is expanded (cards visible). */
  dockExpanded: boolean;
  /** Job ids currently rendered as cards in the dock. */
  dockJobIds: readonly string[];
  /** Jobs already toasted/dismissed in this session. */
  acknowledgedIds: ReadonlySet<string>;
  /** Per-job temporary suppression (e.g. dismissed card). */
  suppressedIds: ReadonlySet<string>;
}

/**
 * Terminal toast gate: one per job; suppressed while its card is visible in an
 * expanded dock; cancelled jobs toast only when the dock is collapsed.
 */
export function shouldToast(job: Pick<JobDoc, 'id' | 'state'>, ctx: ToastContext): boolean {
  if (!isTerminalJob(job)) return false;
  if (ctx.acknowledgedIds.has(job.id)) return false;
  if (ctx.suppressedIds.has(job.id)) return false;
  if (job.state === 'cancelled' && ctx.dockExpanded) return false;
  if (ctx.dockExpanded && ctx.dockJobIds.includes(job.id)) return false;
  return true;
}

/** Toast auto-dismiss duration: done/cancelled 5s, error persistent (null). */
export function toastDurationMs(job: Pick<JobDoc, 'state'>): number | null {
  if (job.state === 'error') return null;
  if (job.state === 'done') return TOAST_DONE_MS;
  if (job.state === 'cancelled') return TOAST_CANCELLED_MS;
  return null;
}

/** True when a job moved from live (queued/running) to a terminal state. */
export function isTerminalTransition(
  prevState: JobState | string | undefined,
  job: Pick<JobDoc, 'state'>,
): boolean {
  if (!prevState) return false;
  if (prevState !== 'queued' && prevState !== 'running') return false;
  return isTerminalJob(job);
}

export type JobLocation =
  | { kind: 'chat'; chatId: string; turnId: string | null; imageId: string | null }
  | { kind: 'guided' }
  | { kind: 'entity'; entityKind: 'universe' | 'character'; entityId: string }
  | null;

/** Navigation target descriptor for "Open" on a job card (component routes it). */
export function jobLocation(job: JobDoc): JobLocation {
  const ownerKind = job.owner?.kind ?? '';
  const ownerId = job.owner?.id ?? '';
  if (job.kind === 'guided' || ownerKind === 'guided') return { kind: 'guided' };
  const chatId = job.chatId ?? job.chat_id ?? null;
  if (chatId) {
    return {
      kind: 'chat',
      chatId,
      turnId: job.turn_id ?? null,
      imageId: job.image_id ?? null,
    };
  }
  if (job.kind === 'entity_image') {
    if (ownerKind === 'universe' && ownerId) {
      return { kind: 'entity', entityKind: 'universe', entityId: ownerId };
    }
    if (ownerKind === 'character' && ownerId) {
      return { kind: 'entity', entityKind: 'character', entityId: ownerId };
    }
  }
  return null;
}

/** Filter label for notification chips (chat includes text kinds only). */
export function notificationFilterKinds(filter: NotificationFilter): ReadonlyArray<JobKind> | null {
  if (filter === 'chat') return ['reply', 'continue', 'regenerate'];
  if (filter === 'images') return ['image', 'entity_image'];
  return null;
}
