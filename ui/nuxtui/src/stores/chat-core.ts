import { deriveTurns } from '@/shared/turns';
import { isTextAction } from '@/shared/jobs';
import type { LiveDoc, LiveStageDoc, OutboxRow, StageState } from '@/sync';
import type { JsonObject, JsonValue } from '../contracts/common';
import type {
  ChatImageResponse,
  ChatRow,
  ChatSettings,
  JobResponse,
} from '../contracts/wire.generated';
import { cloneValue, isDefinitiveError, isRecord, toUiError } from './helpers';
import type { SearchQuery, UiError } from './types';

// Pure chat projection, composer state, draft rules, and payload builders.
// No store/Dexie access so tests can cover every rule in Node.

export type Row = ChatRow;
export type ImageRow = ChatImageResponse;
export type Phase = string;
export type RowOrigin = string;
export type RowRole = string;
export type StageKind = string;
export type ActionType = string;

// --- Live stage + turn view models ------------------------------------------

export interface GroupedPartySection {
  character: string;
  text: string;
  complete: boolean;
}

export interface LiveStageVM {
  id: string;
  jobId: string;
  kind?: StageKind;
  state: StageState;
  role?: RowRole;
  memberId: string | null;
  position: number | null;
  text: string;
  /** Live-only reasoning text (never projected into committed rows). */
  reasoning: string;
  error: string | null;
  code: string | null;
  provisional: true;
  author: string;
  origin: RowOrigin;
  phase: Phase;
  /** Parsed `<turn character="Name">` sections for grouped party stages. */
  sections?: GroupedPartySection[];
  /** Committed reply this stage extends; its text is shown in that message. */
  extendRowId?: string;
  /** Committed party reply this stage writes a new version of, shown in it. */
  rewriteRowId?: string;
  /** Part of a regenerated turn, whose asked replies stay after it. */
  beforeAsked?: boolean;
  index: number;
}

export interface TurnVM {
  key: string;
  turnOrdinal: number;
  boundary: Row | null;
  rows: Row[];
  tailRows: Row[];
  /** True for the newest turn (the live tail destination). */
  isTail: boolean;
  orphan: boolean;
  liveStages: LiveStageVM[];
  hasLive: boolean;
}

export type TailState = 'empty' | 'user_ended' | 'assistant' | 'streaming';

/** Position of a reply's selected text among its variants. */
export interface RowVariants {
  index: number;
  total: number;
}

const NON_STAGE_KINDS = new Set<string>(['image', 'guided', 'tts', 'draft']);
const TERMINAL_STAGE_STATES = new Set<StageState>(['done', 'remove']);

export function isTextOperation(operation: ActionType | null | undefined): boolean {
  return !operation || isTextAction(operation);
}

export { isTextJobKind } from '@/shared/jobs';

/**
 * Parse grouped party output into `<turn character="Name">...</turn>` sections.
 * Unclosed trailing sections during streaming are returned with `complete:false`;
 * plain text without tags is returned as one anonymous section.
 */
export function parseGroupedPartyText(text: string): GroupedPartySection[] {
  if (!text || text.length === 0) return [];
  const openRe = /<turn\b[^>]*\b(?:character|name)\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/gi;
  const sections: GroupedPartySection[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = openRe.exec(text)) !== null) {
    if (match.index > cursor && sections.length === 0) {
      const prefix = text.slice(0, match.index);
      if (prefix.trim().length > 0) {
        sections.push({ character: '', text: prefix, complete: true });
      }
    }
    const character = (match[1] ?? match[2] ?? '').trim();
    const contentStart = match.index + match[0].length;
    const closeRe = /<\/turn\s*>/gi;
    closeRe.lastIndex = contentStart;
    const close = closeRe.exec(text);
    if (close) {
      sections.push({
        character,
        text: text.slice(contentStart, close.index),
        complete: true,
      });
      cursor = close.index + close[0].length;
      openRe.lastIndex = cursor;
    } else {
      sections.push({
        character,
        text: text.slice(contentStart),
        complete: false,
      });
      cursor = text.length;
      break;
    }
  }
  if (sections.length === 0) {
    return [{ character: '', text, complete: true }];
  }
  if (cursor < text.length && sections.length > 0) {
    // Trailing text after the last complete section (streaming tail).
    const tail = text.slice(cursor);
    if (tail.trim().length > 0) {
      const last = sections[sections.length - 1];
      if (last && last.complete) {
        // Keep trailing partial text visible until a closing tag arrives.
        sections.push({ character: '', text: tail, complete: false });
      }
    }
  }
  return sections;
}

function stageKindOf(stage: LiveDoc['stages'][number]): StageKind {
  if (stage.kind) return stage.kind;
  if (stage.member_id) return 'party';
  return 'main';
}

function isPartyKind(kind: string): boolean {
  return kind === 'party' || kind === 'party_group' || kind.startsWith('party:');
}

function isUniverseKind(kind: string): boolean {
  return kind === 'universe' || kind.startsWith('universe');
}

/**
 * Live reasoning is streamed into the live stage doc (`reasoning`), absent
 * from older persisted docs. Cast defensively so the pure projection works
 * before and after the sync layer adds the typed field.
 */
function stageReasoningOf(stage: LiveStageDoc): string {
  const value = (stage as LiveStageDoc & { reasoning?: string }).reasoning;
  return typeof value === 'string' ? value : '';
}

function stageToVM(
  stage: LiveDoc['stages'][number],
  live: LiveDoc,
  index: number,
): LiveStageVM {
  const kind = stageKindOf(stage);
  const memberId = stage.member_id || null;
  const party = isPartyKind(kind);
  const universe = isUniverseKind(kind);
  const origin: RowOrigin = stage.origin ?? (party ? 'party' : universe ? 'universe' : '');
  let phase: Phase = 'reply';
  if (party) phase = 'party';
  else if (universe) phase = 'universe';
  else if (kind === 'continue' || live.operation === 'continue') phase = 'continue';
  const author =
    stage.author ||
    (party ? (kind === 'party_group' ? 'Party' : memberId ?? 'Party') : universe ? 'Universe' : '');
  const text = stage.text ?? '';
  const vm: LiveStageVM = {
    id: stage.id,
    jobId: live.jobId,
    kind,
    state: stage.state,
    role: stage.role,
    memberId,
    position: stage.position ?? null,
    text,
    reasoning: stageReasoningOf(stage),
    error: stage.error ?? null,
    code: stage.code ?? null,
    provisional: true,
    author,
    origin,
    phase,
    index,
  };
  if (kind === 'continue' && live.extendRowId) vm.extendRowId = live.extendRowId;
  if (party && live.rewriteRowId) vm.rewriteRowId = live.rewriteRowId;
  else if (live.operation === 'regenerate') vm.beforeAsked = true;
  if (kind === 'party_group') {
    vm.sections = parseGroupedPartyText(text);
  }
  return vm;
}

function isTextStage(stage: LiveDoc['stages'][number]): boolean {
  const kind = stageKindOf(stage);
  if (NON_STAGE_KINDS.has(kind)) return false;
  if (TERMINAL_STAGE_STATES.has(stage.state)) return false;
  if (stage.state === 'error' && !stage.error && !stage.text) {
    // Keep error stages so the UI can show the attempt error notice.
    return true;
  }
  return true;
}

/**
 * Project canonical rows plus active live docs into turns. Live stages are
 * provisional overlays attached to the turn whose position span contains them
 * (positions after the last boundary belong to the newest turn).
 */
export function projectTurns(
  rows: readonly Row[],
  liveDocs: readonly LiveDoc[],
): TurnVM[] {
  const derived = deriveTurns(rows);
  const turns: TurnVM[] = derived.map((turn, index) => {
    const tailRows = turn.tail;
    return {
      key: turn.key,
      turnOrdinal: turn.ordinal,
      boundary: turn.boundary,
      rows: turn.rows,
      tailRows,
      isTail: index === derived.length - 1,
      orphan: turn.orphan,
      liveStages: [],
      hasLive: false,
    };
  });

  const stageVMs: LiveStageVM[] = [];
  for (const live of liveDocs) {
    live.stages.forEach((stage, index) => {
      if (!isTextStage(stage)) return;
      stageVMs.push(stageToVM(stage, live, index));
    });
  }
  if (stageVMs.length === 0) return turns;

  if (turns.length === 0) {
    turns.push({
      key: 'live',
      turnOrdinal: 0,
      boundary: null,
      rows: [],
      tailRows: [],
      isTail: true,
      orphan: false,
      liveStages: stageVMs,
      hasLive: true,
    });
    return turns;
  }

  const lastIdx = turns.length - 1;
  const lastBoundary = turns[lastIdx]?.boundary?.position;
  const lastBoundaryPos = typeof lastBoundary === 'number' ? lastBoundary : -Infinity;

  const targetIndexFor = (position: number | null): number => {
    if (position === null || position > lastBoundaryPos) return lastIdx;
    for (let i = 0; i < turns.length; i++) {
      const boundary = turns[i]?.boundary;
      if (!boundary) continue;
      const nextBoundary = turns[i + 1]?.boundary;
      const inSpan =
        boundary.position <= position &&
        (!nextBoundary || nextBoundary.position > position);
      if (inSpan) return i;
    }
    return lastIdx;
  };

  for (const vm of stageVMs) {
    const target = turns[targetIndexFor(vm.position)];
    if (target) target.liveStages.push(vm);
  }
  for (const turn of turns) {
    turn.liveStages.sort((a, b) => {
      const ap = a.position ?? Number.POSITIVE_INFINITY;
      const bp = b.position ?? Number.POSITIVE_INFINITY;
      if (ap !== bp) return ap - bp;
      return a.index - b.index;
    });
    turn.hasLive = turn.liveStages.length > 0;
  }
  return turns;
}

/** What one party member is doing right now, or how their last try ended. */
export interface PartyMemberActivity {
  state: 'waiting' | 'writing' | 'silent' | 'failed';
  /** Nobody else is part of the running call, so Stop stops only them. */
  alone?: boolean;
  message?: string;
}

/** The member of a stage; a stage seen first after a reconnect has only its name. */
function stageMemberId(stage: LiveStageDoc): string {
  if (stage.member_id && isPartyKind(stageKindOf(stage))) return stage.member_id;
  return /^party:(?!group$)(.+)$/.exec(stage.id)?.[1] ?? '';
}

/**
 * Activity by member id. A consolidated call names its members only as it
 * writes them, so each shows while their part is being written.
 */
export function partyActivity(
  members: readonly { id: string; name: string }[],
  liveDocs: readonly LiveDoc[],
  rows: readonly Row[],
  lastJob: (Pick<JobResponse, 'id' | 'state' | 'attempt_errors'> & Partial<Pick<JobResponse, 'outcome'>>) | null,
): Record<string, PartyMemberActivity> {
  const out: Record<string, PartyMemberActivity> = {};
  if (lastJob && (lastJob.state === 'done' || lastJob.state === 'error')) {
    const silent = (lastJob.outcome as { silent?: unknown } | undefined)?.silent;
    for (const { id } of members) {
      const failure = lastJob.attempt_errors?.find((attempt) => attempt.stage === `party:${id}`);
      const wrote = rows.some((row) => row.member_id === id && row.meta?.job_id === lastJob.id);
      if (failure && !wrote) out[id] = { state: 'failed', message: failure.message ?? '' };
      else if (Array.isArray(silent) && silent.includes(id)) out[id] = { state: 'silent' };
    }
  }
  for (const doc of liveDocs) {
    if (!isTextOperation(doc.operation)) continue;
    for (const stage of doc.stages) {
      if (stage.state !== 'start' && stage.state !== 'streaming') continue;
      const id = stageMemberId(stage);
      if (id) {
        out[id] = {
          state: stage.state === 'start' ? 'waiting' : 'writing',
          alone: doc.stages.length === 1,
        };
      } else if (stage.id === 'party:group') {
        const name = parseGroupedPartyText(stage.text)
          .find((section) => !section.complete && section.character)
          ?.character.trim()
          .toLowerCase();
        const member = name && members.find((one) => one.name.trim().toLowerCase() === name);
        if (member) out[member.id] = { state: 'writing' };
      }
    }
  }
  return out;
}

/** Determine the conversation tail state (drives continue/generate-reply). */
export function computeTailState(
  rows: readonly Row[],
  turns: readonly TurnVM[],
  liveDocs: readonly LiveDoc[],
): TailState {
  if (turns.some((turn) => turn.liveStages.length > 0)) return 'streaming';
  if (
    liveDocs.some(
      (doc) =>
        (doc.status === 'running' || doc.status === 'throttled') &&
        isTextOperation(doc.operation) &&
        doc.stages.some((stage) => !NON_STAGE_KINDS.has(stageKindOf(stage))),
    )
  ) {
    return 'streaming';
  }
  if (turns.length === 0) return 'empty';
  const lastRow = rows.length > 0 ? rows[rows.length - 1] : undefined;
  if (!lastRow) return 'empty';
  if (lastRow.role === 'user') return 'user_ended';
  const lastTurn = turns[turns.length - 1];
  if (lastTurn && lastTurn.tailRows.length === 0) return 'empty';
  return 'assistant';
}

export function canContinueTail(tailState: TailState, busy: boolean): boolean {
  return tailState === 'assistant' && !busy;
}

export function canGenerateReply(tailState: TailState, busy: boolean): boolean {
  return tailState === 'user_ended' && !busy;
}

/** All live stages flattened across turns (handy for indicators/tests). */
export function allLiveStages(turns: readonly TurnVM[]): LiveStageVM[] {
  const out: LiveStageVM[] = [];
  for (const turn of turns) out.push(...turn.liveStages);
  return out;
}

/**
 * Drop automatic pictures whose reply is gone: a regenerate deletes them on the
 * server. The job reports that (`image_deleted`); this covers one still being
 * made when its reply was replaced. Judged only once the picture's turn is loaded, and
 * with the server's exceptions (still being made, or has variants).
 */
export function withoutOrphanedImages(
  images: readonly ImageRow[],
  rows: readonly Row[],
): ImageRow[] {
  const known = new Set<string>();
  for (const row of rows) {
    known.add(row.id);
    for (const id of row.variants) known.add(id);
  }
  const varied = new Set(images.map((image) => image.variant_of));
  return images.filter(
    (image) =>
      !image.reply_row_id ||
      image.status === 'queued' ||
      image.status === 'generating' ||
      known.has(image.reply_row_id) ||
      !known.has(image.anchor_turn_id ?? '') ||
      varied.has(image.id),
  );
}

/** Variants of a reply row; a reply without alternatives is 1 of 1. */
export function rowVariants(row: Row): RowVariants {
  const total = row.variants.length;
  return total > 0 ? { index: row.variant_index, total } : { index: 0, total: 1 };
}

/** Variant index one step from the selected one, or null at the ends. */
export function stepVariantIndex(info: RowVariants, delta: -1 | 1): number | null {
  const next = info.index + delta;
  return next >= 0 && next < info.total ? next : null;
}

/** Replies a regenerate of the turn replaces; the ones asked for by name stay. */
export function replacedRows(turn: Pick<TurnAnchor, 'tailRows'>): Row[] {
  return turn.tailRows.filter((row) => row.meta?.asked !== true);
}

/**
 * True for a reply that one member of the party can write again on its own. The
 * rest of the turn stays, so only the newest turn is needed.
 */
export function canRewriteReply(
  turn: TurnVM,
  row: Row,
  memberIds: readonly string[],
): boolean {
  return (
    turn.isTail &&
    row.origin === 'party' &&
    memberIds.includes(row.member_id) &&
    turn.tailRows.some((candidate) => candidate.id === row.id)
  );
}

/**
 * True when "next" on the last variant may generate a new one without a
 * confirm (swipe): on a member's reply, or on the primary reply when a
 * regenerate would replace nothing else.
 */
export function canGenerateVariant(
  turn: TurnVM,
  rowId: string,
  memberIds: readonly string[] = [],
): boolean {
  if (!turn.isTail || turn.hasLive) return false;
  const row = turn.tailRows.find((candidate) => candidate.id === rowId);
  if (!row) return false;
  const info = rowVariants(row);
  if (info.index !== info.total - 1) return false;
  if (row.origin === 'party') return canRewriteReply(turn, row, memberIds);
  if (!turn.boundary || isGreetingBoundary(turn)) return false;
  const replaced = replacedRows(turn);
  return (
    replaced.length === 1 &&
    replaced[0]?.id === rowId &&
    row.origin === '' &&
    row.meta.phase !== 'continue'
  );
}

// --- Greeting variants ------------------------------------------------------

/** Read one chat setting value (chat settings values are a flat sparse map). */
export function chatSettingValue(
  settings: ChatSettings | null | undefined,
  key: string,
): unknown {
  return settings?.values?.[key];
}

export function greetingVariants(settings: ChatSettings | null | undefined): string[] {
  const greetings = chatSettingValue(settings, 'greetings');
  return Array.isArray(greetings)
    ? greetings.filter((item): item is string => typeof item === 'string')
    : [];
}

export function clampGreetingIndex(index: number | null | undefined, total: number): number {
  if (total <= 0) return 0;
  const value = typeof index === 'number' && Number.isFinite(index) ? Math.trunc(index) : 0;
  return Math.min(total - 1, Math.max(0, value));
}

export function stepGreetingIndex(current: number, total: number, delta: -1 | 1): number {
  if (total <= 0) return 0;
  const next = (current + delta + total) % total;
  return next;
}

/**
 * True when a turn's boundary is a scenario greeting. Greeting rows are swipe
 * variants (`greetings`/`greeting_index` settings), never regenerate/party
 * targets.
 */
export function isGreetingBoundary(turn: Pick<TurnAnchor, 'boundary'>): boolean {
  return turn.boundary?.origin === 'greeting';
}

// --- Composer state ---------------------------------------------------------

export type ComposerSendState =
  | 'empty'
  | 'text'
  | 'running'
  | 'running_with_text'
  | 'queued'
  | 'offline'
  | 'no_connection'
  | 'blocked';

export type ComposerBusy = 'idle' | 'queued' | 'running';
export type ConnectionValidity = 'ok' | 'missing' | 'invalid' | 'unknown';

export interface ComposerStateInput {
  draft: string;
  busy: ComposerBusy;
  /** Health/auth block reason for this chat (null when allowed). */
  blockReason: string | null;
  /** True when the global offline threshold blocks sends. */
  offlineBlocked: boolean;
  connection: ConnectionValidity;
  /** A failed (non-discardable) action pauses this chat's action queue. */
  failedActionBlocked?: boolean;
}

export interface ComposerState {
  sendState: ComposerSendState;
  canSend: boolean;
  canStop: boolean;
  sendDisabledReason: string | null;
}

export const COMPOSER_REASONS = {
  offline: 'You are offline. Sending is disabled until the connection returns.',
  noConnection: 'No connection selected. Pick a chat connection in chat settings.',
  invalidConnection: 'The selected connection no longer exists. Pick another in chat settings.',
  running: 'Generation in progress. Stop or use Stop & Send.',
  queued: 'Message queued. You can stop it while waiting.',
  failedAction: 'Resolve the failed action above (Retry or Discard) first.',
  empty: null,
} as const;

/**
 * Queued/inflight send row that still counts as a pending send. A row whose
 * job already reached a terminal state is a stale orphan (dead worker lease
 * awaiting the outbox lease sweep), not an in-flight generation.
 */
export function isPendingTextAction(
  row: Pick<OutboxRow, 'actionType' | 'state' | 'jobId'>,
  terminalJobIds: ReadonlySet<string>,
): boolean {
  if (!isTextAction(row.actionType)) return false;
  if (row.state !== 'pending' && row.state !== 'inflight') return false;
  return !(row.jobId != null && terminalJobIds.has(row.jobId));
}

/** Failed send that never reached the server (no job): safe to discard on a new send. */
export function isUnacceptedFailedSend(
  row: Pick<OutboxRow, 'actionType' | 'state' | 'jobId'>,
): boolean {
  return row.state === 'failed' && row.actionType === 'send' && !row.jobId;
}

/** Summarize active text job state + waiting outbox action into one busy value. */
export function deriveComposerBusy(input: {
  activeJobState: 'queued' | 'running' | null;
  hasPendingAction: boolean;
}): ComposerBusy {
  if (input.activeJobState === 'running') return 'running';
  if (input.activeJobState === 'queued' || input.hasPendingAction) return 'queued';
  return 'idle';
}

export function deriveComposerState(input: ComposerStateInput): ComposerState {
  const hasText = input.draft.trim().length > 0;
  const canStop = input.busy !== 'idle';

  if (input.offlineBlocked) {
    return {
      sendState: 'offline',
      canSend: false,
      canStop,
      sendDisabledReason: input.blockReason ?? COMPOSER_REASONS.offline,
    };
  }
  if (input.blockReason) {
    return {
      sendState: 'blocked',
      canSend: false,
      canStop,
      sendDisabledReason: input.blockReason,
    };
  }
  if (input.failedActionBlocked && input.busy !== 'running') {
    return {
      sendState: 'blocked',
      canSend: false,
      canStop,
      sendDisabledReason: COMPOSER_REASONS.failedAction,
    };
  }
  if (input.busy === 'queued') {
    return {
      sendState: 'queued',
      canSend: false,
      canStop: true,
      sendDisabledReason: COMPOSER_REASONS.queued,
    };
  }
  if (input.busy === 'running') {
    return {
      sendState: hasText ? 'running_with_text' : 'running',
      canSend: false,
      canStop: true,
      sendDisabledReason: hasText ? COMPOSER_REASONS.running : null,
    };
  }
  if (input.connection === 'missing') {
    return {
      sendState: 'no_connection',
      canSend: false,
      canStop,
      sendDisabledReason: COMPOSER_REASONS.noConnection,
    };
  }
  if (input.connection === 'invalid') {
    return {
      sendState: 'no_connection',
      canSend: false,
      canStop,
      sendDisabledReason: COMPOSER_REASONS.invalidConnection,
    };
  }
  if (!hasText) {
    return {
      sendState: 'empty',
      canSend: false,
      canStop: false,
      sendDisabledReason: null,
    };
  }
  return {
    sendState: 'text',
    canSend: true,
    canStop: false,
    sendDisabledReason: null,
  };
}

// --- Send/draft outcome rules ----------------------------------------------

export type SendOutcomeKind = 'accepted' | 'pre-seal-failure';

export interface DraftOutcomeDecision {
  /**
   * 'clear' deletes the draft, 'strip' keeps only `rest`, 'restore' writes the
   * attempt text back, 'keep' leaves it.
   */
  draft: 'clear' | 'strip' | 'restore' | 'keep';
  rest?: string;
  /** Restore chip text when the user typed something else meanwhile. */
  restoreChip: string | null;
}

/**
 * Draft rules: on acceptance drop the sent text (the whole draft, or its prefix
 * when the user kept typing); on pre-seal failure restore the attempt text (or
 * surface a restore chip if the user typed something else). `fromDraft` false
 * means the attempt never was the draft; unknown strips only at a word break.
 */
export function evaluateDraftAfterSend(
  outcome: SendOutcomeKind,
  attemptText: string,
  currentDraft: string,
  fromDraft?: boolean,
): DraftOutcomeDecision {
  if (outcome === 'accepted') {
    if (currentDraft === attemptText) return { draft: 'clear', restoreChip: null };
    if (fromDraft !== false && currentDraft.startsWith(attemptText)) {
      const tail = currentDraft.slice(attemptText.length);
      if (fromDraft || /^\s/.test(tail)) {
        return { draft: 'strip', rest: tail.trimStart(), restoreChip: null };
      }
    }
    return { draft: 'keep', restoreChip: null };
  }
  // Still holding the attempt (possibly with more typed after it).
  if (currentDraft.startsWith(attemptText)) return { draft: 'keep', restoreChip: null };
  if (currentDraft.trim() === '') return { draft: 'restore', restoreChip: null };
  return { draft: 'keep', restoreChip: attemptText };
}

export interface OutboxLike {
  messageKey: string;
  state: string;
  jobId?: string | null;
  actionType?: string;
  error?: unknown;
  group?: string;
  result?: unknown;
}

export type PendingSendOutcome =
  | { kind: 'waiting' }
  | { kind: 'accepted' }
  /** Stopped before the server wrote anything: give the text back, no error. */
  | { kind: 'unsent' }
  | { kind: 'pre-seal-failure'; error: UiError; definitive: boolean }
  | { kind: 'post-seal-failure'; error: UiError };

/** The text of a chat's send that the outbox has not completed (or failed), else null. */
export function unsettledSendText(
  row: Pick<OutboxRow, 'chatId' | 'intentKind' | 'actionType' | 'state' | 'payload'>,
  chatId: string,
): string | null {
  if (row.intentKind !== 'action-stream' || row.actionType !== 'send') return null;
  if (row.state === 'done' || row.chatId !== chatId) return null;
  const text = isRecord(row.payload) ? row.payload.text : null;
  return typeof text === 'string' && text.trim() !== '' ? text : null;
}

/** Classify an outbox row for a tracked send (acceptance = stream/job started). */
export function classifyPendingSendOutbox(row: OutboxLike | undefined): PendingSendOutcome {
  if (!row) return { kind: 'waiting' };
  if (row.state === 'done') {
    const stopped = isRecord(row.result) && row.result.kind === 'cancelled';
    return { kind: stopped && !row.jobId ? 'unsent' : 'accepted' };
  }
  if (row.state === 'inflight' && row.jobId) return { kind: 'accepted' };
  if (row.state === 'failed') {
    const error = toUiError(row.error);
    if (row.jobId) return { kind: 'post-seal-failure', error };
    return { kind: 'pre-seal-failure', error, definitive: isDefinitiveError(row.error) };
  }
  return { kind: 'waiting' };
}

/** A 409 that is not a revision conflict: another generation holds the chat. */
export function isBusyActionError(error: Pick<UiError, 'code' | 'status'>): boolean {
  return error.code === 'busy' || (error.status === 409 && error.code !== 'conflict');
}

/** Normalize action errors; 409 busy becomes the "generation in progress" notice. */
export function normalizeChatActionError(error: unknown): UiError {
  const ui = toUiError(error);
  if (isBusyActionError(ui)) {
    return { ...ui, message: 'Generation in progress' };
  }
  return ui;
}

// --- Payload builders -------------------------------------------------------

export interface TurnAnchor {
  boundary: Row | null;
  rows: Row[];
  tailRows: Row[];
}

function turnAnchorRow(turn: TurnAnchor): Row | null {
  if (turn.boundary) return turn.boundary;
  return turn.tailRows[0] ?? turn.rows[0] ?? null;
}

/** Chat send payload (`{text}`; connection selection lives in chat settings). */
export function buildSendPayload(text: string): JsonObject {
  return { text };
}

export function buildContinuePayload(): JsonObject {
  return {};
}

/** Without members: the party block again. With them: these reply now, in this order. */
export function buildPartyPayload(memberIds: readonly string[] = []): JsonObject {
  return memberIds.length > 0 ? { member_ids: [...memberIds] } : {};
}

/** One regenerate stage spec in the server action payload. */
export interface RegenerateStageSpec {
  stage: string;
  kind?: string;
  role?: string;
  author?: string;
  member_id?: string;
  origin?: string;
  meta?: { phase?: string; job_id?: string };
}

export interface RegeneratePayloadOptions {
  keepThrough?: string | null;
  stages?: RegenerateStageSpec[] | null;
  /** One-off guidance for the main reply; never saved in the chat. */
  direction?: string | null;
}

/**
 * Regenerate payload uses camelCase `keepThrough` and stage spec objects
 * (`{stage, kind?, role?, author?, member_id?, origin?, meta?}`).
 */
export function buildRegeneratePayload(opts: RegeneratePayloadOptions): JsonObject {
  const payload: JsonObject = {};
  if (opts.keepThrough) payload.keepThrough = opts.keepThrough;
  if (opts.stages && opts.stages.length > 0) {
    payload.stages = opts.stages.map((stage) => cloneValue(stage)) as unknown as JsonValue;
  }
  const direction = opts.direction?.trim();
  if (direction) payload.direction = direction;
  return payload;
}

const MAIN_STAGE: RegenerateStageSpec = { stage: 'main' };
const PARTY_STAGE: RegenerateStageSpec = {
  stage: 'party',
  kind: 'party',
  role: 'assistant',
  origin: 'party',
};

/** R2: regenerate the primary reply of a turn (keeps the boundary). */
export function buildRegeneratePrimaryPayload(
  turn: TurnAnchor,
  direction?: string,
): JsonObject | null {
  if (isGreetingBoundary(turn)) return null;
  const keep = turn.boundary ?? turnAnchorRow(turn);
  if (!keep) return null;
  return buildRegeneratePayload({ keepThrough: keep.id, stages: [MAIN_STAGE], direction });
}

/** A new version of one party member's reply; the rest of the turn stays. */
export function buildRewriteReplyPayload(rowId: string): JsonObject {
  return { row_id: rowId };
}

/** R3: regenerate the party block after the main reply; null without one. */
export function buildRegeneratePartyPayload(turn: TurnAnchor): JsonObject | null {
  if (isGreetingBoundary(turn)) return null;
  let keep: Row | null = null;
  for (let i = turn.tailRows.length - 1; i >= 0; i--) {
    const row = turn.tailRows[i];
    if (row?.origin === '' && row.role === 'assistant') {
      keep = row;
      break;
    }
  }
  if (!keep) return null;
  return buildRegeneratePayload({ keepThrough: keep.id, stages: [PARTY_STAGE] });
}

/** R4: regenerate the whole turn (main + party when the turn/roster has party). */
export function buildRegenerateTurnPayload(
  turn: TurnAnchor,
  opts: { hasEnabledParty?: boolean; direction?: string } = {},
): JsonObject | null {
  if (isGreetingBoundary(turn)) return null;
  const keep = turn.boundary ?? turnAnchorRow(turn);
  if (!keep) return null;
  const hasParty =
    opts.hasEnabledParty === true || replacedRows(turn).some((row) => row.origin === 'party');
  return buildRegeneratePayload({
    keepThrough: keep.id,
    stages: hasParty ? [MAIN_STAGE, PARTY_STAGE] : [MAIN_STAGE],
    direction: opts.direction,
  });
}

/** R5: generate a reply on an empty (user-ended) tail. */
export function buildGenerateReplyPayload(turn: TurnAnchor): JsonObject | null {
  if (isGreetingBoundary(turn)) return null;
  if (!turn.boundary) return null;
  if (turn.tailRows.length > 0) return null;
  return buildRegeneratePayload({ keepThrough: turn.boundary.id, stages: [MAIN_STAGE] });
}

/** True when a turn can target R2 primary regenerate (never a greeting turn). */
export function canRegeneratePrimary(turn: TurnAnchor): boolean {
  return buildRegeneratePrimaryPayload(turn) !== null;
}

/** True when a turn can target R3 party regenerate (never a greeting turn). */
export function canRegenerateParty(turn: TurnAnchor): boolean {
  return buildRegeneratePartyPayload(turn) !== null;
}

/** True when a turn can target R4 whole-turn regenerate (never a greeting turn). */
export function canRegenerateTurn(
  turn: TurnAnchor,
  opts: { hasEnabledParty?: boolean } = {},
): boolean {
  return buildRegenerateTurnPayload(turn, opts) !== null;
}

/** True when a turn can target R5 generate-reply (empty tail, non-greeting boundary). */
export function canGenerateReplyTurn(turn: TurnAnchor): boolean {
  return buildGenerateReplyPayload(turn) !== null;
}

/**
 * Build search query params for the server routes (only `q` and `limit`).
 */
export function searchQueryParams(
  query: SearchQuery,
): Record<string, string | number | boolean | null | undefined> {
  const out: Record<string, string | number | boolean | null | undefined> = {
    q: query.q ?? '',
  };
  if (query.limit !== undefined) out.limit = query.limit;
  if (query.cursor) out.cursor = query.cursor;
  return out;
}

/** Deep-clone a turn anchor subset for confirm-time count recomputation. */
export function cloneTurnAnchor(turn: TurnAnchor): TurnAnchor {
  return cloneValue({
    boundary: turn.boundary,
    rows: turn.rows,
    tailRows: turn.tailRows,
  });
}
