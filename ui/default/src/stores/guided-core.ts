import type { GuidedArtifactRow, GuidedCardPayload } from '@/sync';
import type { JsonObject, JsonValue } from '../contracts/common';
import { asJsonObject, cloneValue, deepMergePlain, toUiError } from './helpers';
import type { UiError } from './types';

// Pure guided request state machine, frozen-body reuse, and Finish merge.
// Requests are session-local (never persisted, cleared on reload). Artifact
// rows are `{kind, artifact}` (kind = guided scope kind; artifact = validated
// result JSON).

export type GuidedScopeKind = string;
export type GuidedArtifact = GuidedArtifactRow;

export type GuidedRequestStatus = 'queued' | 'running' | 'done' | 'error';

export interface GuidedRequest {
  id: string;
  kind: GuidedScopeKind;
  brief: string;
  /** Frozen request body reused verbatim by Retry (never rebuilt from live inputs). */
  body: GuidedCardPayload;
  status: GuidedRequestStatus;
  attempt: number;
  artifacts: GuidedArtifact[];
  error: UiError | null;
  createdAt: number;
  updatedAt: number;
  accepted: boolean;
  dismissed: boolean;
  jobId: string | null;
  messageKey: string | null;
  outboxSeq: number | null;
  /** Provisional stream text from the live guided stage. */
  progressText: string;
}

export interface GuidedHostContext {
  surface: string;
  entityKind?: string;
  entityId?: string | null;
  draft?: JsonObject | null;
}

export interface GuidedFreezeInput {
  kind: GuidedScopeKind;
  brief: string;
  connectionId?: string | null;
  template?: string | null;
  schema?: string | null;
  context?: string | null;
}

export type GuidedRequestAction =
  | { type: 'queued' }
  | { type: 'running' }
  | { type: 'progress'; text: string }
  | { type: 'artifact'; artifact: GuidedArtifact }
  | { type: 'done' }
  | { type: 'error'; error: unknown }
  | { type: 'cancelled' }
  | { type: 'retry' }
  | { type: 'accept' }
  | { type: 'dismiss' }
  | { type: 'clear-accepted' };

/** Build the frozen GuidedCardPayload from inputs at Generate time. */
export function freezeGuidedBody(input: GuidedFreezeInput): GuidedCardPayload {
  const body: GuidedCardPayload = {
    kind: input.kind,
    brief: input.brief,
  };
  if (input.connectionId !== undefined && input.connectionId !== null) {
    body.connection_id = input.connectionId;
  }
  if (input.template !== undefined && input.template !== null) {
    body.template = input.template;
  }
  if (input.schema !== undefined && input.schema !== null) {
    body.schema = input.schema;
  }
  if (typeof input.context === 'string' && input.context.trim().length > 0) {
    body.context = input.context.trim();
  }
  return body;
}

export function createGuidedRequest(
  input: { id: string; body: GuidedCardPayload; now?: number },
  now = input.now ?? Date.now(),
): GuidedRequest {
  return {
    id: input.id,
    kind: input.body.kind,
    brief: input.body.brief,
    body: cloneValue(input.body),
    status: 'queued',
    attempt: 1,
    artifacts: [],
    error: null,
    createdAt: now,
    updatedAt: now,
    accepted: false,
    dismissed: false,
    jobId: null,
    messageKey: null,
    outboxSeq: null,
    progressText: '',
  };
}

function upsertArtifact(list: readonly GuidedArtifact[], artifact: GuidedArtifact): GuidedArtifact[] {
  const next = [...list];
  const index = next.findIndex((item) => item.kind === artifact.kind);
  if (index >= 0) next[index] = cloneValue(artifact);
  else next.push(cloneValue(artifact));
  return next;
}

/** Pure request reducer: queued -> running -> done | error; retry increments attempt. */
export function guidedRequestReducer(
  request: GuidedRequest,
  action: GuidedRequestAction,
): GuidedRequest {
  switch (action.type) {
    case 'queued':
      if (request.status === 'done') return request;
      return { ...request, status: 'queued', error: null };
    case 'running':
      if (request.status === 'done') return request;
      return { ...request, status: 'running', error: null };
    case 'progress':
      if (request.status === 'done' || request.status === 'error') return request;
      return { ...request, status: 'running', progressText: action.text };
    case 'artifact':
      return { ...request, artifacts: upsertArtifact(request.artifacts, action.artifact) };
    case 'done':
      return { ...request, status: 'done', error: null };
    case 'error':
      if (request.status === 'done') return request;
      return { ...request, status: 'error', error: toUiError(action.error) };
    case 'cancelled':
      if (request.status === 'done') return request;
      return {
        ...request,
        status: 'error',
        error: { message: 'Generation cancelled', code: 'cancelled' },
        progressText: '',
      };
    case 'retry':
      return {
        ...request,
        status: 'queued',
        attempt: request.attempt + 1,
        artifacts: [],
        error: null,
        accepted: false,
        dismissed: false,
        jobId: null,
        messageKey: null,
        outboxSeq: null,
        progressText: '',
      };
    case 'accept':
      if (request.status !== 'done' || request.artifacts.length === 0) return request;
      return { ...request, accepted: true, dismissed: false };
    case 'dismiss':
      return { ...request, dismissed: true, accepted: false };
    case 'clear-accepted':
      return request.accepted ? { ...request, accepted: false } : request;
    default:
      return request;
  }
}

export function clearAcceptedMarkers(requests: readonly GuidedRequest[]): GuidedRequest[] {
  return requests.map((request) => (request.accepted ? { ...request, accepted: false } : request));
}

export interface GuidedMergeResult {
  host: GuidedHostContext | null;
  artifacts: GuidedArtifact[];
  /** Deep-merged artifact data across all accepted requests. */
  data: JsonObject;
  byKind: Partial<Record<GuidedScopeKind, JsonObject>>;
  mergedAt: number;
}

/**
 * Merge accepted, non-dismissed artifacts into one result object. Never writes
 * the server; the host editor merges `data` into its draft and saves itself.
 */
export function mergeAcceptedArtifacts(
  requests: readonly GuidedRequest[],
  host: GuidedHostContext | null,
  now = Date.now(),
): GuidedMergeResult | null {
  const artifacts: GuidedArtifact[] = [];
  const byKind: Partial<Record<GuidedScopeKind, JsonObject>> = {};
  let data: JsonObject = {};
  for (const request of requests) {
    if (!request.accepted || request.dismissed || request.status !== 'done') continue;
    const artifact = request.artifacts[request.artifacts.length - 1];
    if (!artifact) continue;
    artifacts.push(cloneValue(artifact));
    const kind = artifact.kind;
    const artifactData = asJsonObject(artifact.artifact);
    const currentKind = (byKind[kind] ?? {}) as JsonObject;
    byKind[kind] = deepMergePlain(currentKind, artifactData) as JsonObject;
    data = deepMergePlain(data, artifactData) as JsonObject;
  }
  if (artifacts.length === 0) return null;
  return { host, artifacts, data, byKind, mergedAt: now };
}

/** Latest artifact of a request (or null) for preview cards. */
export function latestArtifact(request: GuidedRequest): GuidedArtifact | null {
  return request.artifacts.length > 0
    ? request.artifacts[request.artifacts.length - 1] ?? null
    : null;
}

/** JSON value helper for artifact payload previews (kept pure/testable). */
export function artifactDataAsJson(artifact: GuidedArtifact | null): JsonValue {
  return artifact ? asJsonObject(artifact.artifact) : {};
}
