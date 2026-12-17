import type { JsonObject, JsonValue } from '@/contracts/common';
import type {
  GuidedPreviewRequestStrict,
  GuidedPreviewResponse,
} from '@/contracts/wire.generated';
import type { GuidedArtifact, GuidedHostContext, GuidedRequest, GuidedScopeKind, UiError } from '@/stores';

// Pure guided-generation UI helpers: input validation, real request payload
// builders (kind/brief/template?/schema?/connection_id?), disabled-reason rules,
// error diagnostics (D-144 fields), and per-kind artifact previews for request
// cards. Artifact rows are `{kind, artifact}`.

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

function isPlainObject(value: unknown): value is Record<string, unknown> {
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
  if (!isPlainObject(parsed)) {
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
 * Build a deterministic structured summary of the host draft for the guided
 * request `context` field. The same string feeds preview and card generation.
 */
export function summarizeGuidedHostContext(host: GuidedHostContext | null | undefined): string {
  if (!host) return '';
  const lines: string[] = [];
  const surface = typeof host.surface === 'string' ? host.surface.trim() : '';
  if (surface.length > 0) lines.push(`host_surface: ${surface}`);
  if (typeof host.entityKind === 'string' && host.entityKind.trim().length > 0) {
    lines.push(`entity_kind: ${host.entityKind.trim()}`);
  }
  if (typeof host.entityId === 'string' && host.entityId.trim().length > 0) {
    lines.push(`entity_id: ${host.entityId.trim()}`);
  }
  if (host.draft !== undefined && host.draft !== null) {
    try {
      lines.push('host_draft:');
      lines.push(JSON.stringify(host.draft, null, 2) ?? 'null');
    } catch {
      lines.push('host_draft: {}');
    }
  }
  return lines.join('\n');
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

export interface GuidedPreviewSnapshot {
  loading: boolean;
  data: GuidedPreviewResponse | null;
  error: UiError | null;
}

export interface GuidedValidationInput {
  kind: GuidedScopeKind;
  connectionId: string | null;
  brief: string;
  schemaError: string | null;
  preview: GuidedPreviewSnapshot;
}

/**
 * Reasons that block Generate, in priority order. Returns null when ready.
 * Over-context and fit failures always block.
 */
export function generateDisabledReason(input: GuidedValidationInput): string | null {
  if (input.schemaError) return input.schemaError;
  if (!input.connectionId) return 'Select a connection';
  if (input.brief.trim().length === 0) return 'Enter a brief';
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

// --- Error diagnostics (D-144 fields) ----------------------------------------

export interface GuidedDiagnosticEntry {
  path: string;
  message: string;
}

export interface GuidedDiagnostics {
  rawTail: string | null;
  finishReason: string | null;
  responseId: string | null;
  truncationCause: string | null;
  validationErrors: GuidedDiagnosticEntry[];
  reason: string | null;
}

/** Extract guided_invalid diagnostics from an error's details blob. */
export function extractGuidedDiagnostics(error: UiError | null): GuidedDiagnostics | null {
  if (!error || !isPlainObject(error.details)) return null;
  const details = error.details as Record<string, unknown>;
  const rawTail =
    typeof details.raw_tail === 'string'
      ? details.raw_tail
      : typeof details.raw === 'string'
        ? details.raw
        : null;
  const finishReason = typeof details.finish_reason === 'string' ? details.finish_reason : null;
  const responseId = typeof details.response_id === 'string' ? details.response_id : null;
  const truncationCause =
    typeof details.truncation_cause === 'string' ? details.truncation_cause : null;
  const reason = typeof details.reason === 'string' ? details.reason : null;
  const validationErrors: GuidedDiagnosticEntry[] = [];
  if (Array.isArray(details.validation_errors)) {
    for (const entry of details.validation_errors) {
      if (!isPlainObject(entry)) continue;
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
    reason !== null ||
    validationErrors.length > 0;
  if (!hasAny) return null;
  return { rawTail, finishReason, responseId, truncationCause, validationErrors, reason };
}

// --- Artifact previews ------------------------------------------------------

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
  return isPlainObject(value) ? value : null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asObjectList(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is Record<string, unknown> => isPlainObject(item));
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

function shorten(text: string, max = 140): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}...`;
}

function instructionItems(data: Record<string, unknown>, key: string): string[] {
  return asObjectList(data[key]).map((entry) => {
    const name = asString(entry.name) || 'Instruction';
    const text = asString(entry.text);
    return text ? `${name}: ${shorten(text, 90)}` : name;
  });
}

function greetingItems(greetings: unknown): string[] {
  return asObjectList(greetings).map((entry, index) => {
    const title = asString(entry.title) || asString(entry.name) || `Greeting ${index + 1}`;
    const text = asString(entry.text);
    return text ? `${title}: ${shorten(text, 120)}` : title;
  });
}

function scenarioItems(scenarios: unknown): string[] {
  return asObjectList(scenarios).map((entry, index) => {
    const name = asString(entry.name) || `Scenario ${index + 1}`;
    const greetings = asObjectList(entry.greetings);
    const desc = asString(entry.description);
    const greetingPart = greetings.length > 0 ? ` (${greetings.length} greeting${greetings.length === 1 ? '' : 's'})` : '';
    return desc ? `${name}${greetingPart}: ${shorten(desc, 90)}` : `${name}${greetingPart}`;
  });
}

function castItems(cast: unknown): string[] {
  return asObjectList(cast).map((entry, index) => {
    const name = asString(entry.name) || `Cast ${index + 1}`;
    const role = asString(entry.role);
    const desc = asString(entry.description);
    const head = role ? `${name} (${role})` : name;
    return desc ? `${head}: ${shorten(desc, 80)}` : head;
  });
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
    title = asString(record.display_name) || asString(record.name) || 'Universe';
    subtitle = asString(record.description);
    const instructions = instructionItems(record, 'instruction_sets');
    if (instructions.length > 0) lines.push({ label: 'Instructions', items: instructions });
    const post = instructionItems(record, 'post_instructions');
    if (post.length > 0) lines.push({ label: 'Post instructions', items: post });
    const scenarios = scenarioItems(record.scenarios);
    if (scenarios.length > 0) lines.push({ label: 'Scenarios', items: scenarios });
    const cast = castItems(record.cast);
    if (cast.length > 0) lines.push({ label: 'Cast', items: cast });
    const tags = asStringList(record.tags);
    if (tags.length > 0) lines.push({ label: 'Tags', items: tags });
  } else if (kind === 'scenario') {
    title = asString(record.name) || 'Scenario';
    subtitle = asString(record.description);
    const instructions = instructionItems(record, 'instruction_sets');
    if (instructions.length > 0) lines.push({ label: 'Instructions', items: instructions });
    const greetings = greetingItems(record.greetings);
    if (greetings.length > 0) lines.push({ label: 'Greetings', items: greetings });
    const imageStyle = asString(record.image_style);
    if (imageStyle) lines.push({ label: 'Image style', text: imageStyle });
    const tags = asStringList(record.tags);
    if (tags.length > 0) lines.push({ label: 'Tags', items: tags });
  } else if (kind === 'greeting') {
    title = asString(record.title) || asString(record.name) || 'Greeting';
    subtitle = asString(record.name);
    const text = asString(record.text);
    if (text) lines.push({ label: 'Text', text });
  } else {
    title = asString(record.display_name) || asString(record.name) || 'Character';
    subtitle = asString(record.description);
    const personality = asString(record.personality);
    if (personality) lines.push({ label: 'Personality', text: personality });
    const partyText = asString(record.party_text);
    if (partyText) lines.push({ label: 'Party text', text: partyText });
    const example = asString(record.example_dialogue);
    if (example) lines.push({ label: 'Example dialogue', text: example });
    const entries = asObjectList(record.entries).map((entry, index) => {
      const name = asString(entry.title) || asString(entry.name) || `Entry ${index + 1}`;
      const text = asString(entry.text);
      return text ? `${name}: ${shorten(text, 100)}` : name;
    });
    if (entries.length > 0) lines.push({ label: 'Lore entries', items: entries });
    const tags = asStringList(record.tags);
    if (tags.length > 0) lines.push({ label: 'Tags', items: tags });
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
  return request.status === 'error' && !request.dismissed;
}

export function requestCanDismiss(request: GuidedRequest): boolean {
  return !request.dismissed && request.status !== 'queued' && request.status !== 'running';
}

export function requestLatestData(request: GuidedRequest): JsonObject | null {
  const artifact = request.artifacts[request.artifacts.length - 1];
  if (!artifact) return null;
  const data = artifact.artifact;
  return isPlainObject(data) ? (data as JsonObject) : null;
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

export type { GuidedHostContext };
