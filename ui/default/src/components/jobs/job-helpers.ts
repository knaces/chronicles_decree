import type { ActionOwner, AttemptErrorResponse } from '@/contracts/wire.generated';
import type { JobKind, JobLocation, JobState, useJobsStore } from '@/stores';

// Pure job display helpers shared by the dock, notifications, and queue
// panels: labels, elapsed/retry math, action availability, route targets,
// toast content, and the queue-panel selection. Real server JobResponse
// fields only (owner {kind,id}, priority, numeric ms timestamps, retry_attempt,
// attempt_errors, retry_after); no store or sync imports.

/** Store job document type without importing the sync layer in components. */
export type JobView = ReturnType<typeof useJobsStore>['dockJobs'][number];

/** Structural job fields used by the pure helpers (matches JobDoc/JobResponse). */
export interface JobLike {
  id: string;
  kind: JobKind;
  state: string;
  owner?: ActionOwner | null;
  priority?: number;
  chat_id?: string;
  chatId?: string | null;
  phase?: string;
  turn_id?: string;
  image_id?: string;
  request_id?: string;
  error?: string;
  code?: string;
  retry_attempt?: number;
  attempt_errors?: AttemptErrorResponse[];
  retry_after?: number;
  started_at?: number;
  created_at?: number;
  finished_at?: number;
  updated_at?: number;
  localUpdatedAt?: number;
  throttled?: boolean;
  outcome?: Record<string, unknown> | null;
  artifacts?: unknown;
}

export const JOB_KIND_LABELS: Record<JobKind, string> = {
  reply: 'Reply',
  continue: 'Continue',
  regenerate: 'Regenerate',
  image: 'Image',
  entity_image: 'Gallery image',
  guided: 'Guided',
  tts: 'Speech',
};

export function jobKindLabel(kind: string): string {
  return (JOB_KIND_LABELS as Record<string, string>)[kind] ?? kind;
}

export function jobStateLabel(state: string): string {
  switch (state) {
    case 'queued':
      return 'Queued';
    case 'running':
      return 'Running';
    case 'done':
      return 'Done';
    case 'cancelled':
      return 'Cancelled';
    case 'error':
      return 'Error';
    default:
      return String(state);
  }
}

export type JobStateSeverity = 'secondary' | 'info' | 'success' | 'warn' | 'danger';

export function jobStateSeverity(state: JobState | 'idle' | string): JobStateSeverity {
  switch (state) {
    case 'running':
      return 'info';
    case 'queued':
      return 'info';
    case 'done':
      return 'success';
    case 'cancelled':
      return 'warn';
    case 'error':
      return 'danger';
    default:
      return 'secondary';
  }
}

export function isLiveJob(job: Pick<JobLike, 'state'>): boolean {
  return job.state === 'queued' || job.state === 'running';
}

export function isTerminalJob(job: Pick<JobLike, 'state'>): boolean {
  return job.state === 'done' || job.state === 'cancelled' || job.state === 'error';
}

export function jobChatId(job: Pick<JobLike, 'chat_id' | 'chatId'>): string | null {
  return job.chatId ?? job.chat_id ?? null;
}

export function jobTitle(job: JobLike): string {
  const label = jobKindLabel(job.kind);
  const chatId = jobChatId(job);
  if (chatId) return `${label}: chat ${chatId}`;
  const owner = job.owner;
  if (owner && owner.id) return `${label}: ${owner.kind} ${owner.id}`;
  return label;
}

export function attemptLabel(job: Pick<JobLike, 'retry_attempt'>): string | null {
  const attempt = job.retry_attempt ?? 1;
  if (attempt <= 1) return null;
  return `Attempt ${attempt}`;
}

/** Human lines for previous failed attempts (`attempt_errors`). */
export function attemptErrorLines(job: Pick<JobLike, 'attempt_errors'>): string[] {
  const list = job.attempt_errors ?? [];
  return list.map((entry) => {
    const code = entry.code ? ` (${entry.code})` : '';
    return `${entry.stage}${code}: ${entry.message || 'attempt failed'}`;
  });
}

function numericTime(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

export function jobStartedAtMs(job: JobLike): number | null {
  return numericTime(job.started_at) ?? numericTime(job.created_at) ?? job.localUpdatedAt ?? null;
}

export function jobFinishedAtMs(job: JobLike): number | null {
  return numericTime(job.finished_at) ?? numericTime(job.updated_at) ?? job.localUpdatedAt ?? null;
}

/** Elapsed duration in ms: ticking for live jobs, frozen for terminal jobs. */
export function jobElapsedMs(job: JobLike, now: number): number {
  const start = jobStartedAtMs(job);
  if (start === null) return 0;
  if (isTerminalJob(job)) {
    const end = jobFinishedAtMs(job) ?? now;
    return Math.max(0, end - start);
  }
  return Math.max(0, now - start);
}

export function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const seconds = totalSeconds % 60;
  const minutesTotal = Math.floor(totalSeconds / 60);
  const minutes = minutesTotal % 60;
  const hours = Math.floor(minutesTotal / 60);
  const pad = (value: number): string => String(value).padStart(2, '0');
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  return `${minutes}:${pad(seconds)}`;
}

export function isThrottledJob(job: Pick<JobLike, 'throttled' | 'retry_after'>): boolean {
  if (job.throttled === true) return true;
  return typeof job.retry_after === 'number' && job.retry_after > 0;
}

/**
 * Remaining retry wait in ms. `retry_after` is seconds from the mirror update
 * (localUpdatedAt marks when the throttled state was materialized).
 */
export function retryRemainingMs(
  job: Pick<JobLike, 'retry_after' | 'localUpdatedAt' | 'throttled'>,
  now: number,
): number {
  if (!isThrottledJob(job)) return 0;
  const seconds = typeof job.retry_after === 'number' && job.retry_after > 0 ? job.retry_after : 0;
  if (seconds <= 0) return 0;
  const base = job.localUpdatedAt ?? now;
  const deadline = base + seconds * 1000;
  return Math.max(0, deadline - now);
}

/** Throttled/retry label; null when not throttled. */
export function retryLabel(
  job: Pick<JobLike, 'retry_after' | 'localUpdatedAt' | 'throttled'>,
  now: number,
): string | null {
  if (!isThrottledJob(job)) return null;
  const remaining = retryRemainingMs(job, now);
  if (remaining <= 0) return 'Retrying...';
  return `Retry in ${Math.ceil(remaining / 1000)}s`;
}

/**
 * Cancel availability mirrors the jobs store routing: chat jobs cancel via
 * stopChat, guided via guided cancel, character/universe-owned jobs via the
 * owning entity's action queue.
 */
export function canStopJob(
  job: Pick<JobLike, 'state' | 'kind' | 'owner' | 'chat_id' | 'chatId'>,
): boolean {
  if (job.state !== 'queued' && job.state !== 'running') return false;
  if (jobChatId(job)) return true;
  const ownerKind = job.owner?.kind ?? '';
  const ownerId = job.owner?.id ?? '';
  if (job.kind === 'guided' || ownerKind === 'guided') return true;
  if ((ownerKind === 'character' || ownerKind === 'universe') && ownerId.length > 0) return true;
  return false;
}

export function canDismissJob(job: Pick<JobLike, 'state'>): boolean {
  return isTerminalJob(job);
}

/** Regenerate is offered only for terminal in-chat image jobs with an image id. */
export function canRegenerateImageJob(
  job: Pick<JobLike, 'state' | 'kind' | 'image_id'>,
): boolean {
  if (!isTerminalJob(job)) return false;
  if (job.kind !== 'image') return false;
  return typeof job.image_id === 'string' && job.image_id.length > 0;
}

export type JobOpenTarget =
  | { type: 'route'; path: string; query: Record<string, string> }
  | { type: 'guided' }
  | { type: 'none' };

/** Map a store JobLocation to a router target or guided dialog intent. */
export function jobOpenTarget(location: JobLocation): JobOpenTarget {
  if (!location) return { type: 'none' };
  if (location.kind === 'guided') return { type: 'guided' };
  if (location.kind === 'chat') {
    const query: Record<string, string> = {};
    if (location.turnId) query.turn = location.turnId;
    if (location.imageId) query.image = location.imageId;
    return { type: 'route', path: `/chat/${encodeURIComponent(location.chatId)}`, query };
  }
  const path =
    location.entityKind === 'universe' ? '/library/universes' : '/library/characters';
  return { type: 'route', path, query: { id: location.entityId } };
}

export function canOpenTarget(target: JobOpenTarget): boolean {
  return target.type !== 'none';
}

export interface JobToastContent {
  severity: 'success' | 'error' | 'info';
  summary: string;
  detail: string;
}

/** Terminal toast content (durations are owned by the jobs store). */
export function jobToastContent(job: JobLike): JobToastContent {
  const label = jobKindLabel(job.kind);
  if (job.state === 'done') {
    return {
      severity: 'success',
      summary: `${label} complete`,
      detail: jobTitle(job),
    };
  }
  if (job.state === 'error') {
    const parts = [job.error ?? 'Job failed'];
    if (job.code) parts.push(`[${job.code}]`);
    if (job.request_id) parts.push(`request ${job.request_id}`);
    return {
      severity: 'error',
      summary: `${label} failed`,
      detail: parts.join(' '),
    };
  }
  if (job.state === 'cancelled') {
    return {
      severity: 'info',
      summary: `${label} cancelled`,
      detail: jobTitle(job),
    };
  }
  return {
    severity: 'info',
    summary: `${label} ${jobStateLabel(job.state).toLowerCase()}`,
    detail: jobTitle(job),
  };
}

/** Collapsed dock pill text: count + worst status, never color-only. */
export function dockPillLabel(args: {
  count: number;
  worst: JobState | 'idle' | string;
  overflowCount?: number;
}): string {
  const count = Math.max(0, args.count);
  const overflow = Math.max(0, args.overflowCount ?? 0);
  const status = args.worst === 'idle' ? '' : `, ${jobStateLabel(args.worst).toLowerCase()}`;
  const base = `${count} ${count === 1 ? 'job' : 'jobs'}${status}`;
  return overflow > 0 ? `${base}, +${overflow} more` : base;
}

function compareActiveQueue(a: JobLike, b: JobLike): number {
  const aRunning = a.state === 'running' ? 0 : 1;
  const bRunning = b.state === 'running' ? 0 : 1;
  if (aRunning !== bRunning) return aRunning - bRunning;
  const ap = typeof a.priority === 'number' && Number.isFinite(a.priority) ? a.priority : 0;
  const bp = typeof b.priority === 'number' && Number.isFinite(b.priority) ? b.priority : 0;
  if (ap !== bp) return bp - ap;
  const ac = numericTime(a.created_at) ?? 0;
  const bc = numericTime(b.created_at) ?? 0;
  if (ac !== bc) return ac - bc;
  const al = a.localUpdatedAt ?? 0;
  const bl = b.localUpdatedAt ?? 0;
  if (al !== bl) return bl - al;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Queue panel rows: active jobs (queued or throttled/retrying), server order. */
export function selectQueuePanelJobs<T extends JobLike>(jobs: readonly T[]): T[] {
  return jobs
    .filter(
      (job) =>
        !isTerminalJob(job) &&
        (job.state === 'queued' ||
          job.throttled === true ||
          (typeof job.retry_after === 'number' && job.retry_after > 0)),
    )
    .sort(compareActiveQueue);
}
