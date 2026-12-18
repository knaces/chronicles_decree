import type { JsonObject, JsonValue } from '@/contracts/common';
import type {
  GuidedPreviewRequestStrict,
  GuidedPreviewResponse,
} from '@/contracts/wire.generated';
import {
  guidedKindForHost,
  isGuidedHostStale,
  summarizeGuidedHostContext,
} from '@/stores';
import type {
  GuidedArtifact,
  GuidedHostContext,
  GuidedRequest,
  GuidedScopeKind,
  UiError,
} from '@/stores';
import {
  mergeGuidedIntoCharacter,
  mergeGuidedIntoUniverse,
} from '../collections/collection-helpers';
import type { GuidedArtifactLike, GuidedMergeOptions } from '../collections/collection-helpers';

// Pure guided-generation UI helpers: input validation, real request payload
// builders (kind/brief/template?/schema?/connection_id?/context?), disabled
// reasons (kind/schema/connection/brief/context/target/preview), diagnostics
// (D-144 fields), per-kind artifact previews for the shipped guided_* schemas,
// stepper/chaining gating, host context projection, and finish/merge guard
// state. Artifact rows are `{kind, artifact}`.

export { guidedKindForHost, summarizeGuidedHostContext };
export type { GuidedHostContext };

export const GUIDED_SCOPE_KINDS: readonly GuidedScopeKind[] = [
  'universe',
  'scenario',
  'greeting',
  'character',
];

export const GUIDED_KIND_LABELS: Record<string, string> = {
  universe: 'Universe',
  scenario: 'Scenario',
  greeting: 'Greeting',
  character: 'Character',
};

export const GUIDED_NEXT_KINDS: Record<string, readonly string[]> = {
  universe: ['scenario'],
  scenario: ['greeting'],
  greeting: [],
  character: [],
};

export function guidedKindLabel(kind: string): string {
  return GUIDED_KIND_LABELS[kind] ?? kind;
}

export type GuidedRequestStatus = GuidedRequest['status'];

export function guidedStatusLabel(status: GuidedRequestStatus): string {
  switch (status) {
    case 'queued':
      return 'Queued';
    case 'running':
      return 'Running';
    case 'done':
      return 'Done';
    case 'error':
      return 'Error';
    default:
      return String(status);
  }
}

export function guidedStatusSeverity(
  status: GuidedRequestStatus,
): 'secondary' | 'info' | 'success' | 'warn' | 'danger' {
  switch (status) {
    case 'queued':
      return 'info';
    case 'running':
      return 'info';
    case 'done':
      return 'success';
    case 'error':
      return 'danger';
    default:
      return 'secondary';
  }
}

// --- Input parsing ----------------------------------------------------------

export type JsonObjectParseResult =
  | { ok: true; value: JsonObject | null }
  | { ok: false; error: string };

function isPlainObjectValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parse an optional JSON-object override field (empty text -> null). */
export function parseJsonObjectInput(text: string): JsonObjectParseResult {
  const trimmed = text.trim();
  if (trimmed.length === 0) return { ok: true, value: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'invalid JSON';
    return { ok: false, error: `Invalid JSON: ${message}` };
  }
  if (parsed === null) return { ok: true, value: null };
  if (!isPlainObjectValue(parsed)) {
    return { ok: false, error: 'Schema override must be a JSON object' };
  }
  return { ok: true, value: parsed as JsonObject };
}

export interface GuidedInputSnapshot {
  kind: GuidedScopeKind;
  connectionId: string | null;
  brief: string;
  template?: string | null;
  schema?: string | null;
  context?: string | null;
}

/**
 * Build the preview/card request body from current inputs. Real request shape:
 * `{kind, brief, connection_id?, template?, schema?, context?}`; empty optional
 * inputs are omitted (connection_id is a string when present, never null).
 */
export function buildGuidedPreviewBody(input: GuidedInputSnapshot): GuidedPreviewRequestStrict {
  const body: GuidedPreviewRequestStrict = {
    kind: input.kind,
    brief: input.brief,
  };
  if (typeof input.connectionId === 'string' && input.connectionId.trim().length > 0) {
    body.connection_id = input.connectionId.trim();
  }
  if (input.template && input.template.trim().length > 0) {
    body.template = input.template;
  }
  if (typeof input.schema === 'string' && input.schema.trim().length > 0) {
    body.schema = input.schema.trim();
  }
  if (typeof input.context === 'string' && input.context.trim().length > 0) {
    body.context = input.context.trim();
  }
  return body;
}

/**
 * Preferred Guided connection: the profile `guided.connection_id` role default
 * only when it names a loaded chat connection; otherwise null (no fallbacks).
 */
export function preferredGuidedConnection(
  connections: readonly { id: string }[],
  profileDefaultId: string | null | undefined,
): string | null {
  const id = typeof profileDefaultId === 'string' ? profileDefaultId.trim() : '';
  if (id.length === 0) return null;
  return connections.some((connection) => connection.id === id) ? id : null;
}

export interface GuidedPreviewSnapshot {
  loading: boolean;
  data: GuidedPreviewResponse | null;
  error: UiError | null;
}

export interface GuidedValidationInput {
  kind: GuidedScopeKind;
  allowedKinds?: readonly string[] | null;
  connectionId: string | null;
  brief: string;
  schemaError: string | null;
  contextError?: string | null;
  targetError?: string | null;
  preview: GuidedPreviewSnapshot;
}

/**
 * Reasons that block Generate, in priority order. Returns null when ready.
 * Kind, schema, connection, brief, context, target, and preview fit checks all
 * surface explicit disabled reasons.
 */
export function generateDisabledReason(input: GuidedValidationInput): string | null {
  if (
    input.allowedKinds &&
    input.allowedKinds.length > 0 &&
    !input.allowedKinds.includes(input.kind)
  ) {
    return `Unknown guided kind "${input.kind}"`;
  }
  if (input.schemaError) return input.schemaError;
  if (!input.connectionId) return 'Select a connection';
  if (input.brief.trim().length === 0) return 'Enter a brief';
  if (input.contextError) return input.contextError;
  if (input.targetError) return input.targetError;
  if (input.preview.loading) return 'Checking preview fit...';
  if (input.preview.error) return `Preview failed: ${input.preview.error.message}`;
  const data = input.preview.data;
  if (!data) return 'Preview has not run yet';
  if (data.kind !== input.kind) return 'Checking preview fit...';
  if (data.prompt_tokens > data.context_size) {
    return 'Prompt exceeds connection context size';
  }
  if (!data.fits) {
    return `Preview does not fit: ${data.reason ?? 'context limit'}`;
  }
  return null;
}

// --- Error diagnostics (D-144 fields; truncation_cause is canonical) ---------

export interface GuidedDiagnosticEntry {
  path: string;
  message: string;
}

export interface GuidedDiagnostics {
  rawTail: string | null;
  finishReason: string | null;
  responseId: string | null;
  truncationCause: string | null;
  truncated: boolean;
  validationErrors: GuidedDiagnosticEntry[];
  reason: string | null;
}

/** Extract guided_invalid diagnostics from an error's details blob. */
export function extractGuidedDiagnostics(error: UiError | null): GuidedDiagnostics | null {
  if (!error || !isPlainObjectValue(error.details)) return null;
  const details = error.details as Record<string, unknown>;
  const rawTail = typeof details.raw_tail === 'string' ? details.raw_tail : null;
  const finishReason = typeof details.finish_reason === 'string' ? details.finish_reason : null;
  const responseId = typeof details.response_id === 'string' ? details.response_id : null;
  const truncationCause =
    typeof details.truncation_cause === 'string' ? details.truncation_cause : null;
  const truncated = details.truncated === true;
  const reason = typeof details.reason === 'string' ? details.reason : null;
  const validationErrors: GuidedDiagnosticEntry[] = [];
  if (Array.isArray(details.validation_errors)) {
    for (const entry of details.validation_errors) {
      if (!isPlainObjectValue(entry)) continue;
      validationErrors.push({
        path: typeof entry.path === 'string' ? entry.path : '',
        message: typeof entry.message === 'string' ? entry.message : '',
      });
    }
  }
  const hasAny =
    rawTail !== null ||
    finishReason !== null ||
    responseId !== null ||
    truncationCause !== null ||
    truncated ||
    reason !== null ||
    validationErrors.length > 0;
  if (!hasAny) return null;
  return {
    rawTail,
    finishReason,
    responseId,
    truncationCause,
    truncated,
    validationErrors,
    reason,
  };
}

/** Shorten/retry guidance for a guided_invalid diagnostics blob. */
export function guidedDiagnosticHint(diagnostics: GuidedDiagnostics | null): string | null {
  if (!diagnostics) return null;
  if (diagnostics.truncationCause === 'output_cap') {
    return 'Output hit the output cap. Retry with a shorter brief or raise the connection output cap.';
  }
  if (diagnostics.truncationCause === 'unbalanced' || diagnostics.truncated) {
    return 'The response was cut off before the JSON closed. Retry, shorten the brief, or simplify the schema.';
  }
  if (diagnostics.validationErrors.length > 0) {
    return 'The result did not match the expected schema. Retry, shorten the brief, or refine the schema.';
  }
  if (diagnostics.reason === 'malformed') {
    return 'The model returned malformed JSON. Retry, shorten the brief, or simplify the schema.';
  }
  return null;
}

// --- Artifact previews (shipped guided_* schemas) ---------------------------

export type GuidedPreviewLine = {
  label: string;
  text?: string;
  items?: string[];
};

export interface GuidedArtifactSummary {
  kind: GuidedScopeKind;
  title: string;
  subtitle: string;
  lines: GuidedPreviewLine[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isPlainObjectValue(value) ? value : null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asObjectList(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is Record<string, unknown> => isPlainObjectValue(item));
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

function shorten(text: string, max = 140): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}...`;
}

function instructionItems(value: unknown): string[] {
  return asObjectList(value).map((entry) => {
    const name = asString(entry.name) || 'Instruction';
    const text = asString(entry.instructions) || asString(entry.text);
    return text ? `${name}: ${shorten(text, 90)}` : name;
  });
}

function blockContent(value: unknown): string {
  const block = asRecord(value);
  if (!block) return '';
  return asString(block.content) || asString(block.description);
}

/** Per-kind structured preview for a guided artifact's data object. */
export function summarizeGuidedArtifact(
  kind: GuidedScopeKind,
  data: JsonObject,
): GuidedArtifactSummary {
  const record = asRecord(data) ?? {};
  const lines: GuidedPreviewLine[] = [];
  let title = guidedKindLabel(kind);
  let subtitle = '';

  if (kind === 'universe') {
    title = asString(record.name) || 'Universe';
    subtitle = asString(record.note);
    const instructions = instructionItems(record.instructions);
    if (instructions.length > 0) lines.push({ label: 'Instructions', items: instructions });
    const post = instructionItems(record.post_instructions);
    if (post.length > 0) lines.push({ label: 'Post instructions', items: post });
    const example = asString(record.example);
    if (example) lines.push({ label: 'Example text', text: example });
    const tags = asStringList(record.tags);
    if (tags.length > 0) lines.push({ label: 'Tags', items: tags });
  } else if (kind === 'scenario') {
    title = asString(record.name) || 'Scenario';
    subtitle = asString(record.note);
    const instruction = asString(record.instruction);
    if (instruction) lines.push({ label: 'Instruction', text: instruction });
    const postInstruction = asString(record.post_instruction);
    if (postInstruction) lines.push({ label: 'Post instruction', text: postInstruction });
    const imageStyle = asString(record.image_style);
    if (imageStyle) lines.push({ label: 'Image style', text: imageStyle });
  } else if (kind === 'greeting') {
    const greetings = asStringList(record.greetings);
    title = greetings.length === 1 ? 'Greeting' : `Greetings (${greetings.length})`;
    if (greetings.length > 0) {
      lines.push({ label: 'Greetings', items: greetings.map((text) => shorten(text, 140)) });
    }
  } else if (kind === 'character') {
    title = asString(record.name) || 'Character';
    subtitle = asString(record.note);
    const description = blockContent(record.description);
    if (description) lines.push({ label: 'Description', text: description });
    const notes = blockContent(record.notes);
    if (notes) lines.push({ label: 'Notes', text: notes });
    const personality = asString(record.personality);
    if (personality) lines.push({ label: 'Personality', text: personality });
    const example = asString(record.example);
    if (example) lines.push({ label: 'Example', text: example });
    const tags = asStringList(record.tags);
    if (tags.length > 0) lines.push({ label: 'Tags', items: tags });
  } else {
    const keys = Object.keys(record);
    if (keys.length > 0) lines.push({ label: 'Fields', items: keys });
  }

  return { kind, title, subtitle, lines };
}

/** Raw JSON string for an artifact `{kind, artifact}` row. */
export function artifactRawJson(artifact: GuidedArtifact): string {
  const value = artifact.artifact;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value ?? null, null, 2) ?? 'null';
  } catch {
    return '{}';
  }
}

// --- Request action availability --------------------------------------------

export function requestCanCancel(request: GuidedRequest): boolean {
  return !request.dismissed && (request.status === 'queued' || request.status === 'running');
}

export function requestCanAccept(request: GuidedRequest): boolean {
  if (request.dismissed) return false;
  if (request.status !== 'done') return false;
  if (request.artifacts.length === 0) return false;
  return !request.accepted;
}

export function requestCanRetry(request: GuidedRequest): boolean {
  return (
    request.status === 'error' &&
    !request.dismissed &&
    request.hasFrozenBody !== false
  );
}

export function requestCanDismiss(request: GuidedRequest): boolean {
  return !request.dismissed && request.status !== 'queued' && request.status !== 'running';
}

export function requestLatestData(request: GuidedRequest): JsonObject | null {
  const artifact = request.artifacts[request.artifacts.length - 1];
  if (!artifact) return null;
  const data = artifact.artifact;
  return isPlainObjectValue(data) ? (data as JsonObject) : null;
}

export function jsonValueLabel(value: JsonValue | undefined): string {
  if (value === undefined) return '';
  if (value === null) return 'null';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

// --- Stepper/chaining, host projection, finish guard ------------------------

export interface GuidedCatalogScopeLike {
  kind: string;
  label?: string;
  description?: string;
  next_kinds?: string[];
}

export interface GuidedStepDef {
  kind: GuidedScopeKind;
  label: string;
  description: string;
  nextKinds: string[];
}

/**
 * Derive the stepper chain for a host from the guided catalog's next_kinds
 * (falling back to shipped rules). Character hosts are a single-step chain;
 * universe hosts chain universe -> scenario -> greeting.
 */
export function guidedKindChain(
  host: GuidedHostContext | null | undefined,
  scopes?: readonly GuidedCatalogScopeLike[] | null,
): GuidedStepDef[] {
  const catalog = new Map<string, GuidedCatalogScopeLike>();
  for (const scope of scopes ?? []) {
    if (scope && typeof scope.kind === 'string' && scope.kind.length > 0) {
      catalog.set(scope.kind, scope);
    }
  }
  const known = (kind: string): boolean => catalog.size === 0 || catalog.has(kind);
  const labelFor = (kind: string): string => catalog.get(kind)?.label ?? guidedKindLabel(kind);
  const descriptionFor = (kind: string): string => catalog.get(kind)?.description ?? '';
  const nextFor = (kind: string): string[] => {
    const fromCatalog = catalog.get(kind)?.next_kinds;
    if (Array.isArray(fromCatalog)) return [...fromCatalog];
    return [...(GUIDED_NEXT_KINDS[kind] ?? [])];
  };

  const hostKind = guidedKindForHost(host);
  let kinds: string[];
  if (hostKind === 'character') {
    kinds = ['character'];
  } else {
    const chain: string[] = [];
    const visited = new Set<string>();
    let current: string | null = 'universe';
    while (current && !visited.has(current) && chain.length < 8) {
      visited.add(current);
      if (current !== 'character' && known(current)) chain.push(current);
      const next: string | null =
        nextFor(current).find(
          (candidate) => !visited.has(candidate) && candidate !== 'character' && known(candidate),
        ) ?? null;
      current = next;
    }
    if (chain.length === 0) chain.push(hostKind);
    kinds = chain;
  }
  return kinds.map((kind) => ({
    kind,
    label: labelFor(kind),
    description: descriptionFor(kind),
    nextKinds: nextFor(kind),
  }));
}

/** True when a request for the given kind has an accepted, completed artifact. */
export function stepHasAcceptedResult(
  requests: readonly GuidedRequest[],
  kind: GuidedScopeKind,
): boolean {
  return requests.some(
    (request) =>
      request.accepted &&
      !request.dismissed &&
      request.status === 'done' &&
      request.artifacts.length > 0 &&
      request.kind === kind,
  );
}

/** Latest accepted artifacts (one per accepted request, request order). */
export function acceptedGuidedArtifacts(
  requests: readonly GuidedRequest[],
): GuidedArtifactLike[] {
  const out: GuidedArtifactLike[] = [];
  for (const request of requests) {
    if (!request.accepted || request.dismissed || request.status !== 'done') continue;
    const artifact = request.artifacts[request.artifacts.length - 1];
    if (!artifact) continue;
    out.push({ kind: artifact.kind, artifact: artifact.artifact });
  }
  return out;
}

export interface GuidedScenarioTarget {
  value: string;
  label: string;
  source: 'host' | 'batch';
}

/** Greeting merge target scenarios: accepted scenario results plus host draft scenarios. */
export function guidedScenarioTargets(
  host: GuidedHostContext | null | undefined,
  requests: readonly GuidedRequest[],
): GuidedScenarioTarget[] {
  const out: GuidedScenarioTarget[] = [];
  const seen = new Set<string>();
  const push = (name: string, source: 'host' | 'batch') => {
    const trimmed = name.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) return;
    seen.add(trimmed);
    out.push({
      value: trimmed,
      label: `${trimmed} (${source === 'batch' ? 'accepted' : 'draft'})`,
      source,
    });
  };
  for (const artifact of acceptedGuidedArtifacts(requests)) {
    if (artifact.kind !== 'scenario' || !isPlainObjectValue(artifact.artifact)) continue;
    push(asString(artifact.artifact.name), 'batch');
  }
  const draft = isPlainObjectValue(host?.draft) ? host?.draft : null;
  const data = draft && isPlainObjectValue(draft.data) ? draft.data : null;
  if (data && Array.isArray(data.scenarios)) {
    for (const scenario of data.scenarios) {
      if (!isPlainObjectValue(scenario)) continue;
      push(asString(scenario.name), 'host');
    }
  }
  return out;
}

/** Explicit preflight target reason for the current step kind. */
export function guidedGenerateTargetError(
  kind: GuidedScopeKind,
  targets: readonly GuidedScenarioTarget[],
  selectedTarget: string | null | undefined,
): string | null {
  if (kind !== 'greeting') return null;
  if (targets.length === 0) return 'Add or accept a scenario before generating greetings';
  if (!selectedTarget || !targets.some((target) => target.value === selectedTarget)) {
    return 'Select a target scenario for greetings';
  }
  return null;
}

/**
 * Structured host context for a request: the host draft with accepted results
 * projected in (host draft context propagated between stepper steps).
 */
export function projectGuidedHostContext(
  host: GuidedHostContext | null | undefined,
  requests: readonly GuidedRequest[],
  options: GuidedMergeOptions = {},
): GuidedHostContext | null {
  if (!host) return null;
  const artifacts = acceptedGuidedArtifacts(requests);
  if (artifacts.length === 0) return host;
  const draft = isPlainObjectValue(host.draft) ? (host.draft as JsonObject) : {};
  const isCharacter =
    guidedKindForHost(host) === 'character' ||
    ['characters', 'character'].includes((host.entityKind ?? '').toLowerCase());
  const outcome = isCharacter
    ? mergeGuidedIntoCharacter(draft, artifacts)
    : mergeGuidedIntoUniverse(draft, artifacts, options);
  if (!outcome) return host;
  return { ...host, draft: outcome.value as JsonObject };
}

export interface GuidedFinishInput {
  requests: readonly GuidedRequest[];
  host: GuidedHostContext | null;
  options?: GuidedMergeOptions;
  /** Optional override of current host summary (defaults to summarizing host). */
  hostSummary?: string;
  /** Optional override of stale-host state (store computed). */
  hostStale?: boolean;
}

export interface GuidedFinishState {
  canFinish: boolean;
  reason: string | null;
  stale: boolean;
  hostMissing: boolean;
  requiresConfirm: boolean;
  confirmMessage: string | null;
}

/**
 * Finish gating: at least one accepted result, attached non-stale host draft,
 * and a valid merge plan (targets/names/overwrites). Universe + accepted
 * scenarios require confirmation before replacing the shell.
 */
export function guidedFinishState(input: GuidedFinishInput): GuidedFinishState {
  const artifacts = acceptedGuidedArtifacts(input.requests);
  const hostSummary = input.hostSummary ?? summarizeGuidedHostContext(input.host);
  const stale = input.hostStale ?? isGuidedHostStale(input.requests, hostSummary);
  const hostMissing = !input.host;
  const base: GuidedFinishState = {
    canFinish: false,
    reason: null,
    stale,
    hostMissing,
    requiresConfirm: false,
    confirmMessage: null,
  };
  if (artifacts.length === 0) {
    return { ...base, reason: 'Accept at least one completed result before finishing' };
  }
  if (hostMissing) {
    return {
      ...base,
      reason: 'No host draft is attached; reopen guided generation from a host editor',
    };
  }
  if (stale) {
    return {
      ...base,
      reason: 'Host draft changed since these requests were created; restore the host draft to finish',
    };
  }
  const draft = isPlainObjectValue(input.host?.draft) ? (input.host?.draft as Record<string, unknown>) : {};
  if (input.host?.draft !== undefined && input.host?.draft !== null && !isPlainObjectValue(input.host?.draft)) {
    return { ...base, reason: 'Host draft is not a JSON object' };
  }
  const hostIsCharacter = guidedKindForHost(input.host) === 'character';
  const outcome = hostIsCharacter
    ? mergeGuidedIntoCharacter(draft, artifacts)
    : mergeGuidedIntoUniverse(draft, artifacts, input.options ?? {});
  if (!outcome) return { ...base, reason: 'No accepted results can be merged into this draft' };
  if (outcome.errors.length > 0) return { ...base, reason: outcome.errors[0] };
  if (outcome.ignored.length > 0) {
    const ignored = [...new Set(outcome.ignored)].join(', ');
    return { ...base, reason: `Cannot merge ${ignored} result(s) into this host draft` };
  }
  if (outcome.applied.length === 0) {
    return { ...base, reason: 'No accepted results can be merged into this draft' };
  }
  const acceptedKinds = artifacts.map((artifact) => artifact.kind);
  const requiresConfirm =
    acceptedKinds.includes('universe') && acceptedKinds.includes('scenario');
  return {
    ...base,
    canFinish: true,
    requiresConfirm,
    confirmMessage: requiresConfirm
      ? 'The accepted universe replaces the card shell and accepted scenarios will be appended to the draft. Continue?'
      : null,
  };
}

export type { GuidedArtifactLike, GuidedMergeOptions };
