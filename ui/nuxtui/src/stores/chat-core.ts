import { deriveTurns } from '@/shared/turns';
import type { LiveDoc, LiveStageDoc, OutboxRow, StageState } from '@/sync';
import type { JsonObject, JsonValue } from '../contracts/common';
import type {
  ChatImageResponse,
  ChatRow,
  ChatSettings,
  ChatStage,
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
  index: number;
}

export interface VariantGroup {
  key: string;
  /** Server overlay stage name (candidate selection/removal target). */
  stage: string;
  phase: Phase;
  origin: RowOrigin;
  memberId: string | null;
  /** Bound canonical row ids (one row per stage slot; candidates are texts). */
  rowIds: string[];
  candidates: string[];
  selectedIndex: number;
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
  variantGroups: VariantGroup[];
  hasLive: boolean;
}

export type TailState = 'empty' | 'user_ended' | 'assistant' | 'streaming';

export interface RowVariants {
  group: VariantGroup;
  rowIds: string[];
  candidates: string[];
  index: number;
  total: number;
}

const TEXT_OPERATIONS = new Set(['send', 'regenerate', 'continue', 'party']);
const NON_STAGE_KINDS = new Set<string>(['image', 'guided']);
const TERMINAL_STAGE_STATES = new Set<StageState>(['done', 'remove']);

export function isTextOperation(operation: ActionType | null | undefined): boolean {
  if (!operation) return true;
  if (operation === 'cancel') return false;
  if (operation === 'image' || operation === 'image.regenerate' || operation === 'image.generate') {
    return false;
  }
  if (operation === 'card' || operation === 'guided') return false;
  return TEXT_OPERATIONS.has(operation);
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
    (party ? (kind === 'party_group' ? 'Party' : memberId ?? 'Party') : universe ? 'Universe' : 'Assistant');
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

function variantGroupsForTurn(
  tailRows: Row[],
  stages: readonly ChatStage[],
): VariantGroup[] {
  if (tailRows.length === 0 || stages.length === 0) return [];
  const byId = new Map(tailRows.map((row) => [row.id, row]));
  const groups: VariantGroup[] = [];
  for (const stage of stages) {
    const rowId = stage.row_id;
    if (!rowId) continue;
    const row = byId.get(rowId);
    if (!row) continue;
    const candidates = Array.isArray(stage.candidates) ? [...stage.candidates] : [];
    if (candidates.length === 0) continue;
    const selectedIndex =
      stage.selected >= 0 && stage.selected < candidates.length ? stage.selected : 0;
    groups.push({
      key: stage.stage,
      stage: stage.stage,
      phase: (row.meta?.phase ?? '') as Phase,
      origin: row.origin,
      memberId: row.member_id || null,
      rowIds: [row.id],
      candidates,
      selectedIndex,
    });
  }
  return groups;
}

/**
 * Project canonical rows plus active live docs into turns. Live stages are
 * provisional overlays attached to the turn whose position span contains them
 * (positions after the last boundary belong to the newest turn). Variant
 * groups come from server-authoritative turn-overlay stages (bound row +
 * candidates + selected index), never from duplicate same-phase rows.
 */
export function projectTurns(
  rows: readonly Row[],
  liveDocs: readonly LiveDoc[],
  stages: readonly ChatStage[] = [],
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
      variantGroups: variantGroupsForTurn(tailRows, stages),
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
      variantGroups: [],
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

/** Variant group containing a row within a turn (or null). */
export function variantsForRow(turn: TurnVM, rowId: string): RowVariants | null {
  for (const group of turn.variantGroups) {
    if (group.rowIds.indexOf(rowId) >= 0) {
      return {
        group,
        rowIds: group.rowIds,
        candidates: group.candidates,
        index: group.selectedIndex,
        total: group.candidates.length,
      };
    }
  }
  return null;
}

/** Next/previous candidate index inside a row's stage variant group (clamped). */
export function stepVariantIndex(info: RowVariants, delta: -1 | 1): number | null {
  if (!info || info.total <= 1) return null;
  const nextIndex = Math.min(info.total - 1, Math.max(0, info.index + delta));
  if (nextIndex === info.index) return null;
  return nextIndex;
}

/**
 * True when "next" on the last variant may generate a new one without a
 * confirm (swipe). Regeneration deletes every row after the boundary and only
 * the server-held main-stage candidates survive, so this requires the newest
 * turn, a sole reply row, and a selected candidate equal to the row text
 * (edited rows and rows without a stage would lose their text).
 */
export function canGenerateVariant(turn: TurnVM, rowId: string): boolean {
  if (!turn.isTail || turn.hasLive || !turn.boundary || isGreetingBoundary(turn)) return false;
  const row = turn.tailRows[0];
  if (turn.tailRows.length !== 1 || !row || row.id !== rowId) return false;
  const info = variantsForRow(turn, rowId);
  if (!info || info.group.stage !== MAIN_STAGE.stage) return false;
  return info.index === info.total - 1 && info.candidates[info.index] === row.text;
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
export function isPendingSendRow(
  row: Pick<OutboxRow, 'actionType' | 'state' | 'jobId'>,
  terminalJobIds: ReadonlySet<string>,
): boolean {
  if (row.actionType !== 'send') return false;
  if (row.state !== 'pending' && row.state !== 'inflight') return false;
  return !(row.jobId != null && terminalJobIds.has(row.jobId));
}

/** Failed send that never reached the server (no job): safe to discard on a new send. */
export function isUnacceptedFailedSend(
  row: Pick<OutboxRow, 'actionType' | 'state' | 'jobId'>,
): boolean {
  return row.state === 'failed' && row.actionType === 'send' && !row.jobId;
}

/** Summarize active text job state + pending outbox send into one busy value. */
export function deriveComposerBusy(input: {
  activeJobState: 'queued' | 'running' | null;
  hasPendingSend: boolean;
}): ComposerBusy {
  if (input.activeJobState === 'running') return 'running';
  if (input.activeJobState === 'queued' || input.hasPendingSend) return 'queued';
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
  /** 'clear' deletes the draft, 'restore' writes the attempt text back, 'keep' leaves it. */
  draft: 'clear' | 'restore' | 'keep';
  /** Restore chip text when the user typed something else meanwhile. */
  restoreChip: string | null;
}

/**
 * Draft rules: clear only on acceptance when unchanged; on pre-seal failure
 * restore the attempt text (or surface a restore chip if the user typed).
 */
export function evaluateDraftAfterSend(
  outcome: SendOutcomeKind,
  attemptText: string,
  currentDraft: string,
): DraftOutcomeDecision {
  if (outcome === 'accepted') {
    if (currentDraft === attemptText) return { draft: 'clear', restoreChip: null };
    return { draft: 'keep', restoreChip: null };
  }
  if (currentDraft === attemptText) return { draft: 'keep', restoreChip: null };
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

export interface PendingSendOutboxRow {
  messageKey: string;
  chatId?: string;
  intentKind?: string;
  actionType?: string;
  state: string;
  payload?: unknown;
  createdAt?: number;
}

export interface RehydratedPendingSend {
  messageKey: string;
  chatId: string;
  text: string;
  createdAt: number;
}

/**
 * Rebuild tracked pending-send state from an outbox row after reload or
 * window switch. Only unresolved (`pending`/`inflight`/`failed`) send intents
 * for the chat with a non-empty text payload are rehydrated; completed sends
 * were already applied by the window that processed their acceptance.
 */
export function pendingSendFromOutboxRow(
  row: PendingSendOutboxRow,
  chatId: string,
): RehydratedPendingSend | null {
  if (row.intentKind !== 'action-stream') return null;
  if (row.actionType !== 'send') return null;
  if (row.state === 'done') return null;
  if (row.chatId !== chatId) return null;
  const payload = row.payload;
  if (!isRecord(payload)) return null;
  const text = payload.text;
  if (typeof text !== 'string' || text.trim().length === 0) return null;
  return {
    messageKey: row.messageKey,
    chatId,
    text,
    createdAt: typeof row.createdAt === 'number' ? row.createdAt : 0,
  };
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

/** Normalize action errors; 409 busy becomes the "generation in progress" notice. */
export function normalizeChatActionError(error: unknown): UiError {
  const ui = toUiError(error);
  if (ui.code === 'busy' || (ui.status === 409 && ui.code !== 'conflict')) {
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

export function buildPartyPayload(): JsonObject {
  return {};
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
export function buildRegeneratePrimaryPayload(turn: TurnAnchor): JsonObject | null {
  if (isGreetingBoundary(turn)) return null;
  const keep = turn.boundary ?? turnAnchorRow(turn);
  if (!keep) return null;
  return buildRegeneratePayload({ keepThrough: keep.id, stages: [MAIN_STAGE] });
}

/** R3: regenerate the party block only (keeps the main reply when present). */
export function buildRegeneratePartyPayload(turn: TurnAnchor): JsonObject | null {
  if (isGreetingBoundary(turn)) return null;
  let keep: Row | null = turn.boundary;
  for (let i = turn.tailRows.length - 1; i >= 0; i--) {
    const row = turn.tailRows[i];
    if (row && row.origin !== 'party') {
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
  opts: { hasEnabledParty?: boolean } = {},
): JsonObject | null {
  if (isGreetingBoundary(turn)) return null;
  const keep = turn.boundary ?? turnAnchorRow(turn);
  if (!keep) return null;
  const hasParty =
    opts.hasEnabledParty === true || turn.tailRows.some((row) => row.origin === 'party');
  return buildRegeneratePayload({
    keepThrough: keep.id,
    stages: hasParty ? [MAIN_STAGE, PARTY_STAGE] : [MAIN_STAGE],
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
