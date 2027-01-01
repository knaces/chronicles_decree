import { isGuidedWork, isSideJobKind, isTextJobKind, jobKindFor } from '@/shared/jobs';
import { mediaUniverseId } from '@/shared/universe-characters';
import type { EntityOwnerKind } from '@/shared/entity-kinds';
import type { JobDoc } from '@/sync';
import type { ActionOwner, ActionResponse } from '../contracts/wire.generated';
import type { JobState } from './types';

// Pure job selectors, queued-action
// projection, activity ownership, and toast gating.
// Server JobResponse: numeric unix-ms timestamps, owner {kind,id}, priority,
// phase, retry_attempt/attempt_errors; no queue_position/operation fields.
// Chat state also mirrors active actions (`chat_actions` record: id = chatId,
// data = ActionResponse[]) which feed the queued portion of the Activity list.

export const COMPLETED_CAP = 50;
export const TOAST_DONE_MS = 5000;
export const TOAST_CANCELLED_MS = 5000;

export type JobCategory = 'chat' | 'images' | 'guided' | 'entity' | 'other';
export function isLiveJob(job: Pick<JobDoc, 'state'>): boolean {
  return job.state === 'queued' || job.state === 'running';
}

export function isTerminalJob(job: Pick<JobDoc, 'state'>): boolean {
  return job.state === 'done' || job.state === 'cancelled' || job.state === 'error';
}

function isTerminalJobState(state: string): boolean {
  return state === 'done' || state === 'cancelled' || state === 'error';
}

/**
 * Single-category mapping for Activity filters: text -> chat, chat images
 * (`image`) -> images, guided -> guided, entity gallery images
 * (`entity_image`) -> entity, everything else (tts/etc.) -> other (visible
 * only under All). Entity image jobs are NOT duplicated into the images filter.
 */
export function jobCategory(job: Pick<JobDoc, 'kind'>): JobCategory {
  if (isTextJobKind(job.kind)) return 'chat';
  if (job.kind === 'image') return 'images';
  if (job.kind === 'guided') return 'guided';
  if (job.kind === 'entity_image') return 'entity';
  return 'other';
}

export function timestampOf(job: JobDoc): number {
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

/** Terminal jobs newest first, capped (default 50); of one chat when it is named. */
export function selectCompletedJobs(
  jobs: readonly JobDoc[],
  cap = COMPLETED_CAP,
  excludeIds?: ReadonlySet<string>,
  chatId: string | null = null,
): JobDoc[] {
  return jobs
    .filter((job) => isTerminalJob(job) && !(excludeIds?.has(job.id) ?? false))
    .filter((job) => chatId === null || jobChatId(job) === chatId)
    .sort(compareTerminalNewestFirst)
    .slice(0, cap);
}

/** Failed work of no chat, such as guided add and library pictures; a chat shows its own. */
export function selectUnseenFailures(
  jobs: readonly JobDoc[],
  seenAt: number,
  excludeIds?: ReadonlySet<string>,
): JobDoc[] {
  return jobs.filter(
    (job) =>
      job.state === 'error' &&
      jobChatId(job) === null &&
      timestampOf(job) > seenAt &&
      !(excludeIds?.has(job.id) ?? false),
  );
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

// --- Queued actions (chat_actions record mirrors) ---------------------------

/** Queued action projection from the `chat_actions` record mirror. */
export interface QueuedActionRow {
  /** Action id (`ActionResponse.id`). */
  id: string;
  /** Loaded chat id (record id; falls back to chat owner id). */
  chatId: string | null;
  owner: ActionOwner;
  /** Action type (`send`, `regenerate`, `continue`, `party`, `image`, ...). */
  type: string;
  /** Server job kind equivalent (reply/regenerate/continue/image/entity_image/guided). */
  kind: string;
  state: 'queued' | 'running';
  /** Job id once the action has started, else ''. */
  jobId: string;
  seq: number;
  payload: unknown;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface ChatActionsRecordLike {
  id: string;
  data: readonly ActionResponse[] | null | undefined;
}

const CHAT_TEXT_ACTION_TYPES: ReadonlySet<string> = new Set([
  'send',
  'regenerate',
  'continue',
  'party',
]);

/** Server job kind equivalent for an action via the shared table (`send` -> reply, `card` -> guided, ...). */
export function queuedActionKind(action: Pick<ActionResponse, 'type' | 'owner'>): string {
  const ownerKind = action.owner?.kind ?? '';
  const kind = jobKindFor(action.type);
  return isGuidedWork(kind, ownerKind) ? 'guided' : kind;
}

/** True for live (queued/running) non-cancel actions; terminal states are excluded. */
export function isActiveAction(action: Pick<ActionResponse, 'state' | 'type'>): boolean {
  if (action.type === 'cancel') return false;
  return action.state === 'queued' || action.state === 'running';
}

export function toQueuedActionRow(chatId: string, action: ActionResponse): QueuedActionRow {
  const owner: ActionOwner = action.owner ?? { kind: '', id: '' };
  const ownerChatId = owner.kind === 'chat' && owner.id.length > 0 ? owner.id : '';
  const resolvedChatId =
    (typeof chatId === 'string' && chatId.length > 0 ? chatId : '') || ownerChatId || null;
  return {
    id: action.id,
    chatId: resolvedChatId,
    owner,
    type: action.type,
    kind: queuedActionKind(action),
    state: action.state === 'running' ? 'running' : 'queued',
    jobId: typeof action.job_id === 'string' ? action.job_id : '',
    seq: typeof action.seq === 'number' && Number.isFinite(action.seq) ? action.seq : 0,
    payload: action.payload,
    revision:
      typeof action.revision === 'number' && Number.isFinite(action.revision)
        ? action.revision
        : 0,
    createdAt:
      typeof action.created_at === 'number' && Number.isFinite(action.created_at)
        ? action.created_at
        : 0,
    updatedAt:
      typeof action.updated_at === 'number' && Number.isFinite(action.updated_at)
        ? action.updated_at
        : 0,
  };
}

function compareQueuedAction(a: QueuedActionRow, b: QueuedActionRow): number {
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  if (a.seq !== b.seq) return a.seq - b.seq;
  if (a.chatId !== b.chatId) return (a.chatId ?? '') < (b.chatId ?? '') ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Active (queued/running) non-cancel actions from `chat_actions` record
 * mirrors, sorted by created_at then seq. Running actions may also be shadowed
 * by their running JobDoc in the Activity list (see selectActiveActivity).
 */
export function selectQueuedActions(
  records: readonly ChatActionsRecordLike[],
): QueuedActionRow[] {
  const rows: QueuedActionRow[] = [];
  const seen = new Set<string>();
  for (const record of records) {
    const actions = Array.isArray(record.data) ? record.data : [];
    for (const action of actions) {
      if (!action || typeof action !== 'object') continue;
      if (!isActiveAction(action)) continue;
      const row = toQueuedActionRow(record.id, action);
      const key = `${row.chatId ?? ''}\u0000${row.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(row);
    }
  }
  rows.sort(compareQueuedAction);
  return rows;
}

// --- Activity active list (jobs + queued actions) ---------------------------

export interface ActivityJobItem {
  source: 'job';
  /** Stable list key (`job:<id>`). */
  key: string;
  id: string;
  job: JobDoc;
  kind: string;
  owner: ActionOwner | null;
  chatId: string | null;
  state: 'queued' | 'running';
  phase: string | null;
  priority: number;
  createdAt: number;
  updatedAt: number;
}

export interface ActivityActionItem {
  source: 'action';
  /** Stable list key (`action:<chatId>:<id>`). */
  key: string;
  id: string;
  action: QueuedActionRow;
  kind: string;
  owner: ActionOwner | null;
  chatId: string | null;
  state: 'queued' | 'running';
  phase: null;
  priority: number;
  createdAt: number;
  updatedAt: number;
}

export type ActivityActiveItem = ActivityJobItem | ActivityActionItem;

/** The chat a job works for, if any. */
export function jobChatId(
  job: Pick<JobDoc, 'chat_id'> & { chatId?: string | null; owner?: ActionOwner | null },
): string | null {
  if (typeof job.chatId === 'string' && job.chatId.length > 0) return job.chatId;
  if (typeof job.chat_id === 'string' && job.chat_id.length > 0) return job.chat_id;
  if (job.owner?.kind === 'chat' && job.owner.id.length > 0) return job.owner.id;
  return null;
}

function toJobItem(job: JobDoc): ActivityJobItem {
  const owner = job.owner ?? null;
  return {
    source: 'job',
    key: `job:${job.id}`,
    id: job.id,
    job,
    kind: job.kind,
    owner,
    chatId: jobChatId(job),
    state: job.state === 'running' ? 'running' : 'queued',
    phase: typeof job.phase === 'string' && job.phase.length > 0 ? job.phase : null,
    priority: priorityOf(job),
    createdAt: createdOf(job),
    updatedAt:
      typeof job.updated_at === 'number' && Number.isFinite(job.updated_at)
        ? job.updated_at
        : (job.localUpdatedAt ?? 0),
  };
}

function toActionItem(row: QueuedActionRow): ActivityActionItem {
  return {
    source: 'action',
    key: `action:${row.chatId ?? ''}:${row.id}`,
    id: row.id,
    action: row,
    kind: row.kind,
    owner: row.owner ?? null,
    chatId: row.chatId,
    state: row.state,
    phase: null,
    priority: 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Activity active list merge: running jobs first (priority desc, created_at
 * asc), then queued jobs (priority desc, created_at asc), then queued/action
 * rows by created_at/seq. Actions with a job row (same action id or job id) are
 * skipped: running work appears once, and the action mirror, which only
 * snapshots refresh, cannot keep finished work listed as active.
 */
export function selectActiveActivity(
  jobDocs: readonly JobDoc[],
  queuedActionRows: readonly QueuedActionRow[],
): ActivityActiveItem[] {
  const activeJobs = selectActiveJobs(jobDocs);
  const jobIds = new Set<string>();
  const actionIds = new Set<string>();
  for (const job of jobDocs) {
    jobIds.add(job.id);
    if (job.action_id) actionIds.add(job.action_id);
  }
  const queuedActions = [...queuedActionRows]
    .filter((row) => !actionIds.has(row.id) && !(row.jobId && jobIds.has(row.jobId)))
    .sort(compareQueuedAction)
    .map(toActionItem);
  return [...activeJobs.map(toJobItem), ...queuedActions];
}

// --- Activity ownership / cancel-ownership resolver -------------------------

export type ActivityTargetInput = JobDoc | QueuedActionRow | ActivityActiveItem;

export type ActivityOwnership = 'owned' | 'cancellable' | 'unavailable';

export interface ActivityOwnershipContext {
  /** Chat ids whose timeline/composer is visible in this window. */
  visibleChatIds: readonly string[];
}

interface ActivityTargetFacts {
  source: 'job' | 'action';
  id: string;
  state: string;
  kind: string;
  actionType: string | null;
  owner: ActionOwner | null;
  chatId: string | null;
  jobId: string;
  job: JobDoc | null;
  action: QueuedActionRow | null;
}

function jobFacts(job: JobDoc, wrapper?: ActivityJobItem): ActivityTargetFacts {
  const owner = job.owner ?? wrapper?.owner ?? null;
  return {
    source: 'job',
    id: job.id,
    state: job.state,
    kind: job.kind,
    actionType: null,
    owner,
    chatId: wrapper?.chatId ?? jobChatId(job),
    jobId: job.id,
    job,
    action: null,
  };
}

function actionFacts(row: QueuedActionRow): ActivityTargetFacts {
  const owner = row.owner ?? null;
  const ownerChatId = owner?.kind === 'chat' && owner.id ? owner.id : null;
  return {
    source: 'action',
    id: row.id,
    state: row.state,
    kind: row.kind,
    actionType: row.type,
    owner,
    chatId: row.chatId ?? ownerChatId,
    jobId: row.jobId,
    job: null,
    action: row,
  };
}

function normalizeActivityTarget(item: ActivityTargetInput): ActivityTargetFacts {
  if ('source' in item) {
    const active = item as ActivityActiveItem;
    return active.source === 'job'
      ? jobFacts(active.job, active)
      : actionFacts(active.action);
  }
  if ('type' in item) return actionFacts(item as QueuedActionRow);
  return jobFacts(item as JobDoc);
}

/** True when the item has an owner route that can cancel it from Activity. */
function hasCancelableOwner(facts: ActivityTargetFacts): boolean {
  if (facts.chatId) return true;
  const ownerKind = facts.owner?.kind ?? '';
  const ownerId = facts.owner?.id ?? '';
  if (facts.kind === 'guided' || ownerKind === 'guided') return true;
  if ((ownerKind === 'character' || ownerKind === 'universe') && ownerId.length > 0) return true;
  return false;
}

/**
 * Cancel ownership for the Activity surface:
 * - terminal -> unavailable;
 * - chat text generation (job kinds reply/continue/regenerate; chat actions
 *   send/regenerate/continue/party) of a chat visible in this window -> owned
 *   (TurnCard/composer owns the controls; Activity hides Cancel);
 * - all other live jobs/actions (image, guided, entity_image, background,
 *   non-visible chat text) -> cancellable when an owner route exists, else
 *   unavailable.
 */
export function activityOwnership(
  item: ActivityTargetInput,
  ctx: ActivityOwnershipContext,
): ActivityOwnership {
  const facts = normalizeActivityTarget(item);
  if (isTerminalJobState(facts.state)) return 'unavailable';
  const visible = facts.chatId !== null && ctx.visibleChatIds.includes(facts.chatId);
  const textGeneration =
    facts.source === 'job'
      ? isTextJobKind(facts.kind)
      : facts.owner?.kind === 'chat' && CHAT_TEXT_ACTION_TYPES.has(facts.actionType ?? '');
  if (textGeneration && visible) return 'owned';
  return hasCancelableOwner(facts) ? 'cancellable' : 'unavailable';
}

// --- Terminal toast gate (owning-surface visibility) ------------------------

export interface TerminalToastContext {
  /** An Activity surface that lists this job is visible in this window. */
  activityVisible: boolean;
  /** The chat Media panel (or lightbox/inspector) is visible in this window. */
  mediaVisible: boolean;
  /** Chat ids whose timeline is visible in this window. */
  chatVisibleIds: readonly string[];
  acknowledged: boolean;
}

/**
 * Terminal toast gate with owning-surface visibility:
 * terminal only; not acknowledged; suppressed when an Activity
 * that lists the job is visible (a chat's own lists only that chat's work);
 * chat text jobs are suppressed while their chat timeline is visible; chat
 * image jobs (`image`) are suppressed while the Media panel is visible.
 * `entity_image` jobs live in entity galleries outside the chat Media panel,
 * so only Activity visibility suppresses them.
 */
export function shouldToastTerminal(
  job: Pick<JobDoc, 'state' | 'kind' | 'artifacts'> & { chat_id?: string; chatId?: string | null },
  ctx: TerminalToastContext,
): boolean {
  if (!isTerminalJob(job)) return false;
  // Prompts for tracks: their dialog shows them, or why there are none.
  if ((job as { about?: { tracks?: boolean } }).about?.tracks) return false;
  // One part of a document read: the run reports the whole. A failed part still says so.
  if (job.state !== 'error' && (job as { about?: { document?: boolean } }).about?.document) return false;
  // A picture the story asked for appears beside its reply, a background behind
  // the chat; nobody waits for word of it. One asked for by hand says when it fails.
  if (
    job.artifacts?.some(
      (artifact) => artifact.kind === 'image' && (artifact.row.reply_row_id || (artifact.row.background && job.state !== 'error')),
    )
  )
    return false;
  // Its result or failure shows where it was asked for. A rewording changes its
  // reply, so only a failure is news; a rule may have asked for it.
  if (job.kind === 'reword' ? job.state !== 'error' : job.kind !== 'image' && isSideJobKind(job.kind)) return false;
  if (ctx.acknowledged) return false;
  if (ctx.activityVisible) return false;
  if (isTextJobKind(job.kind)) {
    const chatId =
      typeof job.chatId === 'string' && job.chatId.length > 0
        ? job.chatId
        : typeof job.chat_id === 'string' && job.chat_id.length > 0
          ? job.chat_id
          : null;
    if (chatId && ctx.chatVisibleIds.includes(chatId)) return false;
  }
  if (job.kind === 'image' && ctx.mediaVisible) return false;
  return true;
}

// --- Activity open targets --------------------------------------------------

export interface JobActivityTargetContext {
  /** Fallback chat id when the item itself carries none. */
  chatId?: string | null;
}

export type JobActivityOpenTarget =
  | {
      type: 'chat';
      chatId: string;
      turnId: string | null;
      row: string | null;
      imageId: string | null;
    }
  | { type: 'entity'; entityKind: EntityOwnerKind; entityId: string }
  | { type: 'guided'; jobId: string | null }
  | null;
// Guided jobs recover their artifact + bound host through the guided dialog;
// jobId is null for a queued guided action that has not started a job yet.

function stringField(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function payloadRecord(payload: unknown): Record<string, unknown> | null {
  return payload && typeof payload === 'object' && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : null;
}

/**
 * Navigation descriptor for Activity "Open" (component maps it to routes):
 * chat jobs/actions -> chat target (`turnId`/`row` are timeline jump anchors,
 * `imageId` the related image row); entity_image -> entity gallery; guided ->
 * guided dialog recovery target with its job id; else null.
 */
export function jobActivityOpenTarget(
  item: ActivityTargetInput,
  ctx: JobActivityTargetContext = {},
): JobActivityOpenTarget {
  const facts = normalizeActivityTarget(item);
  const ownerKind = facts.owner?.kind ?? '';
  const ownerId = facts.owner?.id ?? '';
  if (isGuidedWork(facts.kind, ownerKind)) {
    // The guided dialog knows nothing of prompts for tracks.
    if ((facts.job as { about?: { tracks?: boolean } } | null)?.about?.tracks) return null;
    const jobId = facts.job?.id ?? facts.action?.jobId ?? null;
    return { type: 'guided', jobId: jobId && jobId.length > 0 ? jobId : null };
  }
  const chatId = facts.chatId ?? stringField(ctx.chatId);
  if (chatId) {
    if (facts.job) {
      const turnId = stringField(facts.job.turn_id);
      return {
        type: 'chat',
        chatId,
        turnId,
        row: turnId,
        imageId: stringField(facts.job.image_id),
      };
    }
    const payload = payloadRecord(facts.action?.payload);
    const turnId = payload ? stringField(payload.turn_id) : null;
    const row =
      (payload &&
        (stringField(payload.row_id) ??
          stringField(payload.anchor_turn_id) ??
          stringField(payload.keepThrough))) ||
      null;
    const imageId = payload ? stringField(payload.image_id) : null;
    return { type: 'chat', chatId, turnId, row, imageId };
  }
  if (facts.kind === 'entity_image') {
    if (ownerKind === 'universe' && ownerId) {
      return { type: 'entity', entityKind: 'universe', entityId: mediaUniverseId(ownerId) };
    }
    if (ownerKind === 'character' && ownerId) {
      return { type: 'entity', entityKind: 'character', entityId: ownerId };
    }
  }
  return null;
}
