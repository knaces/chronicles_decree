// Pure Activity surface helpers: job/action titles, target labels, injected-
// clock elapsed/retry labels, completed-filter mapping, thumbnail lookup,
// visible-chat route resolution, and terminal toast text/color. No store/DOM
// access so tests cover every rule in Node.

import type { LiveDoc } from '@/stores';
import { jobCategory } from '@/stores/jobs-core';
import type {
  ActivityActiveItem,
  ActivityJobItem,
  QueuedActionRow,
} from '@/stores/jobs-core';
import { guidedAboutOf, guidedOpeningWords, isGuidedNewHost } from '@/stores/guided-helpers';
import type { GuidedAbout } from '@/stores/guided-helpers';
import { isGuidedWork, partyWork } from '@/shared/jobs';
import { pictureProgress } from '@/components/media/media-helpers';
import { mediaUniverseId } from '@/shared/universe-characters';

/** JobDoc mirror shape exposed through the jobs-core activity item wrapper. */
export type ActivityJobDoc = ActivityJobItem['job'];
export type ActivityOwner = NonNullable<ActivityJobItem['owner']>;
/** Any item shape accepted by Activity helpers (active wrappers, completed jobs, queued actions). */
export type ActivityHelperItem = ActivityActiveItem | ActivityJobDoc | QueuedActionRow;

export type ActivityFilterTab = 'all' | 'chat' | 'images' | 'guided' | 'entity';
export type ActivityToastColor = 'success' | 'error' | 'neutral';
export type ActivityStatusColor = 'success' | 'error' | 'info' | 'neutral';

export interface ActivityFilterOption {
  value: ActivityFilterTab;
  label: string;
}

/** Kinds of work a chat has of its own. */
export const CHAT_ACTIVITY_FILTER_TABS: readonly ActivityFilterOption[] = [
  { value: 'all', label: 'All' },
  { value: 'chat', label: 'Replies' },
  { value: 'images', label: 'Images' },
];

export const ACTIVITY_FILTER_TABS: readonly ActivityFilterOption[] = [
  { value: 'all', label: 'All' },
  { value: 'chat', label: 'Chat' },
  { value: 'images', label: 'Images' },
  { value: 'guided', label: 'Guided' },
  { value: 'entity', label: 'Library' },
];

export interface ActivityRetryLabels {
  attemptLabel: string | null;
  retryLabel: string | null;
  errorSummary: string | null;
}

export interface VisibleChatRouteInput {
  routeName?: string | symbol | null;
  activeChatId?: string | null;
  /** Pinned popout surface id (`panels/:surface` route params). */
  popoutSurface?: string | null;
  /** Pinned chat id from the popout route query (`?chat=...`). */
  popoutChatId?: string | null;
}

export interface PanelLayoutVisibility {
  active: string | null;
  collapsed: boolean;
}

export interface ChatPanelsVisibility {
  left: PanelLayoutVisibility;
  right: PanelLayoutVisibility;
}

export interface ChatPanelVisibilityInput {
  panels: ChatPanelsVisibility | null | undefined;
  surfaceId: string;
  /** True below md where panels render as ephemeral overlay drawers. */
  narrow?: boolean;
  /** Currently open ephemeral drawer side (narrow viewports only). */
  drawerSide?: 'left' | 'right' | null;
}

const JOB_TITLES = new Map<string, string>([
  ['reply', 'Reply'],
  ['regenerate', 'Regenerate'],
  ['party', 'Party'],
  ['continue', 'Continue'],
  ['image', 'Image'],
  ['entity_image', 'Entity image'],
  ['guided', 'Guided'],
  ['tts', 'Speech'],
  ['draft', 'Message draft'],
  ['reword', 'Rewording'],
  ['music', 'Music'],
  ['cancel', 'Cancel'],
]);

// Actions are titled by their raw action type, never the mapped job kind: a
// `party` action projects kind `regenerate` but keeps the `party` title alias.
const ACTION_TITLES = new Map<string, string>([
  ['send', 'Reply'],
  ['reply', 'Reply'],
  ['regenerate', 'Regenerate'],
  ['continue', 'Continue'],
  ['party', 'Party'],
  ['image', 'Image'],
  ['image.regenerate', 'Regenerate image'],
  ['image.generate', 'Entity image'],
  ['entity_image', 'Entity image'],
  ['card', 'Guided'],
  ['guided', 'Guided'],
  ['speech', 'Speech'],
  ['draft', 'Message draft'],
  ['reword', 'Rewording'],
  ['speech.preview', 'Speech'],
  ['music', 'Music'],
  ['music.generate', 'Music'],
  ['tts', 'Speech'],
  ['cancel', 'Cancel'],
]);

/** What the server says a job does where its kind alone would mislead. */
const WORK_TITLES = new Map<string, string>([
  ['party_reply', 'Party reply'],
  ['party', 'Party'],
  ['world', 'World reacts'],
  ['message', 'Message'],
]);

const STATUS_LABELS = new Map<string, string>([
  ['queued', 'Queued'],
  ['running', 'Working'],
  ['done', 'Done'],
  ['cancelled', 'Cancelled'],
  ['error', 'Failed'],
]);

const STATUS_COLORS = new Map<string, ActivityStatusColor>([
  ['queued', 'neutral'],
  ['running', 'info'],
  ['done', 'success'],
  ['cancelled', 'neutral'],
  ['error', 'error'],
]);

const TERMINAL_STATES: ReadonlySet<string> = new Set(['done', 'cancelled', 'error']);
const LIVE_STATES: ReadonlySet<string> = new Set(['queued', 'running']);
const IMAGE_KINDS: ReadonlySet<string> = new Set(['image', 'entity_image']);

function cleanKey(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Trimmed non-empty text or null (shared job/activity field normalizer). */
export function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Wall-clock timestamps are positive unix-ms values; 0/negative/missing are absent. */
function validTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Human title for a job kind (`reply` -> Reply, unknown kinds kept raw). */
export function jobTitle(kind: string): string {
  const key = cleanKey(kind);
  return JOB_TITLES.get(key) ?? (key || 'Job');
}

/** Human title for a queued action type (`send` -> Reply, unknown types kept raw). */
export function actionTitle(type: string): string {
  const key = cleanKey(type);
  return ACTION_TITLES.get(key) ?? (key || 'Action');
}

// --- Normalized facts ------------------------------------------------------

interface ActivityFacts {
  source: 'job' | 'action';
  id: string;
  kind: string;
  actionType: string | null;
  state: string;
  owner: ActivityOwner | null;
  chatId: string | null;
  turnId: string | null;
  imageId: string | null;
  phase: string | null;
  priority: number;
  createdAt: number;
  updatedAt: number;
  job: ActivityJobDoc | null;
  action: QueuedActionRow | null;
}

function jobDocFacts(job: ActivityJobDoc): ActivityFacts {
  const owner = job.owner ?? null;
  const chatId =
    nonEmptyString(job.chatId) ??
    nonEmptyString(job.chat_id) ??
    (owner?.kind === 'chat' ? nonEmptyString(owner.id) : null);
  return {
    source: 'job',
    id: job.id,
    kind: job.kind,
    actionType: null,
    state: job.state,
    owner,
    chatId,
    turnId: nonEmptyString(job.turn_id),
    imageId: nonEmptyString(job.image_id),
    phase: nonEmptyString(job.phase),
    priority: finiteNumber(job.priority) ?? 0,
    createdAt: finiteNumber(job.created_at) ?? 0,
    updatedAt: finiteNumber(job.updated_at) ?? finiteNumber(job.localUpdatedAt) ?? 0,
    job,
    action: null,
  };
}

function actionRowFacts(row: QueuedActionRow): ActivityFacts {
  const owner = row.owner ?? null;
  const payload = recordValue(row.payload);
  const chatId =
    nonEmptyString(row.chatId) ?? (owner?.kind === 'chat' ? nonEmptyString(owner.id) : null);
  return {
    source: 'action',
    id: row.id,
    kind: row.kind,
    actionType: row.type,
    state: row.state,
    owner,
    chatId,
    turnId: payload ? nonEmptyString(payload.turn_id) : null,
    imageId: payload ? nonEmptyString(payload.image_id) : null,
    phase: null,
    priority: 0,
    createdAt: finiteNumber(row.createdAt) ?? 0,
    updatedAt: finiteNumber(row.updatedAt) ?? 0,
    job: null,
    action: row,
  };
}

function activityItemFacts(item: ActivityActiveItem): ActivityFacts {
  if (item.source === 'job') {
    const base = jobDocFacts(item.job);
    return {
      ...base,
      kind: nonEmptyString(item.kind) ?? base.kind,
      owner: item.owner ?? base.owner,
      chatId: base.chatId ?? nonEmptyString(item.chatId),
      state: item.state,
      phase: item.phase ?? base.phase,
      priority: finiteNumber(item.priority) ?? base.priority,
      createdAt: finiteNumber(item.createdAt) ?? base.createdAt,
      updatedAt: finiteNumber(item.updatedAt) ?? base.updatedAt,
    };
  }
  const base = actionRowFacts(item.action);
  return {
    ...base,
    kind: nonEmptyString(item.kind) ?? base.kind,
    owner: item.owner ?? base.owner,
    chatId: base.chatId ?? nonEmptyString(item.chatId),
    state: item.state,
    createdAt: finiteNumber(item.createdAt) ?? base.createdAt,
    updatedAt: finiteNumber(item.updatedAt) ?? base.updatedAt,
  };
}

function factsFor(item: ActivityHelperItem): ActivityFacts {
  if ('source' in item) return activityItemFacts(item as ActivityActiveItem);
  if ('type' in item) return actionRowFacts(item as QueuedActionRow);
  return jobDocFacts(item as ActivityJobDoc);
}

/** Chat id for a job/action: local chatId, wire chat_id, else chat-owner id. */
export function jobChatId(item: ActivityHelperItem): string | null {
  return factsFor(item).chatId;
}

/** True for image and entity-image job kinds (thumbnail-eligible jobs). */
export function isImageJob(item: ActivityHelperItem): boolean {
  return IMAGE_KINDS.has(factsFor(item).kind);
}

// --- Display labels --------------------------------------------------------

/** Human title for an active/completed activity row (job kind or action type). */
export function activityKindLabel(item: ActivityHelperItem): string {
  const facts = factsFor(item);
  if (facts.source === 'action') {
    const type = facts.actionType ?? facts.kind;
    const work = type === 'party' ? partyWork(recordValue(facts.action?.payload)) : '';
    return WORK_TITLES.get(work) ?? actionTitle(type);
  }
  return facts.job ? jobLabel(facts.job) : jobTitle(facts.kind);
}

/** A guided job is named by what it writes ("Guided greeting"). */
function jobLabel(job: ActivityJobDoc): string {
  const kind = isGuidedWork(job.kind, job.owner?.kind) ? guidedKind(job) : '';
  return kind ? `Guided ${kind.replaceAll('_', ' ')}` : (WORK_TITLES.get(job.work ?? '') ?? jobTitle(job.kind));
}

function guidedResult(job: ActivityJobDoc): Record<string, unknown> | null {
  return recordValue(job.artifacts?.find((entry) => entry.kind === 'guided')?.row);
}

function guidedKind(job: ActivityJobDoc): string {
  return guidedAboutOf(job)?.kind || cleanKey(guidedResult(job)?.kind);
}

/** The first words of what a guided job wrote; '' for other work. */
export function activityOpeningWords(job: ActivityJobDoc): string {
  return guidedOpeningWords(guidedResult(job)?.artifact);
}

function guidedTarget(about: GuidedAbout, names: ActivityNames): string {
  const { host, scenario } = about;
  if (host.book) return `Lorebook ${host.book.name}`;
  if (isGuidedNewHost(host)) return `New ${about.kind.replaceAll('_', ' ')}`;
  const record = host.hostKind === 'universe' ? names.universe : names.character;
  const name = cleanText(record?.(host.hostId)) ?? 'Deleted card';
  return scenario ? `${name} / ${scenario}` : name;
}

/** Display names for target labels; an unknown id is never shown to the user. */
export interface ActivityNames {
  chat?: (id: string) => string | undefined;
  universe?: (id: string) => string | undefined;
  character?: (id: string) => string | undefined;
}

/** Target/location text: what the job works on, by name. */
export function activityTargetLabel(item: ActivityHelperItem, names: ActivityNames = {}): string {
  const facts = factsFor(item);
  const lock = facts.job?.target_lock ?? null;
  const parts: string[] = [];
  const isGuided = isGuidedWork(facts.kind, facts.owner?.kind);
  const chatId = facts.chatId ?? nonEmptyString(lock?.chat_id);
  const named = (kind: 'chat' | 'universe' | 'character', id: string, fallback: string): string =>
    cleanText(names[kind]?.(id)) ?? fallback;

  const about = isGuided && facts.job ? guidedAboutOf(facts.job) : null;
  if (about) parts.push(guidedTarget(about, names));
  else if (isGuided) parts.push('Guided add');
  else if (facts.owner?.kind === 'guided') parts.push(facts.kind === 'music' ? 'Your own music' : 'Voice preview');
  if (chatId) parts.push(named('chat', chatId, 'Chat'));
  if (facts.imageId) parts.push('Picture');

  if (!chatId && !isGuided && facts.owner) {
    const ownerKind = cleanText(facts.owner.kind);
    const ownerId = nonEmptyString(facts.owner.id);
    if (ownerKind === 'universe' && ownerId) parts.push(named('universe', mediaUniverseId(ownerId), 'Universe'));
    else if (ownerKind === 'character' && ownerId) {
      parts.push(named('character', ownerId, 'Character'));
    }
  }

  if (lock && cleanText(lock.member)) parts.push('Party member');

  return parts.length > 0 ? parts.join(' / ') : 'No target';
}

function elapsedClock(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0:00';
  const totalSeconds = Math.floor(ms / 1000);
  const seconds = totalSeconds % 60;
  const minutesTotal = Math.floor(totalSeconds / 60);
  const minutes = minutesTotal % 60;
  const hours = Math.floor(minutesTotal / 60);
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${ss}`;
  return `${minutesTotal}:${ss}`;
}

function elapsedStart(facts: ActivityFacts): number | null {
  if (facts.job) {
    return (
      validTimestamp(facts.job.started_at) ??
      validTimestamp(facts.job.created_at) ??
      validTimestamp(facts.job.localUpdatedAt) ??
      validTimestamp(facts.createdAt)
    );
  }
  if (facts.action) {
    return (
      validTimestamp(facts.action.createdAt) ??
      validTimestamp(facts.createdAt) ??
      validTimestamp(facts.action.updatedAt) ??
      validTimestamp(facts.updatedAt)
    );
  }
  return validTimestamp(facts.createdAt);
}

function elapsedEnd(facts: ActivityFacts, nowMs: number): number {
  if (facts.job && TERMINAL_STATES.has(facts.state)) {
    return (
      validTimestamp(facts.job.finished_at) ??
      validTimestamp(facts.job.updated_at) ??
      validTimestamp(facts.job.localUpdatedAt) ??
      nowMs
    );
  }
  if (facts.action && TERMINAL_STATES.has(facts.state)) {
    return validTimestamp(facts.action.updatedAt) ?? validTimestamp(facts.updatedAt) ?? nowMs;
  }
  return nowMs;
}

/**
 * Elapsed label: live rows show elapsed from `started_at ?? created_at ??
 * localUpdatedAt` to `nowMs` as `M:SS` (or `H:MM:SS`); completed rows show
 * `took M:SS` from that start to `finished_at ?? updated_at ?? localUpdatedAt`.
 */
export function activityElapsedLabel(item: ActivityHelperItem, nowMs: number): string {
  const facts = factsFor(item);
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const start = elapsedStart(facts);
  const end = elapsedEnd(facts, now);
  const elapsed = start === null ? 0 : Math.max(0, end - start);
  const clock = elapsedClock(elapsed);
  return TERMINAL_STATES.has(facts.state) ? `took ${clock}` : clock;
}

/**
 * Retry/attempt labels for a job: attempt `Attempt N` once retried, retry
 * countdown from `retry_after` seconds relative to the job's local update, and
 * the last attempt-error summary when attempts reported failures.
 */
export function activityRetryLabel(item: ActivityHelperItem, nowMs: number): ActivityRetryLabels {
  const facts = factsFor(item);
  const job = facts.job;
  if (!job) return { attemptLabel: null, retryLabel: null, errorSummary: null };

  const retryAttempt = finiteNumber(job.retry_attempt);
  const attemptLabel =
    retryAttempt !== null && retryAttempt > 1 ? `Attempt ${Math.floor(retryAttempt)}` : null;

  let retryLabel: string | null = null;
  if (LIVE_STATES.has(facts.state)) {
    const retryAfter = finiteNumber(job.retry_after);
    const throttled = job.throttled === true;
    if ((retryAfter !== null && retryAfter > 0) || throttled) {
      if (retryAfter !== null && retryAfter > 0) {
        const base =
          validTimestamp(job.localUpdatedAt) ??
          validTimestamp(job.updated_at) ??
          validTimestamp(facts.updatedAt) ??
          validTimestamp(nowMs) ??
          0;
        const now = Number.isFinite(nowMs) ? nowMs : Date.now();
        const remainingSeconds = Math.ceil((base + retryAfter * 1000 - now) / 1000);
        retryLabel = remainingSeconds > 0 ? `Retry in ${remainingSeconds}s` : 'Retrying...';
      } else {
        retryLabel = 'Retrying...';
      }
    }
  }

  const errors = Array.isArray(job.attempt_errors) ? job.attempt_errors : [];
  let errorSummary: string | null = null;
  if (errors.length > 0) {
    const last = errors[errors.length - 1];
    const stage = cleanText(last?.stage);
    const message = cleanText(last?.message);
    const code = cleanText(last?.code);
    let core = '';
    if (stage && message) core = `${stage}: ${message}`;
    else if (message) core = message;
    else if (stage) core = stage;
    else if (code) core = code;
    if (code && code !== core) core = core.length > 0 ? `${core} (${code})` : code;
    if (errors.length > 1) {
      errorSummary = `${errors.length} attempt errors; last: ${core || 'unknown error'}`;
    } else {
      errorSummary = core || null;
    }
  }

  return { attemptLabel, retryLabel, errorSummary };
}

export type ActivityLive = Pick<LiveDoc, 'stages' | 'throttled'>;

export interface ActivityStageLine {
  id: string;
  /** Who writes it, when it is a party member. */
  memberId: string | null;
  author: string;
  label: string;
  tone: 'waiting' | 'writing' | 'done' | 'failed';
}

/** What a running reply does right now, one line for each speaker. */
export function activityStageLines(live: ActivityLive | undefined): ActivityStageLine[] {
  return (live?.stages ?? [])
    .filter((stage) => stage.state !== 'remove')
    .map((stage) => ({
      id: stage.id,
      memberId: stage.member_id || null,
      author: stage.author ?? '',
      ...stageProgress(stage),
    }));
}

function stageProgress(stage: LiveDoc['stages'][number]): Pick<ActivityStageLine, 'label' | 'tone'> {
  const words = wordCount(stage.text);
  const amount = `${words} ${words === 1 ? 'word' : 'words'}`;
  if (stage.state === 'error') return { label: cleanText(stage.error) ?? 'Failed', tone: 'failed' };
  if (stage.state === 'done') return { label: `Done, ${amount}`, tone: 'done' };
  if (words > 0) return { label: `Writing, ${amount}`, tone: 'writing' };
  if (stage.reasoning) {
    return { label: `Thinking, ${wordCount(stage.reasoning)} words`, tone: 'writing' };
  }
  return { label: 'Waiting for the first words', tone: 'waiting' };
}

function wordCount(text: string): number {
  return text.match(/\S+/g)?.length ?? 0;
}

/** "1 of 3 replies done" for a job that writes more than one reply (party), or how far a picture is. */
export function activityStagesLabel(item: ActivityHelperItem): string | null {
  const job = factsFor(item).job;
  const total = job?.stages_total ?? 0;
  return total > 1 ? `${job?.stages_committed ?? 0} of ${total} replies done` : pictureProgress(job) || null;
}

export function activityStatusLabel(item: ActivityHelperItem): string {
  const state = factsFor(item).state;
  return STATUS_LABELS.get(state) ?? state;
}

export function activityStatusColor(item: ActivityHelperItem): ActivityStatusColor {
  const state = factsFor(item).state;
  return STATUS_COLORS.get(state) ?? 'neutral';
}

// --- Completed filters / thumbnails / route visibility ---------------------

/** Filter completed jobs by tab using the jobs-core single-category mapping. */
export function filterCompletedByTab<T extends { kind: string }>(
  items: readonly T[],
  tab: ActivityFilterTab,
): T[] {
  if (tab === 'all') return [...items];
  return items.filter((item) => jobCategory(item) === tab);
}

/** Image id backing a completed media row thumbnail (job image id / outcome / action payload). */
export function jobThumbnailImageId(item: ActivityHelperItem): string | null {
  const facts = factsFor(item);
  if (!IMAGE_KINDS.has(facts.kind)) return null;
  const job = facts.job;
  if (job) {
    const direct = nonEmptyString(job.image_id);
    if (direct) return direct;
    const outcome = recordValue(job.outcome);
    const fromOutcome = outcome
      ? (nonEmptyString(outcome.image_id) ?? nonEmptyString(outcome.imageId))
      : null;
    if (fromOutcome) return fromOutcome;
  }
  if (facts.action) {
    const payload = recordValue(facts.action.payload);
    const fromPayload = payload
      ? (nonEmptyString(payload.image_id) ?? nonEmptyString(payload.imageId))
      : null;
    if (fromPayload) return fromPayload;
  }
  return null;
}

/**
 * Chat ids whose timeline/composer is visible in this window: the active chat
 * on `/chat/:id`, or the pinned chat on chat-context popout hosts. Activity and
 * Media popouts own their own surface flags (activityVisible/mediaVisible) and
 * never mark the chat timeline visible.
 */
export function visibleChatIdsForRoute(input: VisibleChatRouteInput): string[] {
  if (input.routeName === 'chat') {
    const activeChatId = input.activeChatId;
    if (typeof activeChatId !== 'string' || activeChatId.length === 0) return [];
    return [activeChatId];
  }
  if (input.routeName === 'popout') {
    const surfaceId = nonEmptyString(input.popoutSurface);
    const chatId = nonEmptyString(input.popoutChatId);
    if (!surfaceId || !chatId) return [];
    if (surfaceId === 'chat.activity' || surfaceId === 'chat.media') return [];
    if (surfaceId.startsWith('chat.')) return [chatId];
    return [];
  }
  return [];
}

/** True when either panel side is expanded and showing the given surface. */
export function panelLayoutShowsSurface(
  panels: ChatPanelsVisibility | null | undefined,
  surfaceId: string,
): boolean {
  if (!panels || !surfaceId) return false;
  const sides: readonly PanelLayoutVisibility[] = [panels.left, panels.right];
  return sides.some(
    (layout) => Boolean(layout) && layout.collapsed === false && layout.active === surfaceId,
  );
}

/**
 * Effective chat panel visibility by viewport mode. Wide (md+) uses the
 * persisted inline collapse/active state; narrow uses the ephemeral drawer side
 * (closed drawer shows no panel; an open drawer shows its side's active surface
 * regardless of the persisted collapsed flag the wide layout never renders).
 */
export function chatPanelVisibilityShowsSurface(input: ChatPanelVisibilityInput): boolean {
  if (!input.surfaceId) return false;
  if (!input.narrow) return panelLayoutShowsSurface(input.panels, input.surfaceId);
  const side = input.drawerSide;
  if (!side || !input.panels) return false;
  const layout = side === 'left' ? input.panels.left : input.panels.right;
  return Boolean(layout) && layout.active === input.surfaceId;
}

/** Popout host routes whose surface itself owns the Activity surface. */
export function popoutOwnsActivity(surfaceId: string | null | undefined): boolean {
  return cleanKey(surfaceId) === 'chat.activity';
}

/** Popout host routes whose surface itself owns the media lightbox/inspector. */
export function popoutOwnsMedia(surfaceId: string | null | undefined): boolean {
  const id = cleanKey(surfaceId);
  return id === 'chat.media' || id === 'media.lightbox' || id === 'media.inspector';
}

// --- Terminal toast text/color ---------------------------------------------

export function toastTitle(job: ActivityJobDoc): string {
  const base = jobLabel(job);
  if (job.state === 'done') return `${base} completed`;
  if (job.state === 'cancelled') return `${base} cancelled`;
  if (job.state === 'error') return `${base} failed`;
  return base;
}

export function toastDescription(job: ActivityJobDoc, names?: ActivityNames): string {
  const base = jobLabel(job);
  const target = activityTargetLabel(job, names);
  const hasTarget = target.length > 0 && target !== 'No target';
  if (job.state === 'error') {
    const message = cleanText(job.error) ?? `${base} failed`;
    const code = cleanText(job.code);
    const body = code ? `${message} (${code})` : message;
    return hasTarget ? `${body} - ${target}` : body;
  }
  if (job.state === 'cancelled') {
    return hasTarget ? `Cancelled - ${target}` : `${base} cancelled`;
  }
  if (job.state === 'done') {
    return hasTarget ? `Finished - ${target}` : `${base} completed`;
  }
  return hasTarget ? target : base;
}

export function toastColorForJob(job: Pick<ActivityJobDoc, 'state'>): ActivityToastColor {
  if (job.state === 'done') return 'success';
  if (job.state === 'error') return 'error';
  return 'neutral';
}
