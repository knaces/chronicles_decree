import { z } from 'zod';
import type { ZodError } from 'zod';
import { ChatImageResponseSchema, ChatRowSchema } from '../contracts/wire.generated';
import type {
  ActionOwner,
  ChatImageResponse,
  ChatRow,
} from '../contracts/wire.generated';
import type { JsonObject } from '../contracts/common';
import type { SseFrame } from './sse';
import { errorMessage } from '../shared/errors';
import {
  chatLastSeqKey,
  db,
  jobChatKey,
  jobCursorKey,
  jobMembersKey,
  jobKindForOperation,
  mirroredRow,
} from './db';
import { noteChatChange } from './chat-changes';
import type {
  AudioPartRow,
  GuidedArtifactRow,
  MessageDraftRow,
  ImageDoc,
  JobDoc,
  LiveArtifactDoc,
  LiveDoc,
  LiveStageDoc,
  StageState,
} from './db';

// Stream frame validation, pure live-turn reducer, and the coalescing Dexie
// applier used by the worker. Frame `event:` selects the event name; payload
// JSON never carries an `event` field. Deltas mutate in-memory state
// immediately; Dexie writes are coalesced (~40ms per job) and flushed before
// reasoning, commit, stage transitions, retractions, terminals and explicit
// flush. Reasoning is memory-only live state (never canonical rows).

export class StreamProtocolError extends Error {
  readonly code = 'stream_protocol';
  readonly jobId?: string;

  constructor(message: string, jobId?: string) {
    super(message);
    this.name = 'StreamProtocolError';
    this.jobId = jobId;
  }
}

// --- Event payload schemas (server internal/generation/types.go) -----------

const StageSpecSchema = z.looseObject({
  stage: z.string(),
  kind: z.string().optional(),
  role: z.string().optional(),
  author: z.string().optional(),
  member_id: z.string().optional(),
  origin: z.string().optional(),
  position: z.number().int(),
});

const ReservedTargetSchema = z.looseObject({
  stage: z.string(),
  row_id: z.string(),
  member: z.string(),
  position: z.number().int(),
});

const StartEventSchema = z.looseObject({
  job_id: z.string(),
  action_id: z.string(),
  chat_id: z.string().optional(),
  operation: z.string(),
  work: z.string().optional(),
  stages: z.array(StageSpecSchema),
  reserved: z.array(ReservedTargetSchema).optional(),
  boundary_id: z.string().optional(),
  boundary_position: z.number().int().optional(),
  primary_position: z.number().int().optional(),
  keep_through_row_id: z.string().optional(),
  tail_row_id: z.string().optional(),
  extend_row_id: z.string().optional(),
  rewrite_row_id: z.string().optional(),
});

const CommitEventSchema = z.looseObject({
  rows: z.array(ChatRowSchema),
  stage: z.string().optional(),
});

const DeltaEventSchema = z.looseObject({
  stage: z.string(),
  sequence: z.number().int(),
  text: z.string(),
});

const ReasoningEventSchema = z.looseObject({
  stage: z.string(),
  sequence: z.number().int(),
  text: z.string(),
});

const RetractEventSchema = z.looseObject({
  stage: z.string(),
  runes: z.number().int(),
});

const StageEventSchema = z.looseObject({
  stage: z.string(),
  state: z.enum(['start', 'done', 'remove', 'error']),
  error: z.string().optional(),
  code: z.string().optional(),
});

const ThrottledEventSchema = z.looseObject({
  job_id: z.string().optional(),
  attempt: z.number().int(),
  retry_after: z.number().int(),
  network: z.boolean(),
});

const ArtifactEventSchema = z.looseObject({
  kind: z.string(),
  row: z.unknown(),
});

const StageSnapshotSchema = z.looseObject({
  stage: z.string(),
  state: z.string(),
  error: z.string().optional(),
  code: z.string().optional(),
});

const ArtifactSnapshotSchema = z.looseObject({
  kind: z.string(),
  row: z.unknown(),
});

const SnapshotEventSchema = z.looseObject({
  job_id: z.string(),
  state: z.string(),
  last_seq: z.number().int(),
  stages: z.array(StageSnapshotSchema),
  provisional: z.record(z.string(), z.string()).optional(),
  reasoning: z.record(z.string(), z.string()).optional(),
  committed_rows: z.array(ChatRowSchema).optional(),
  artifacts: z.array(ArtifactSnapshotSchema).optional(),
  outcome: z.record(z.string(), z.unknown()).optional(),
  error: z.string().optional(),
  code: z.string().optional(),
  // The reply a continue extends; absent otherwise.
  extend_row_id: z.string().optional(),
  // The party reply that gets a new version; absent otherwise.
  rewrite_row_id: z.string().optional(),
  // The user's message a send wrote; absent when it wrote none.
  message_id: z.string().optional(),
  // Reply-stage counts; an absent field means 0.
  stages_total: z.number().int().optional(),
  stages_committed: z.number().int().optional(),
  image_percent: z.number().int().optional(),
  images_ahead: z.number().int().optional(),
});

const ProgressEventSchema = z.looseObject({
  stages_total: z.number().int().optional(),
  stages_committed: z.number().int().optional(),
  image_percent: z.number().int().optional(),
  images_ahead: z.number().int().optional(),
});

const JobDoneEventSchema = z.looseObject({
  job_id: z.string(),
  outcome: z.record(z.string(), z.unknown()).optional(),
});

const CancelledEventSchema = z.looseObject({
  job_id: z.string(),
});

const ErrorEventSchema = z.looseObject({
  job_id: z.string().optional(),
  error: z.string(),
  code: z.string(),
  details: z.unknown().optional(),
});

const GuidedArtifactRowSchema = z.looseObject({
  kind: z.string(),
  artifact: z.unknown(),
  sources: z.array(z.looseObject({ url: z.string(), title: z.string().optional() })).optional(),
});

const AudioPartRowSchema = z.looseObject({
  id: z.string(),
  row_id: z.string(),
  part: z.number().int(),
  parts: z.number().int(),
});

const MessageDraftRowSchema = z.looseObject({ text: z.string() });

export interface StartStageSpec {
  stage: string;
  kind?: string;
  role?: string;
  author?: string;
  member_id?: string;
  origin?: string;
  position: number;
}

export interface StartReservedTarget {
  stage: string;
  row_id: string;
  member: string;
  position: number;
}

export interface StartPayload {
  job_id: string;
  action_id: string;
  chat_id?: string;
  operation: string;
  work?: string;
  stages: StartStageSpec[];
  reserved?: StartReservedTarget[];
  boundary_id?: string;
  boundary_position?: number;
  primary_position?: number;
  keep_through_row_id?: string;
  tail_row_id?: string;
  extend_row_id?: string;
  rewrite_row_id?: string;
}

export interface CommitPayload {
  rows: ChatRow[];
  stage?: string;
}

export interface DeltaPayload {
  stage: string;
  sequence: number;
  text: string;
}

export interface ReasoningPayload {
  stage: string;
  sequence: number;
  text: string;
}

export interface RetractPayload {
  stage: string;
  runes: number;
}

export type StageEventState = 'start' | 'done' | 'remove' | 'error';

export interface StagePayload {
  stage: string;
  state: StageEventState;
  error?: string;
  code?: string;
}

export interface ThrottledPayload {
  job_id?: string;
  attempt: number;
  retry_after: number;
  network: boolean;
}

export interface ArtifactPayload {
  kind: string;
  row: unknown;
}

export interface StageSnapshot {
  stage: string;
  state: string;
  error?: string;
  code?: string;
}

export interface ArtifactSnapshot {
  kind: string;
  row: unknown;
}

export interface SnapshotPayload {
  job_id: string;
  state: string;
  last_seq: number;
  stages: StageSnapshot[];
  provisional?: Record<string, string>;
  reasoning?: Record<string, string>;
  committed_rows?: ChatRow[];
  artifacts?: ArtifactSnapshot[];
  outcome?: Record<string, unknown>;
  error?: string;
  code?: string;
  extend_row_id?: string;
  rewrite_row_id?: string;
  message_id?: string;
  stages_total?: number;
  stages_committed?: number;
  image_percent?: number;
  images_ahead?: number;
}

export interface ProgressPayload {
  stages_total?: number;
  stages_committed?: number;
  image_percent?: number;
  images_ahead?: number;
}

export interface JobDonePayload {
  job_id: string;
  outcome?: Record<string, unknown>;
}

export interface CancelledPayload {
  job_id: string;
}

export interface ErrorPayload {
  /** Absent only on transport-level failures raised outside a job. */
  job_id?: string;
  error: string;
  code: string;
  details?: unknown;
}

export type StreamEvent =
  | ({ event: 'start' } & StartPayload)
  | ({ event: 'commit' } & CommitPayload)
  | ({ event: 'delta' } & DeltaPayload)
  | ({ event: 'reasoning' } & ReasoningPayload)
  | ({ event: 'retract' } & RetractPayload)
  | ({ event: 'stage' } & StagePayload)
  | ({ event: 'artifact' } & ArtifactPayload)
  | ({ event: 'snapshot' } & SnapshotPayload)
  | ({ event: 'progress' } & ProgressPayload)
  | ({ event: 'throttled' } & ThrottledPayload)
  | ({ event: 'job_done' } & JobDonePayload)
  | ({ event: 'cancelled' } & CancelledPayload)
  | ({ event: 'error' } & ErrorPayload);

/**
 * Whether an event of a send says that its message is in the chat: the server
 * writes it before `start`, and a snapshot names it. A job id alone does not:
 * the job exists while the provider may still refuse the request.
 */
export function messageWritten(event: StreamEvent): boolean {
  return event.event === 'start' || (event.event === 'snapshot' && !!event.message_id);
}

export const STREAM_EVENT_NAMES = [
  'start',
  'commit',
  'delta',
  'reasoning',
  'retract',
  'stage',
  'artifact',
  'snapshot',
  'progress',
  'throttled',
  'job_done',
  'cancelled',
  'error',
] as const;

const KNOWN_EVENTS = new Set<string>(STREAM_EVENT_NAMES);

function issueText(error: ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.map(String).join('.')}: ${issue.message}`)
    .join('; ');
}

function payloadError(name: string, error: ZodError): StreamProtocolError {
  return new StreamProtocolError(`Invalid "${name}" stream event payload: ${issueText(error)}`);
}

function parsePayload<T>(schema: z.ZodType<T>, name: string, json: unknown): T {
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw payloadError(name, parsed.error);
  return parsed.data;
}

function validateArtifactRow(kind: string, row: unknown, name: string): unknown {
  if (kind === 'image') {
    const parsed = ChatImageResponseSchema.safeParse(row);
    if (!parsed.success) throw payloadError(name, parsed.error);
    return parsed.data;
  }
  if (kind === 'audio') {
    const parsed = AudioPartRowSchema.safeParse(row);
    if (!parsed.success) throw payloadError(name, parsed.error);
    return parsed.data;
  }
  if (kind === 'draft') {
    const parsed = MessageDraftRowSchema.safeParse(row);
    if (!parsed.success) throw payloadError(name, parsed.error);
    return parsed.data;
  }
  if (kind === 'guided') {
    const parsed = GuidedArtifactRowSchema.safeParse(row);
    if (!parsed.success) throw payloadError(name, parsed.error);
    return parsed.data;
  }
  return row;
}

export interface ParsedStreamFrame {
  event: StreamEvent;
  seq: number | null;
}

/**
 * Parse one SSE frame into a validated StreamEvent. The frame `event:` line
 * selects the payload schema (payloads have no event field). Unknown event
 * names are ignored (null); malformed frames throw StreamProtocolError.
 */
export function parseStreamFrame(frame: SseFrame): ParsedStreamFrame | null {
  const name = frame.event;
  if (name === undefined || name === '') return null;
  if (!KNOWN_EVENTS.has(name)) return null;
  let json: unknown;
  try {
    json = JSON.parse(frame.data);
  } catch (err) {
    const message = errorMessage(err);
    throw new StreamProtocolError(`Malformed stream frame JSON: ${message}`);
  }
  let event: StreamEvent;
  switch (name) {
    case 'start':
      event = { event: 'start', ...parsePayload(StartEventSchema, 'start', json) };
      break;
    case 'commit':
      event = { event: 'commit', ...parsePayload(CommitEventSchema, 'commit', json) };
      break;
    case 'delta':
      event = { event: 'delta', ...parsePayload(DeltaEventSchema, 'delta', json) };
      break;
    case 'reasoning':
      event = { event: 'reasoning', ...parsePayload(ReasoningEventSchema, 'reasoning', json) };
      break;
    case 'retract':
      event = { event: 'retract', ...parsePayload(RetractEventSchema, 'retract', json) };
      break;
    case 'stage':
      event = { event: 'stage', ...parsePayload(StageEventSchema, 'stage', json) };
      break;
    case 'artifact': {
      const payload = parsePayload(ArtifactEventSchema, 'artifact', json);
      event = {
        event: 'artifact',
        kind: payload.kind,
        row: validateArtifactRow(payload.kind, payload.row, 'artifact'),
      };
      break;
    }
    case 'snapshot': {
      const payload = parsePayload(SnapshotEventSchema, 'snapshot', json);
      const artifacts = payload.artifacts?.map((artifact) => ({
        kind: artifact.kind,
        row: validateArtifactRow(artifact.kind, artifact.row, 'snapshot'),
      }));
      event = {
        event: 'snapshot',
        ...payload,
        ...(artifacts ? { artifacts } : {}),
      };
      break;
    }
    case 'progress':
      event = { event: 'progress', ...parsePayload(ProgressEventSchema, 'progress', json) };
      break;
    case 'throttled':
      event = { event: 'throttled', ...parsePayload(ThrottledEventSchema, 'throttled', json) };
      break;
    case 'job_done':
      event = { event: 'job_done', ...parsePayload(JobDoneEventSchema, 'job_done', json) };
      break;
    case 'cancelled':
      event = { event: 'cancelled', ...parsePayload(CancelledEventSchema, 'cancelled', json) };
      break;
    case 'error':
      event = { event: 'error', ...parsePayload(ErrorEventSchema, 'error', json) };
      break;
    default:
      return null;
  }
  let seq: number | null = null;
  if (frame.id !== undefined && frame.id !== '') {
    const numeric = Number(frame.id);
    if (!Number.isInteger(numeric) || numeric < 0) {
      throw new StreamProtocolError(`Invalid SSE id/seq "${frame.id}"`);
    }
    seq = numeric;
  }
  return { event, seq };
}

// --- Pure live-turn state ---------------------------------------------------

export interface LiveThrottleState {
  attempt: number;
  retryAfter: number;
  network: boolean;
}

export interface LiveState {
  jobId: string;
  chatId: string | null;
  actionId?: string;
  operation: string | null;
  kind?: string;
  /** `JobResponse.work`, named by `start`. */
  work?: string;
  owner?: ActionOwner;
  stages: LiveStageDoc[];
  artifacts: LiveArtifactDoc[];
  committedRowIds: string[];
  committedRows: ChatRow[];
  cursors: { job: number; stages: Record<string, number> };
  /** Committed reply a continue extends (named by `start`). */
  extendRowId?: string;
  /** Committed party reply that gets a new version (named by `start`). */
  rewriteRowId?: string;
  throttled?: LiveThrottleState;
  outcome?: Record<string, unknown>;
  error?: string;
  code?: string;
  createdAt: number;
  updatedAt: number;
}

/** An action the job queued by itself, such as a picture for its reply. */
const FollowUpActionSchema = z.object({
  type: z.string(),
  payload: z.record(z.string(), z.unknown()),
  idempotency_key: z.string(),
});
export type FollowUpAction = z.infer<typeof FollowUpActionSchema>;

export type StreamEffect =
  | { type: 'commit-rows'; rows: ChatRow[]; stageId?: string | null; shownAt?: number; replayed?: boolean }
  | { type: 'upsert-image'; row: ChatImageResponse }
  | { type: 'delete-image'; id: string }
  | { type: 'follow-action'; action: FollowUpAction }
  | { type: 'stage-error'; stageId: string; error: string | null; code: string | null }
  | { type: 'throttled'; attempt: number; retryAfter: number; network: boolean };

export interface StreamTerminal {
  kind: 'done' | 'cancelled' | 'error';
  jobId: string;
  outcome?: Record<string, unknown>;
  error?: string;
  code?: string;
  details?: unknown;
}

export interface ApplyStreamResult {
  state: LiveState;
  effects: StreamEffect[];
  terminal: StreamTerminal | null;
}

export interface LiveStateInit {
  jobId: string;
  chatId: string | null;
  actionId?: string;
  operation?: string | null;
  kind?: string;
  owner?: ActionOwner;
  now?: number;
}

export function createLiveState(init: LiveStateInit): LiveState {
  const now = init.now ?? Date.now();
  return {
    jobId: init.jobId,
    chatId: init.chatId,
    actionId: init.actionId,
    operation: init.operation ?? null,
    kind: init.kind,
    owner: init.owner,
    stages: [],
    artifacts: [],
    committedRowIds: [],
    committedRows: [],
    cursors: { job: 0, stages: {} },
    createdAt: now,
    updatedAt: now,
  };
}

export function isTerminalStageState(state: StageState): boolean {
  return state === 'done' || state === 'remove' || state === 'error';
}

function cloneState(state: LiveState): LiveState {
  return {
    ...state,
    stages: state.stages.map((stage) => ({ ...stage })),
    artifacts: state.artifacts.map((artifact) => ({ ...artifact })),
    committedRowIds: [...state.committedRowIds],
    committedRows: [...state.committedRows],
    cursors: { job: state.cursors.job, stages: { ...state.cursors.stages } },
    throttled: state.throttled ? { ...state.throttled } : undefined,
    outcome: state.outcome ? { ...state.outcome } : undefined,
  };
}

function mapStageState(raw: string | undefined): StageState {
  switch (raw) {
    case 'start':
    case 'streaming':
    case 'done':
    case 'remove':
    case 'error':
      return raw;
    default:
      return 'start';
  }
}

function mapIncomingStage(stage: StartStageSpec): LiveStageDoc {
  return {
    id: stage.stage,
    kind: stage.kind,
    state: 'start',
    role: stage.role,
    author: stage.author,
    member_id: stage.member_id,
    origin: stage.origin,
    position: stage.position,
    text: '',
    reasoning: '',
    deltaSeq: 0,
    reasoningSeq: 0,
  };
}

function mapSnapshotStage(stage: StageSnapshot, text: string, reasoning: string): LiveStageDoc {
  return {
    id: stage.stage,
    state: mapStageState(stage.state),
    text,
    reasoning,
    error: stage.error ?? null,
    code: stage.code ?? null,
    deltaSeq: 0,
    reasoningSeq: 0,
  };
}

function artifactFromSnapshot(artifact: ArtifactSnapshot): LiveArtifactDoc | null {
  if (artifact.kind === 'image') {
    if (!artifact.row || typeof artifact.row !== 'object') return null;
    return { kind: 'image', row: { ...(artifact.row as ChatImageResponse) } };
  }
  if (artifact.kind === 'audio') {
    if (!artifact.row || typeof artifact.row !== 'object') return null;
    return { kind: 'audio', row: { ...(artifact.row as AudioPartRow) } };
  }
  if (artifact.kind === 'draft') {
    if (!artifact.row || typeof artifact.row !== 'object') return null;
    return { kind: 'draft', row: { ...(artifact.row as MessageDraftRow) } };
  }
  if (artifact.kind === 'guided') {
    if (!artifact.row || typeof artifact.row !== 'object') return null;
    return { kind: 'guided', row: { ...(artifact.row as GuidedArtifactRow) } };
  }
  return null;
}

export interface ApplyStreamOptions {
  seq?: number | null;
  now?: number;
}

function followAction(effects: StreamEffect[], row: unknown): void {
  const parsed = FollowUpActionSchema.safeParse(row);
  if (parsed.success) effects.push({ type: 'follow-action', action: parsed.data });
}

/** A replaced automatic picture: drop it from the job and from the mirror. */
function removeImageArtifact(next: LiveState, effects: StreamEffect[], row: unknown): void {
  const id = (row as { id?: unknown } | null)?.id;
  if (typeof id !== 'string' || id === '') return;
  next.artifacts = next.artifacts.filter(
    (artifact) => artifact.kind !== 'image' || artifact.row.id !== id,
  );
  effects.push({ type: 'delete-image', id });
}

/**
 * Pure live-turn reducer. Never mutates `state`; returns the next state plus
 * effects for canonical document writes (rows/images/jobs).
 */
export function applyStreamEvent(
  state: LiveState,
  event: StreamEvent,
  options: ApplyStreamOptions = {},
): ApplyStreamResult {
  const now = options.now ?? Date.now();
  const seq = options.seq !== undefined ? options.seq : null;
  const next = cloneState(state);
  next.updatedAt = now;
  if (seq !== null) {
    next.cursors.job = Math.max(next.cursors.job, seq);
  }
  const effects: StreamEffect[] = [];
  let terminal: StreamTerminal | null = null;

  const findStage = (stageId: string): LiveStageDoc | undefined =>
    next.stages.find((stage) => stage.id === stageId);

  switch (event.event) {
    case 'start': {
      next.jobId = event.job_id;
      next.operation = event.operation;
      next.actionId = event.action_id || next.actionId;
      if (event.chat_id !== undefined && event.chat_id !== '') next.chatId = event.chat_id;
      next.kind = next.kind ?? jobKindForOperation(event.operation);
      next.work = event.work || undefined;
      next.stages = event.stages.map(mapIncomingStage);
      next.extendRowId = event.extend_row_id || undefined;
      next.rewriteRowId = event.rewrite_row_id || undefined;
      next.throttled = undefined;
      next.outcome = undefined;
      next.error = undefined;
      next.code = undefined;
      break;
    }
    case 'delta': {
      const stage = findStage(event.stage);
      if (!stage) {
        throw new StreamProtocolError(`delta for unknown stage "${event.stage}"`, next.jobId);
      }
      if (isTerminalStageState(stage.state)) break; // late delta dropped
      const lastSeq = stage.deltaSeq ?? 0;
      if (event.sequence <= lastSeq) break; // duplicate/replayed delta
      stage.deltaSeq = event.sequence;
      next.cursors.stages[stage.id] = Math.max(next.cursors.stages[stage.id] ?? 0, event.sequence);
      if (stage.state === 'start') stage.state = 'streaming';
      stage.text += event.text;
      if (stage.shownAt === undefined && stage.text.trim() !== '') stage.shownAt = now;
      next.throttled = undefined;
      break;
    }
    case 'reasoning': {
      const stage = findStage(event.stage);
      if (!stage) {
        throw new StreamProtocolError(`reasoning for unknown stage "${event.stage}"`, next.jobId);
      }
      if (isTerminalStageState(stage.state)) break; // late reasoning dropped
      const lastSeq = stage.reasoningSeq ?? 0;
      if (event.sequence <= lastSeq) break; // duplicate/replayed reasoning
      stage.reasoningSeq = event.sequence;
      if (stage.state === 'start') stage.state = 'streaming';
      stage.reasoning = (stage.reasoning ?? '') + event.text;
      next.throttled = undefined;
      break;
    }
    case 'retract': {
      const stage = findStage(event.stage);
      if (!stage) {
        throw new StreamProtocolError(`retract for unknown stage "${event.stage}"`, next.jobId);
      }
      if (isTerminalStageState(stage.state)) break;
      if (event.runes <= 0) break;
      const runes = Array.from(stage.text);
      const removeCount = Math.min(event.runes, runes.length);
      if (removeCount > 0) runes.splice(runes.length - removeCount, removeCount);
      stage.text = runes.join('');
      break;
    }
    case 'stage': {
      let stage = findStage(event.stage);
      if (!stage) {
        if (event.state === 'start') {
          stage = {
            id: event.stage,
            state: 'start',
            text: '',
            reasoning: '',
            deltaSeq: 0,
            reasoningSeq: 0,
          };
          next.stages.push(stage);
        } else {
          // A commit for the stage may already have dropped its provisional
          // state; the trailing stage terminal is then a harmless no-op.
          break;
        }
      }
      stage.state = event.state;
      if (event.state === 'error') {
        stage.error = event.error ?? null;
        stage.code = event.code ?? null;
        effects.push({
          type: 'stage-error',
          stageId: stage.id,
          error: stage.error ?? null,
          code: stage.code ?? null,
        });
      } else {
        if (event.error !== undefined) stage.error = event.error;
        if (event.code !== undefined) stage.code = event.code;
      }
      if (isTerminalStageState(event.state)) {
        stage.text = '';
        stage.reasoning = '';
        stage.reasoningSeq = 0;
      }
      break;
    }
    case 'commit': {
      const rows = event.rows;
      next.throttled = undefined;
      const shownAt = event.stage ? findStage(event.stage)?.shownAt : undefined;
      effects.push({ type: 'commit-rows', rows, stageId: event.stage ?? null, shownAt });
      const committedById = new Map(next.committedRows.map((row) => [row.id, row]));
      for (const row of rows) {
        committedById.set(row.id, row);
        if (!next.committedRowIds.includes(row.id)) next.committedRowIds.push(row.id);
      }
      next.committedRows = [...committedById.values()];
      // Drop provisional state for committed/terminated stages (clearing
      // their text and reasoning with the stage); keep active ones.
      next.stages = next.stages.filter((stage) => {
        if (event.stage && stage.id === event.stage) return false;
        if (stage.state === 'done' || stage.state === 'remove') return false;
        return true;
      });
      break;
    }
    case 'artifact': {
      next.throttled = undefined;
      if (event.kind === 'image') {
        const row = event.row as ChatImageResponse;
        effects.push({ type: 'upsert-image', row });
        const image = { ...row };
        const index = next.artifacts.findIndex(
          (artifact) => artifact.kind === 'image' && artifact.row.id === image.id,
        );
        const doc: LiveArtifactDoc = { kind: 'image', row: image };
        if (index >= 0) next.artifacts[index] = doc;
        else next.artifacts.push(doc);
      } else if (event.kind === 'image_deleted') {
        removeImageArtifact(next, effects, event.row);
      } else if (event.kind === 'action') {
        followAction(effects, event.row);
      } else if (event.kind === 'audio') {
        const row = { ...(event.row as AudioPartRow) };
        // By part, not id: a repeated sentence is the same audio twice.
        next.artifacts = next.artifacts.filter(
          (artifact) => artifact.kind !== 'audio' || artifact.row.part !== row.part,
        );
        next.artifacts.push({ kind: 'audio', row });
      } else if (event.kind === 'draft') {
        next.artifacts = [{ kind: 'draft', row: { ...(event.row as MessageDraftRow) } }];
      } else if (event.kind === 'guided') {
        const guided = { ...(event.row as GuidedArtifactRow) };
        const index = next.artifacts.findIndex((artifact) => artifact.kind === 'guided');
        const doc: LiveArtifactDoc = { kind: 'guided', row: guided };
        if (index >= 0) next.artifacts[index] = doc;
        else next.artifacts.push(doc);
      }
      break;
    }
    case 'snapshot': {
      // Snapshot replaces job-local state completely (never merges).
      if (event.job_id !== '') next.jobId = event.job_id;
      next.extendRowId = event.extend_row_id || undefined;
      next.rewriteRowId = event.rewrite_row_id || undefined;
      const snapshotTerminal =
        event.state === 'done' || event.state === 'cancelled' || event.state === 'error';
      next.stages = event.stages.map((stage) => {
        const shownAt = findStage(stage.stage)?.shownAt;
        const reasoning = snapshotTerminal ? '' : (event.reasoning?.[stage.stage] ?? '');
        const text = event.provisional?.[stage.stage] ?? '';
        return {
          ...mapSnapshotStage(stage, text, isTerminalStageState(mapStageState(stage.state)) ? '' : reasoning),
          shownAt: shownAt ?? (text.trim() ? now : undefined),
        };
      });
      next.cursors.stages = {};
      next.artifacts = [];
      // In order: a removal follows the picture it removes.
      for (const artifact of event.artifacts ?? []) {
        if (artifact.kind === 'image_deleted') {
          removeImageArtifact(next, effects, artifact.row);
          continue;
        }
        if (artifact.kind === 'action') {
          followAction(effects, artifact.row);
          continue;
        }
        const doc = artifactFromSnapshot(artifact);
        if (!doc) continue;
        next.artifacts.push(doc);
        if (doc.kind === 'image') {
          effects.push({ type: 'upsert-image', row: doc.row });
        }
      }
      const committedById = new Map<string, ChatRow>();
      for (const row of event.committed_rows ?? []) committedById.set(row.id, row);
      next.committedRows = [...committedById.values()];
      next.committedRowIds = [...committedById.keys()];
      if (next.committedRows.length > 0) {
        effects.push({ type: 'commit-rows', rows: next.committedRows, stageId: null, replayed: true });
      }
      next.cursors.job = event.last_seq;
      next.throttled = undefined;
      next.outcome = event.outcome ? { ...event.outcome } : undefined;
      next.error = event.error;
      next.code = event.code;
      break;
    }
    case 'throttled': {
      next.throttled = {
        attempt: event.attempt,
        retryAfter: event.retry_after,
        network: event.network,
      };
      effects.push({
        type: 'throttled',
        attempt: event.attempt,
        retryAfter: event.retry_after,
        network: event.network,
      });
      break;
    }
    case 'job_done': {
      terminal = {
        kind: 'done',
        jobId: event.job_id,
        outcome: event.outcome,
      };
      next.outcome = event.outcome ? { ...event.outcome } : undefined;
      next.error = undefined;
      next.code = undefined;
      next.throttled = undefined;
      next.stages = [];
      next.artifacts = [];
      break;
    }
    case 'cancelled': {
      terminal = { kind: 'cancelled', jobId: event.job_id };
      next.throttled = undefined;
      next.stages = [];
      next.artifacts = [];
      break;
    }
    case 'error': {
      terminal = {
        kind: 'error',
        jobId: next.jobId,
        error: event.error,
        code: event.code,
        details: event.details,
      };
      next.error = event.error;
      next.code = event.code;
      next.throttled = undefined;
      next.stages = [];
      next.artifacts = [];
      break;
    }
  }

  return { state: next, effects, terminal };
}

// --- Live doc mapping -------------------------------------------------------

export function liveStateToDoc(state: LiveState, updatedAt = state.updatedAt): LiveDoc {
  const doc: LiveDoc = {
    jobId: state.jobId,
    chatId: state.chatId,
    actionId: state.actionId,
    operation: state.operation,
    kind: state.kind,
    owner: state.owner,
    status: state.throttled ? 'throttled' : 'running',
    stages: state.stages.map((stage) => ({ ...stage })),
    artifacts: state.artifacts.map((artifact) => ({ ...artifact })),
    committedRowIds: [...state.committedRowIds],
    committedRows: [...state.committedRows],
    cursors: { job: state.cursors.job, stages: { ...state.cursors.stages } },
    extendRowId: state.extendRowId,
    rewriteRowId: state.rewriteRowId,
    throttled: state.throttled ? { ...state.throttled } : undefined,
    outcome: state.outcome ? { ...state.outcome } : undefined,
    error: state.error,
    code: state.code,
    updatedAt,
    createdAt: state.createdAt,
  };
  return doc;
}

export function liveDocToState(doc: LiveDoc): LiveState {
  return {
    jobId: doc.jobId,
    chatId: doc.chatId,
    actionId: doc.actionId,
    operation: doc.operation,
    kind: doc.kind,
    owner: doc.owner,
    stages: doc.stages.map((stage) => ({ ...stage, text: stage.text ?? '' })),
    artifacts: doc.artifacts.map((artifact) => ({ ...artifact })),
    committedRowIds: [...doc.committedRowIds],
    committedRows: [...doc.committedRows],
    cursors: { job: doc.cursors.job, stages: { ...doc.cursors.stages } },
    extendRowId: doc.extendRowId,
    rewriteRowId: doc.rewriteRowId,
    throttled: doc.throttled ? { ...doc.throttled } : undefined,
    outcome: doc.outcome ? { ...doc.outcome } : undefined,
    error: doc.error,
    code: doc.code,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

// --- Scheduler + Dexie applier ---------------------------------------------

export interface StreamScheduler {
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const defaultStreamScheduler: StreamScheduler = {
  setTimeout: (handler, ms) => globalThis.setTimeout(handler, ms),
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  },
};

export const DELTA_COALESCE_MS = 40;

export interface StreamSessionOptions {
  jobId: string;
  chatId?: string | null;
  actionId?: string;
  operation?: string | null;
  kind?: string;
  owner?: ActionOwner;
  about?: JsonObject;
  scheduler?: StreamScheduler;
  coalesceMs?: number;
  now?: () => number;
}

export interface StreamSessionResult extends ApplyStreamResult {
  jobId: string;
}

/**
 * Per-job stream session: holds the live state, coalesces delta writes, and
 * persists events/effects to Dexie in one transaction per event.
 */
export class StreamSession {
  readonly jobId: string;
  private state: LiveState;
  private readonly scheduler: StreamScheduler;
  private readonly coalesceMs: number;
  private readonly now: () => number;
  private readonly about: JsonObject | undefined;
  private timer: unknown = null;
  private dirty = false;
  /** The job is stored as waiting for the provider. */
  private throttled = false;
  private disposed = false;
  private flushError: unknown = null;

  constructor(state: LiveState, options?: Partial<StreamSessionOptions>) {
    this.jobId = state.jobId;
    this.state = state;
    this.scheduler = options?.scheduler ?? defaultStreamScheduler;
    this.coalesceMs = options?.coalesceMs ?? DELTA_COALESCE_MS;
    this.now = options?.now ?? (() => Date.now());
    this.about = options?.about;
  }

  /** Open a session, resuming from the persisted live doc when present. */
  static async open(options: StreamSessionOptions): Promise<StreamSession> {
    const existing = await db.live.get(options.jobId);
    const now = options.now?.() ?? Date.now();
    const state = existing
      ? liveDocToState(existing)
      : createLiveState({
          jobId: options.jobId,
          chatId: options.chatId ?? null,
          actionId: options.actionId,
          operation: options.operation ?? null,
          kind: options.kind,
          owner: options.owner,
          now,
        });
    if (options.chatId && state.chatId === null) state.chatId = options.chatId;
    if (!state.operation && options.operation) state.operation = options.operation;
    if (options.actionId && !state.actionId) state.actionId = options.actionId;
    if (options.kind && !state.kind) state.kind = options.kind;
    if (options.owner && !state.owner) state.owner = options.owner;
    return new StreamSession(state, options);
  }

  get currentState(): LiveState {
    return this.state;
  }

  get pendingDelta(): boolean {
    return this.dirty;
  }

  async apply(event: StreamEvent, seq?: number | null): Promise<StreamSessionResult> {
    if (this.disposed) {
      throw new StreamProtocolError('Stream session disposed', this.jobId);
    }
    if (this.flushError !== null) {
      const error = this.flushError;
      this.flushError = null;
      throw error;
    }
    if (event.event !== 'delta') {
      // Flush coalesced deltas (including before retract) before the next event.
      await this.flush();
    }
    const isTerminalEvent =
      event.event === 'job_done' || event.event === 'cancelled' || event.event === 'error';
    const artifactsBefore = isTerminalEvent
      ? this.state.artifacts.map((artifact) => ({ ...artifact }))
      : undefined;
    const result = applyStreamEvent(this.state, event, {
      seq: seq ?? null,
      now: this.now(),
    });
    this.state = result.state;
    if (result.terminal) {
      await this.persistEvent(event, result, seq ?? null, artifactsBefore);
      this.dirty = false;
      this.cancelTimer();
      return { ...result, jobId: result.terminal.jobId };
    }
    if (event.event === 'delta') {
      this.dirty = true;
      if (this.timer === null) {
        this.timer = this.scheduler.setTimeout(() => {
          this.timer = null;
          this.flush().catch((err: unknown) => {
            this.flushError = err;
          });
        }, this.coalesceMs);
      }
      return { ...result, jobId: this.state.jobId };
    }
    this.dirty = false;
    this.cancelTimer();
    await this.persistEvent(event, result, seq ?? null);
    return { ...result, jobId: this.state.jobId };
  }

  /** Persist coalesced delta state now (no-op when nothing is dirty). */
  async flush(): Promise<void> {
    if (this.flushError !== null) {
      const error = this.flushError;
      this.flushError = null;
      throw error;
    }
    if (this.timer !== null) {
      this.scheduler.clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.dirty) return;
    this.dirty = false;
    const now = this.now();
    const doc = liveStateToDoc(this.state, now);
    const chatId = this.state.chatId;
    const seq = this.state.cursors.job;
    const waited = this.throttled;
    this.throttled = false;
    await db.transaction('rw', [db.live, db.meta, db.jobs], async () => {
      await db.live.put(doc);
      if (waited) await db.jobs.update(this.jobId, { throttled: false, retry_after: undefined });
      await db.meta.put({ key: jobCursorKey(this.jobId), value: seq, updatedAt: now });
      if (chatId) {
        await db.meta.put({ key: chatLastSeqKey(chatId), value: seq, updatedAt: now });
      }
    });
  }

  /** Stop timers; pending unflushed deltas are not lost if flush() is awaited. */
  dispose(): void {
    this.disposed = true;
    this.cancelTimer();
  }

  private cancelTimer(): void {
    if (this.timer !== null) {
      this.scheduler.clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private async persistEvent(
    event: StreamEvent,
    result: ApplyStreamResult,
    seq: number | null,
    artifactsBefore?: LiveArtifactDoc[],
  ): Promise<void> {
    const now = this.now();
    const state = result.state;
    const jobId = state.jobId;
    const terminal = result.terminal;

    await db.transaction(
      'rw',
      [db.live, db.jobs, db.rows, db.images, db.chats, db.meta],
      async () => {
        let jobDoc = await db.jobs.get(jobId);
      const chatId = state.chatId ?? jobDoc?.chatId ?? null;
      // Thinking arrives many times a second and changes nothing a snapshot replaces.
      if (chatId && !['progress', 'throttled', 'reasoning'].includes(event.event)) noteChatChange(chatId);
      this.throttled = event.event === 'throttled' || (this.throttled && event.event === 'progress');
      const ensureJobDoc = (): JobDoc => {
        if (jobDoc) return jobDoc;
        const owner: ActionOwner = state.owner ?? {
          kind: chatId ? 'chat' : 'guided',
          id: chatId ?? '',
        };
        const kind = state.kind ?? jobKindForOperation(state.operation);
        const created: JobDoc = {
          id: jobId,
          action_id: state.actionId ?? '',
          kind,
          priority: 0,
          state: 'running',
          owner,
          chatId,
          chat_id: chatId ?? undefined,
          created_at: state.createdAt ?? now,
          updated_at: now,
          localUpdatedAt: now,
          ...(this.about ? { about: this.about } : {}),
        };
        return created;
      };

      // Canonical row/image effects.
      for (const effect of result.effects) {
        if (effect.type === 'commit-rows') {
          if (effect.rows.length > 0) {
            if (!chatId) {
              throw new StreamProtocolError('commit event without chat association', jobId);
            }
            // A stage writes a reply; a rewording replaces one. Any other commit
            // repeats a message with something beside its text changed.
            const writes = Boolean(effect.stageId) || state.kind === 'reword';
            const before = await db.rows.bulkGet(effect.rows.map((row) => [chatId, row.id] as [string, string]));
            const rowDocs = effect.rows.map((row, i) =>
              mirroredRow(
                { ...row, chatId },
                before[i],
                writes || (effect.replayed && before[i]?.text !== row.text) ? { at: now, shownAt: effect.shownAt } : undefined,
              ),
            );
            await db.rows.bulkPut(rowDocs);
            // Keep the chat summary fresh (list ordering / last activity).
            const maxUpdatedAt = Math.max(...effect.rows.map((row) => row.updated_at));
            const chatDoc = await db.chats.get(chatId);
            if (chatDoc && maxUpdatedAt > chatDoc.updated_at) {
              await db.chats.put({ ...chatDoc, updated_at: maxUpdatedAt });
            }
          }
        } else if (effect.type === 'upsert-image') {
          if (!chatId) {
            throw new StreamProtocolError('image artifact without chat association', jobId);
          }
          const imageDoc: ImageDoc = {
            ...effect.row,
            chatId,
            anchorTurnId: effect.row.anchor_turn_id ?? undefined,
          };
          await db.images.put(imageDoc);
        } else if (effect.type === 'delete-image') {
          if (chatId) await db.images.delete([chatId, effect.id]);
        } else if (effect.type === 'follow-action' && effect.action.type === 'reword' && chatId) {
          await db.rows.update([chatId, String(effect.action.payload.row_id)], { rewording: true });
        }
      }

      if (terminal) {
        // Mark job terminal and drop the live tail.
        const base = ensureJobDoc();
        const terminalState =
          terminal.kind === 'done'
            ? 'done'
            : terminal.kind === 'cancelled'
              ? 'cancelled'
              : 'error';
        const artifacts =
          artifactsBefore && artifactsBefore.length > 0 ? artifactsBefore : base.artifacts;
        const nextJob: JobDoc = {
          ...base,
          id: jobId,
          state: terminalState,
          chatId: base.chatId ?? chatId,
          chat_id: base.chat_id ?? chatId ?? undefined,
          kind: base.kind || state.kind || jobKindForOperation(state.operation),
          work: state.work ?? base.work,
          artifacts,
          localUpdatedAt: now,
          updated_at: now,
          finished_at: now,
        };
        if (terminal.kind === 'done') {
          nextJob.outcome = terminal.outcome ?? null;
          nextJob.error = undefined;
          nextJob.code = undefined;
        } else if (terminal.kind === 'cancelled') {
          nextJob.error = undefined;
          nextJob.code = undefined;
        } else {
          nextJob.error = terminal.error;
          nextJob.code = terminal.code;
          if (terminal.details !== undefined) {
            nextJob.outcome = { details: terminal.details };
          }
        }
        await db.jobs.put(nextJob);
        await db.live.delete(jobId);
        await db.meta.delete(jobCursorKey(jobId));
        if (terminal.code !== 'job_lost') await db.meta.delete(jobMembersKey(jobId));
        if (chatId) {
          await db.meta.put({
            key: chatLastSeqKey(chatId),
            value: seq ?? state.cursors.job,
            updatedAt: now,
          });
        }
        return;
      }

      // Non-terminal: persist live doc + job mirror updates.
      const base = ensureJobDoc();
      const nextJob: JobDoc = {
        ...base,
        id: jobId,
        state: base.state === 'queued' ? 'running' : base.state,
        chatId: base.chatId ?? chatId,
        chat_id: base.chat_id ?? chatId ?? undefined,
        action_id: state.actionId ?? base.action_id,
        kind: base.kind || state.kind || jobKindForOperation(state.operation),
        work: state.work ?? base.work,
        artifacts: (state.artifacts.length > 0 ? state.artifacts : base.artifacts)?.filter(
          (artifact) =>
            artifact.kind !== 'image' ||
            !result.effects.some((e) => e.type === 'delete-image' && e.id === artifact.row.id),
        ),
        localUpdatedAt: now,
        updated_at: now,
      };
      const picture = nextJob.artifacts?.find((artifact) => artifact.kind === 'image');
      if (nextJob.kind === 'image' && picture?.kind === 'image') nextJob.image_id = picture.row.id;
      if (event.event === 'progress' || event.event === 'snapshot') {
        nextJob.stages_total = event.stages_total ?? 0;
        nextJob.stages_committed = event.stages_committed ?? 0;
        nextJob.image_percent = event.image_percent ?? 0;
        nextJob.images_ahead = event.images_ahead ?? 0;
      }
      if (event.event === 'start') {
        nextJob.state = 'running';
        nextJob.error = undefined;
        nextJob.code = undefined;
        nextJob.outcome = null;
      }
      if (event.event === 'snapshot') {
        nextJob.error = state.error;
        nextJob.code = state.code;
        nextJob.outcome = state.outcome ?? null;
      }
      if (event.event === 'throttled') {
        nextJob.throttled = true;
        nextJob.retry_attempt = event.attempt;
        nextJob.retry_after = event.retry_after;
      } else if (
        event.event === 'start' ||
        event.event === 'snapshot' ||
        event.event === 'delta' ||
        event.event === 'reasoning' ||
        event.event === 'commit' ||
        event.event === 'artifact'
      ) {
        nextJob.throttled = false;
        nextJob.retry_after = undefined;
      }
      jobDoc = nextJob;
      await db.jobs.put(nextJob);
      await db.live.put(liveStateToDoc(state, now));
      const cursorSeq = seq ?? state.cursors.job;
      await db.meta.put({ key: jobCursorKey(jobId), value: cursorSeq, updatedAt: now });
      if (chatId) {
        await db.meta.put({ key: jobChatKey(jobId), value: chatId, updatedAt: now });
        await db.meta.put({ key: chatLastSeqKey(chatId), value: cursorSeq, updatedAt: now });
      }
    });
  }
}
