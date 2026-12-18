import type { JsonObject } from '@/contracts/common';
import type {
  JSONBundle,
  SillyTavernPreviewResponse,
  Tally,
} from '@/contracts/wire.generated';
import type { CollectionDraft, CollectionKind } from '@/stores';

// Pure helpers for the reusable collection workspace, editor shell, JSON/form
// editors, import/export tally formatting, guided merge, and selection/
// virtualization. No Vue/sync imports so they can be unit tested in Node.

export interface ValidationIssue {
  path: string;
  message: string;
}

export interface FilterChipOption {
  label: string;
  value: string;
}

export interface FilterChipDef {
  key: string;
  label: string;
  options: FilterChipOption[];
}

export interface SortOptionDef {
  label: string;
  key: string;
  dir: 'asc' | 'desc';
}

export interface RowBadge {
  label: string;
  severity?: 'secondary' | 'success' | 'info' | 'warn' | 'danger' | 'contrast';
}

export interface EditorSectionDef {
  id: string;
  label: string;
}

export interface EditorCommandDef {
  id: string;
  label: string;
  disabled?: boolean;
  reason?: string;
  onClick: () => void | Promise<void>;
}

export interface RowMenuItem {
  label: string;
  command?: () => void;
  disabled?: boolean;
  separator?: boolean;
}

export interface BulkActionDef {
  id: string;
  label: string;
  severity?: 'secondary' | 'success' | 'warn' | 'danger';
  /** Return confirm text (naming count) when the action needs confirmation. */
  confirm?: (count: number) => string;
}

export interface WindowRange {
  start: number;
  end: number;
  offset: number;
}

/** Virtualization threshold: above this many rows, window the fixed-height list. */
export const VIRTUALIZE_ABOVE = 50;
export const ROW_HEIGHT_PX = 56;
/** Duration the footer shows the transient "Saved" state after a save echo. */
export const SAVED_FLASH_MS = 2000;

/** Prompt surfaces accepted by the server promptscope vocabulary. */
export type PromptScope = 'user' | 'party' | 'universe';

/** Prompt surface options shared by cards, lore, scenarios, and promptbook. */
export const PROMPT_SCOPE_OPTIONS: Array<{ label: string; value: PromptScope }> = [
  { label: 'User', value: 'user' },
  { label: 'Party', value: 'party' },
  { label: 'Universe', value: 'universe' },
];

/** MultiSelect sentinel value for the explicit "All surfaces" option. */
export const ALL_SURFACES_VALUE = '__all_surfaces__';
export const PROMPT_SCOPE_VALUES: readonly PromptScope[] = ['user', 'party', 'universe'];

/** MultiSelect options: explicit All surfaces sentinel plus the surfaces. */
export const PROMPT_SCOPE_SELECT_OPTIONS: Array<{ label: string; value: string }> = [
  { label: 'All surfaces', value: ALL_SURFACES_VALUE },
  ...PROMPT_SCOPE_OPTIONS,
];

function promptScopeList(scopes: unknown): PromptScope[] {
  if (!Array.isArray(scopes)) return [];
  const out: PromptScope[] = [];
  for (const entry of scopes) {
    if (
      typeof entry === 'string' &&
      (PROMPT_SCOPE_VALUES as readonly string[]).includes(entry) &&
      !out.includes(entry as PromptScope)
    ) {
      out.push(entry as PromptScope);
    }
  }
  return out;
}

/** Normalize stored scopes: empty or all three surfaces collapse to [] (all). */
export function normalizePromptScopes(scopes: unknown): PromptScope[] {
  if (Array.isArray(scopes) && scopes.includes(ALL_SURFACES_VALUE)) return [];
  const list = promptScopeList(scopes);
  if (list.length === PROMPT_SCOPE_VALUES.length) return [];
  return list;
}

/** MultiSelect model value: [] shows the explicit All surfaces sentinel. */
export function promptScopeSelection(scopes: unknown): string[] {
  const list = normalizePromptScopes(scopes);
  return list.length === 0 ? [ALL_SURFACES_VALUE] : list;
}

/**
 * Map a MultiSelect update back to the stored scope array ([] = all). Choosing
 * the All surfaces sentinel clears specific scopes; choosing a surface while
 * All surfaces is selected drops the sentinel; selecting all three collapses
 * to [] (all surfaces).
 */
export function applyPromptScopeSelection(next: unknown, previous: unknown = []): PromptScope[] {
  const raw = Array.isArray(next)
    ? next.filter((entry): entry is string => typeof entry === 'string')
    : [];
  const valid = promptScopeList(raw);
  if (raw.includes(ALL_SURFACES_VALUE)) {
    const prevHadAll = normalizePromptScopes(previous).length === 0;
    if (prevHadAll && valid.length > 0) return normalizePromptScopes(valid);
    return [];
  }
  return normalizePromptScopes(valid);
}

export function scopeSummary(scopes: unknown): string {
  const list = normalizePromptScopes(scopes);
  if (list.length === 0) return 'All surfaces';
  const labels = new Map(PROMPT_SCOPE_OPTIONS.map((option) => [option.value, option.label]));
  return list.map((scope) => labels.get(scope) ?? scope).join(', ');
}

// --- Connection option filters ---------------------------------------------

export interface ConnectionTypeLike {
  type?: unknown;
}

/** Filter connections by declared server type (case-insensitive exact match). */
export function filterConnectionsByType<T extends ConnectionTypeLike>(
  connections: readonly T[],
  type: 'chat' | 'image',
): T[] {
  return connections.filter(
    (connection) => typeof connection.type === 'string' && connection.type.trim().toLowerCase() === type,
  );
}

/** Chat-capable connections only (composer, chat settings, party, guided). */
export function chatConnections<T extends ConnectionTypeLike>(connections: readonly T[]): T[] {
  return filterConnectionsByType(connections, 'chat');
}

/** Image connections only (image override pickers). */
export function imageConnections<T extends ConnectionTypeLike>(connections: readonly T[]): T[] {
  return filterConnectionsByType(connections, 'image');
}

/** Read profile promptbook extras from the real `prompting.promptbook` shape. */
export function promptbookRefsFromProfile(profile: unknown): string[] {
  if (!isPlainObject(profile)) return [];
  const prompting = profile.prompting;
  if (!isPlainObject(prompting)) return [];
  const raw = prompting.promptbook;
  return Array.isArray(raw)
    ? raw.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

/** Read profile default user lorebook refs from `prompting.lorebook`. */
export function lorebookRefsFromProfile(profile: unknown): string[] {
  if (!isPlainObject(profile)) return [];
  const prompting = profile.prompting;
  if (!isPlainObject(prompting)) return [];
  const raw = prompting.lorebook;
  return Array.isArray(raw)
    ? raw.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

// --- JSON helpers -----------------------------------------------------------

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export type JsonParseResult =
  | { ok: true; value: unknown }
  | { ok: false; error: string };

/** Parse arbitrary JSON text with a human-readable parse error. */
export function parseJsonText(text: string): JsonParseResult {
  const trimmed = text.trim();
  if (trimmed.length === 0) return { ok: false, error: 'JSON is empty' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Invalid JSON' };
  }
  if (parsed === undefined) return { ok: false, error: 'JSON value is empty' };
  return { ok: true, value: parsed };
}

export type JsonObjectParseResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; error: string };

/** Parse JSON text and require a plain object ({ ... }). */
export function parseJsonObject(text: string): JsonObjectParseResult {
  const parsed = parseJsonText(text);
  if (!parsed.ok) return parsed;
  if (!isPlainObject(parsed.value)) {
    return { ok: false, error: 'Expected a JSON object ({ ... })' };
  }
  return { ok: true, value: parsed.value };
}

export function formatJson(value: unknown): string {
  return JSON.stringify(value === undefined ? {} : value, null, 2);
}

/** Structural equality for JSON-like values (used to sync JSON editor text). */
export function deepEqualJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqualJson(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const aKeys = Object.keys(a).filter((key) => a[key] !== undefined);
    const bKeys = Object.keys(b).filter((key) => b[key] !== undefined);
    if (aKeys.length !== bKeys.length) return false;
    for (const key of aKeys) {
      if (!(key in b)) return false;
      if (!deepEqualJson(a[key], b[key])) return false;
    }
    return true;
  }
  return false;
}

/** Convert any JSON-ish draft value into a JSON-safe object (drops undefined). */
export function toJsonSafeObject(value: unknown): JsonObject {
  if (!isPlainObject(value)) return {};
  try {
    const cloned = JSON.parse(JSON.stringify(value)) as unknown;
    return isPlainObject(cloned) ? (cloned as JsonObject) : {};
  } catch {
    return {};
  }
}

/** Read a dotted path from a nested JSON-like value. */
export function getPathValue(value: unknown, path: string): unknown {
  if (!path) return value;
  let cursor: unknown = value;
  for (const part of path.split('.')) {
    if (Array.isArray(cursor)) {
      const index = Number(part);
      if (!Number.isInteger(index)) return undefined;
      cursor = cursor[index];
    } else if (isPlainObject(cursor)) {
      cursor = cursor[part];
    } else {
      return undefined;
    }
  }
  return cursor;
}

// --- Tag / keyword lists ----------------------------------------------------

/** Split comma or newline separated text into trimmed non-empty entries. */
export function parseTagList(text: string, dedupe = false): string[] {
  const parts = text
    .split(/[,\n]/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (!dedupe) return parts;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    if (seen.has(part)) continue;
    seen.add(part);
    out.push(part);
  }
  return out;
}

export function formatTagList(value: unknown): string {
  if (!Array.isArray(value)) return '';
  return value.filter((entry): entry is string => typeof entry === 'string').join(', ');
}

// --- Immutable list helpers -------------------------------------------------

export function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

export function updateListItem<T>(list: readonly T[], index: number, patch: Partial<T>): T[] {
  if (index < 0 || index >= list.length) return [...list];
  const next = [...list];
  next[index] = { ...(list[index] as T), ...patch };
  return next;
}

export function replaceListItem<T>(list: readonly T[], index: number, item: T): T[] {
  if (index < 0 || index >= list.length) return [...list];
  const next = [...list];
  next[index] = item;
  return next;
}

export function removeListItem<T>(list: readonly T[], index: number): T[] {
  if (index < 0 || index >= list.length) return [...list];
  return list.filter((_, i) => i !== index);
}

export function appendListItem<T>(list: readonly T[], item: T): T[] {
  return [...list, item];
}

/** Move one list item up (-1) or down (+1); returns a new list. */
export function moveListItem<T>(list: readonly T[], index: number, dir: -1 | 1): T[] {
  const target = index + dir;
  if (index < 0 || index >= list.length || target < 0 || target >= list.length) return [...list];
  const next = [...list];
  const item = next[index] as T;
  next[index] = next[target] as T;
  next[target] = item;
  return next;
}

export function uniqueStrings(list: readonly string[]): string[] {
  return [...new Set(list)];
}

// --- Selection --------------------------------------------------------------

export interface SelectionSummary {
  selected: number;
  hidden: number;
}

/** Selection totals with the hidden (filtered-out) count kept selected. */
export function selectionSummary(
  selection: readonly string[],
  visible: readonly { id: string }[],
): SelectionSummary {
  const visibleIds = new Set(visible.map((entity) => entity.id));
  const hidden = selection.filter((id) => !visibleIds.has(id)).length;
  return { selected: selection.length, hidden };
}

/** Unload guard applies only to dirty editor drafts (never composer drafts). */
export function shouldWarnBeforeUnload(dirtyDraftCount: number): boolean {
  return dirtyDraftCount > 0;
}

// --- Virtualization ---------------------------------------------------------

/** Compute the visible slice for a fixed-row-height windowed list. */
export function windowRange(
  total: number,
  scrollTop: number,
  rowHeight: number,
  viewportHeight: number,
  overscan = 4,
): WindowRange {
  if (total <= 0 || rowHeight <= 0) return { start: 0, end: 0, offset: 0 };
  const safeTop = Math.max(0, scrollTop);
  const start = Math.max(0, Math.floor(safeTop / rowHeight) - overscan);
  const visibleRows = Math.ceil(Math.max(viewportHeight, rowHeight) / rowHeight);
  const end = Math.min(total, start + visibleRows + overscan * 2);
  return { start, end, offset: start * rowHeight };
}

// --- Save status ------------------------------------------------------------

export type SaveState = 'clean' | 'dirty' | 'saving' | 'saved' | 'error';

export interface SaveStatusVM {
  state: SaveState;
  label: string;
}

export function isRecentlySaved(
  savedAt: number | null | undefined,
  now: number,
  windowMs = SAVED_FLASH_MS,
): boolean {
  return typeof savedAt === 'number' && savedAt > 0 && now - savedAt >= 0 && now - savedAt < windowMs;
}

/** Derive the footer save indicator from the store draft (server echo aware). */
export function saveStatusFor(
  draft: Pick<CollectionDraft, 'dirty' | 'saving' | 'savedAt' | 'error'>,
  now: number,
): SaveStatusVM {
  if (draft.saving) return { state: 'saving', label: 'Saving...' };
  if (draft.error) return { state: 'error', label: 'Save failed' };
  if (draft.dirty) return { state: 'dirty', label: 'Unsaved changes' };
  if (isRecentlySaved(draft.savedAt, now)) return { state: 'saved', label: 'Saved' };
  return { state: 'clean', label: 'Saved' };
}

// --- Validation / focus -----------------------------------------------------

export interface RequiredFieldSpec {
  path: string;
  label: string;
}

/** Required-field issues over dotted paths; whitespace-only strings are empty. */
export function requiredFieldIssues(
  value: Record<string, unknown>,
  fields: readonly RequiredFieldSpec[],
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const field of fields) {
    const current = getPathValue(value, field.path);
    const empty =
      current === undefined ||
      current === null ||
      (typeof current === 'string' && current.trim().length === 0);
    if (empty) issues.push({ path: field.path, message: `${field.label} is required` });
  }
  return issues;
}

/** Stable DOM id for a field path (focus-first-invalid lookup target). */
export function fieldDomId(path: string): string {
  return `field-${path.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
}

/**
 * Focus the first invalid field control. Editors set `:id="fieldDomId(path)"`
 * on the control (or wrapper); the first focusable descendant is focused.
 */
export function focusFirstInvalid(
  issues: readonly ValidationIssue[],
  root?: { getElementById?: (id: string) => unknown } | null,
): boolean {
  const first = issues[0];
  if (!first) return false;
  const host = root ?? (typeof document !== 'undefined' ? document : null);
  if (!host || typeof host.getElementById !== 'function') return false;
  const element = host.getElementById(fieldDomId(first.path)) as
    | { focus?: () => void; querySelector?: (selector: string) => unknown; scrollIntoView?: (opts?: unknown) => void }
    | null;
  if (!element) return false;
  try {
    element.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  } catch {
    // scrollIntoView is optional/environment-dependent; focus still applies.
  }
  const focusable = element.querySelector?.(
    'input, textarea, select, button, [tabindex]:not([tabindex="-1"])',
  ) as { focus?: () => void } | null | undefined;
  if (focusable && typeof focusable.focus === 'function') {
    focusable.focus();
    return true;
  }
  if (typeof element.focus === 'function') {
    element.focus();
    return true;
  }
  return false;
}

// --- Import / export helpers ------------------------------------------------

export type BundleParseResult =
  | { ok: true; bundle: JSONBundle }
  | { ok: false; error: string };

/** Parse and structurally validate a server JSON bundle (`{format, version, kind, items}`). */
export function parseBundleText(text: string, expectedKind?: string): BundleParseResult {
  const parsed = parseJsonText(text);
  if (!parsed.ok) return parsed;
  if (!isPlainObject(parsed.value)) {
    return { ok: false, error: 'Expected a JSON bundle object' };
  }
  const raw = parsed.value;
  if (typeof raw.format !== 'string' || raw.format.length === 0) {
    return { ok: false, error: 'Bundle "format" is required' };
  }
  if (typeof raw.version !== 'number' || !Number.isInteger(raw.version)) {
    return { ok: false, error: 'Bundle "version" must be an integer' };
  }
  if (typeof raw.kind !== 'string' || raw.kind.length === 0) {
    return { ok: false, error: 'Bundle "kind" is required' };
  }
  if (expectedKind && raw.kind !== expectedKind) {
    return { ok: false, error: `Bundle kind "${raw.kind}" does not match "${expectedKind}"` };
  }
  if (!Array.isArray(raw.items)) {
    return { ok: false, error: 'Bundle "items" must be an array' };
  }
  return {
    ok: true,
    bundle: {
      format: raw.format,
      version: raw.version,
      kind: raw.kind,
      items: raw.items,
    },
  };
}

const TALLY_LABELS: Array<[keyof Tally, string]> = [
  ['added', 'added'],
  ['updated', 'updated'],
  ['overwritten', 'overwritten'],
  ['renamed', 'renamed'],
  ['duplicate', 'duplicate'],
  ['skipped', 'skipped'],
];

/** Format a server `library.Tally` as one compact line (only non-zero buckets). */
export function formatImportTally(tally: Tally | null | undefined): string {
  if (!tally) return 'No import result';
  const parts: string[] = [];
  let total = 0;
  for (const [key, label] of TALLY_LABELS) {
    const count = tally[key];
    if (typeof count === 'number' && count > 0) {
      parts.push(`${label} ${count}`);
      total += count;
    }
  }
  if (parts.length === 0) return 'No item changes';
  return `Total ${total}: ${parts.join(', ')}`;
}

const ACTION_LABELS: Record<string, string> = {
  added: 'Added',
  updated: 'Updated',
  overwritten: 'Overwritten',
  renamed: 'Renamed',
  skipped: 'Skipped',
  duplicate: 'Duplicate',
  error: 'Failed',
};

export function importActionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

/** Back-compat alias used by shared-file import views. */
export function decisionActionLabel(action: string): string {
  return importActionLabel(action);
}

export function importActionSeverity(
  action: string,
): 'success' | 'info' | 'warn' | 'danger' | 'secondary' {
  switch (action) {
    case 'error':
      return 'danger';
    case 'skipped':
    case 'duplicate':
      return 'secondary';
    case 'renamed':
      return 'warn';
    case 'updated':
    case 'overwritten':
      return 'info';
    default:
      return 'success';
  }
}

/** Collection kinds with server bundle import/export adapters. */
export const BUNDLE_KINDS: readonly CollectionKind[] = [
  'universes',
  'characters',
  'lorebooks',
  'promptbook',
];

/** Collection kinds with tar.zst archive export adapters. */
export const ARCHIVE_KINDS: readonly CollectionKind[] = ['universes', 'characters'];

export function supportsBundle(kind: CollectionKind): boolean {
  return BUNDLE_KINDS.includes(kind);
}

export function supportsArchive(kind: CollectionKind): boolean {
  return ARCHIVE_KINDS.includes(kind);
}

// --- SillyTavern import helpers ---------------------------------------------

export type SillyTavernMode = 'skip' | 'overwrite' | 'copy';
export type SillyTavernLorebookTarget = 'embedded' | 'user' | 'none';
export type SillyTavernFileKind = 'png' | 'json';

export interface SillyTavernPreviewCounts {
  instructions: number;
  postInstructions: number;
  scenarios: number;
  greetings: number;
  embeddedLore: number;
  lorebookEntries: number;
  warnings: number;
  existing: number;
}

export const SILLYTAVERN_MODE_VALUES: readonly SillyTavernMode[] = [
  'skip',
  'overwrite',
  'copy',
];

export const SILLYTAVERN_MODE_OPTIONS: Array<{
  label: string;
  value: SillyTavernMode;
}> = [
  { label: 'Skip existing', value: 'skip' },
  { label: 'Overwrite existing', value: 'overwrite' },
  { label: 'Copy (rename)', value: 'copy' },
];

export const SILLYTAVERN_LOREBOOK_TARGET_VALUES: readonly SillyTavernLorebookTarget[] = [
  'embedded',
  'user',
  'none',
];

export const SILLYTAVERN_LOREBOOK_TARGET_OPTIONS: Array<{
  label: string;
  value: SillyTavernLorebookTarget;
}> = [
  { label: 'Embedded in universe card', value: 'embedded' },
  { label: 'User lorebook', value: 'user' },
  { label: 'Drop (none)', value: 'none' },
];

export function isSillyTavernMode(value: unknown): value is SillyTavernMode {
  return typeof value === 'string' && (SILLYTAVERN_MODE_VALUES as readonly string[]).includes(value);
}

export function isSillyTavernLorebookTarget(
  value: unknown,
): value is SillyTavernLorebookTarget {
  return (
    typeof value === 'string' &&
    (SILLYTAVERN_LOREBOOK_TARGET_VALUES as readonly string[]).includes(value)
  );
}

/** World-info input always imports as a user lorebook (target is forced). */
export function sillyTavernLorebookTargetLocked(kind: string | null | undefined): boolean {
  return kind === 'world_info';
}

/** Default lorebook target for a source kind (embedded for cards, user for world-info). */
export function sillyTavernLorebookDefault(
  kind: string | null | undefined,
): SillyTavernLorebookTarget {
  return sillyTavernLorebookTargetLocked(kind) ? 'user' : 'embedded';
}

/** Resolve the effective target from the source kind and requested option. */
export function resolveSillyTavernLorebookTarget(
  kind: string | null | undefined,
  requested: unknown,
): SillyTavernLorebookTarget {
  if (sillyTavernLorebookTargetLocked(kind)) return 'user';
  return isSillyTavernLorebookTarget(requested) ? requested : 'embedded';
}

/** Lorebook target select options; world-info locks to a single user option. */
export function sillyTavernLorebookTargetOptions(
  kind: string | null | undefined,
): Array<{ label: string; value: SillyTavernLorebookTarget }> {
  if (sillyTavernLorebookTargetLocked(kind)) {
    return [{ label: 'User lorebook', value: 'user' }];
  }
  return [...SILLYTAVERN_LOREBOOK_TARGET_OPTIONS];
}

export function sillyTavernExistingKindLabel(kind: string): string {
  if (kind === 'universe') return 'Universe';
  if (kind === 'lorebook') return 'Lorebook';
  return kind;
}

/** Detect a supported SillyTavern upload kind from extension first, then MIME. */
export function sillyTavernFileKind(
  file: { name?: string; type?: string } | null | undefined,
): SillyTavernFileKind | null {
  if (!file) return null;
  const name = String(file.name ?? '').trim().toLowerCase();
  if (name.endsWith('.png')) return 'png';
  if (name.endsWith('.json')) return 'json';
  const mime = String(file.type ?? '').trim().toLowerCase();
  if (mime === 'image/png') return 'png';
  if (mime === 'application/json') return 'json';
  return null;
}

export function sillyTavernContentType(kind: SillyTavernFileKind): string {
  return kind === 'png' ? 'image/png' : 'application/json';
}

export function sillyTavernSourceLabel(source: {
  format: string;
  spec: string;
  kind: string;
}): string {
  const format =
    source.format === 'png' ? 'PNG' : source.format === 'json' ? 'JSON' : source.format;
  const kind =
    source.kind === 'character_card'
      ? 'character card'
      : source.kind === 'world_info'
        ? 'world-info'
        : source.kind;
  const spec = source.spec ? ` (${source.spec})` : '';
  return `${format} ${kind}${spec}`;
}

function arrayLength(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

export function sillyTavernPreviewCounts(
  preview: SillyTavernPreviewResponse,
): SillyTavernPreviewCounts {
  const data = preview.universe?.data as Record<string, unknown> | undefined;
  const scenarios = Array.isArray(data?.scenarios) ? data.scenarios : [];
  let greetings = 0;
  for (const scenario of scenarios) {
    if (isPlainObject(scenario)) greetings += arrayLength(scenario.greetings);
  }
  return {
    instructions: arrayLength(data?.instructions),
    postInstructions: arrayLength(data?.post_instructions),
    scenarios: arrayLength(data?.scenarios),
    greetings,
    embeddedLore: arrayLength(data?.lorebook),
    lorebookEntries: arrayLength(preview.lorebook?.entries),
    warnings: arrayLength(preview.warnings),
    existing: arrayLength(preview.existing),
  };
}

/** Read-only review summary counts (only applicable entities produce lines). */
export function sillyTavernSummaryLines(preview: SillyTavernPreviewResponse): string[] {
  const counts = sillyTavernPreviewCounts(preview);
  const lines: string[] = [];
  if (preview.universe) {
    lines.push(`Instruction sets: ${counts.instructions}`);
    lines.push(`Post instructions: ${counts.postInstructions}`);
    lines.push(`Scenarios: ${counts.scenarios}`);
    lines.push(`Greetings: ${counts.greetings}`);
    lines.push(`Embedded lore entries: ${counts.embeddedLore}`);
  }
  if (preview.lorebook) {
    lines.push(`User lorebook entries: ${counts.lorebookEntries}`);
  }
  return lines;
}

/** One-line whitespace-collapsed excerpt for note/example previews. */
export function formatPreviewExcerpt(value: unknown, max = 160): string {
  if (typeof value !== 'string') return '';
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= max) return collapsed;
  const limit = Math.max(1, max - 3);
  return `${collapsed.slice(0, limit).trimEnd()}...`;
}

// --- Guided merge (artifacts -> draft values, pure) -------------------------

export interface GuidedArtifactLike {
  kind: string;
  artifact: unknown;
}

export interface GuidedMergeOptions {
  /** Greeting merge mode for the target scenario (default replace). */
  greetingMode?: 'append' | 'replace';
  /** Target scenario name for greeting artifacts (host or accepted scenario). */
  greetingTarget?: string | null;
}

export interface GuidedMergeOutcome {
  value: Record<string, unknown>;
  applied: string[];
  ignored: string[];
  errors: string[];
}

function cloneJsonRecord(value: Record<string, unknown>): Record<string, unknown> {
  try {
    const cloned = JSON.parse(JSON.stringify(value)) as unknown;
    if (isPlainObject(cloned)) return cloned;
  } catch {
    // fall through to shallow clone
  }
  return { ...value };
}

function cloneJson<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

function asStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  if (!value.every((entry) => typeof entry === 'string')) return null;
  return [...(value as string[])];
}

function nonEmptyStringArray(value: unknown): string[] | null {
  const list = asStringArray(value);
  if (!list || list.length === 0) return null;
  if (list.some((entry) => entry.trim().length === 0)) return null;
  return list;
}

function nestedRecord(parent: Record<string, unknown>, key: string): Record<string, unknown> {
  const current = parent[key];
  if (isPlainObject(current)) return current;
  const created: Record<string, unknown> = {};
  parent[key] = created;
  return created;
}

function cardScenarioList(data: Record<string, unknown>): unknown[] {
  return Array.isArray(data.scenarios) ? [...data.scenarios] : [];
}

/** Existing card section names (instructions, post instructions, scenarios). */
function cardSectionNames(data: Record<string, unknown>): Set<string> {
  const names = new Set<string>();
  for (const field of ['instructions', 'post_instructions', 'scenarios'] as const) {
    const list = data[field];
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!isPlainObject(entry)) continue;
      const name = typeof entry.name === 'string' ? entry.name.trim() : '';
      if (name.length > 0) names.add(name);
    }
  }
  return names;
}

function scenarioArtifactName(artifact: Record<string, unknown>): string {
  return typeof artifact.name === 'string' ? artifact.name.trim() : '';
}

function artifactRank(kind: string): number {
  switch (kind) {
    case 'universe':
      return 0;
    case 'scenario':
      return 1;
    case 'greeting':
      return 2;
    default:
      return 3;
  }
}

/**
 * Merge accepted guided artifacts into a universe card draft value (real
 * universe.Card shape). Precedence is kind-ordered: universe replaces the
 * shell (identity/tags/created_by/version/note/example/instructions/
 * post_instructions; scenarios/cast/lore/other sections stay), scenarios are
 * appended with section-unique names, greeting results target the selected
 * scenario (`greetings`, append or replace). Returns null with no artifacts.
 */
export function mergeGuidedIntoUniverse(
  card: Record<string, unknown>,
  artifacts: readonly GuidedArtifactLike[],
  options: GuidedMergeOptions = {},
): GuidedMergeOutcome | null {
  if (artifacts.length === 0) return null;
  const next = cloneJsonRecord(card);
  const data = nestedRecord(next, 'data');
  const applied: string[] = [];
  const ignored: string[] = [];
  const errors: string[] = [];
  const seenNames = cardSectionNames(data);
  const ordered = artifacts
    .map((item, index) => ({ item, index }))
    .sort((a, b) => artifactRank(a.item.kind) - artifactRank(b.item.kind) || a.index - b.index);

  for (const { item } of ordered) {
    const artifact = isPlainObject(item.artifact) ? item.artifact : null;
    if (!artifact) {
      ignored.push(item.kind);
      errors.push(`Guided ${item.kind} result is not a JSON object`);
      continue;
    }
    if (item.kind === 'universe') {
      const name = typeof artifact.name === 'string' ? artifact.name.trim() : '';
      if (name.length === 0) {
        ignored.push('universe');
        errors.push('Universe result requires a name');
        continue;
      }
      next.name = name;
      const tags = asStringArray(artifact.tags);
      if (tags) next.tags = tags;
      for (const key of ['created_by', 'version'] as const) {
        if (typeof artifact[key] === 'string' && artifact[key].trim().length > 0) {
          next[key] = artifact[key];
        }
      }
      for (const key of ['note', 'example'] as const) {
        if (typeof artifact[key] === 'string') data[key] = artifact[key];
      }
      for (const key of ['instructions', 'post_instructions'] as const) {
        if (Array.isArray(artifact[key])) data[key] = cloneJson(artifact[key]);
      }
      applied.push('universe');
    } else if (item.kind === 'scenario') {
      const name = scenarioArtifactName(artifact);
      if (name.length === 0) {
        ignored.push('scenario');
        errors.push('Scenario result requires a name');
        continue;
      }
      if (seenNames.has(name)) {
        ignored.push('scenario');
        errors.push(`Scenario name "${name}" already exists in the universe draft`);
        continue;
      }
      const scenario: Record<string, unknown> = { name, greetings: [] };
      for (const key of ['note', 'instruction', 'post_instruction', 'image_style'] as const) {
        if (typeof artifact[key] === 'string') scenario[key] = artifact[key];
      }
      const scenarios = cardScenarioList(data);
      scenarios.push(scenario);
      data.scenarios = scenarios;
      seenNames.add(name);
      applied.push('scenario');
    } else if (item.kind === 'greeting') {
      const greetings = nonEmptyStringArray(artifact.greetings);
      if (!greetings) {
        ignored.push('greeting');
        errors.push('Greeting result requires a non-empty greeting list');
        continue;
      }
      const target = typeof options.greetingTarget === 'string' ? options.greetingTarget.trim() : '';
      if (target.length === 0) {
        ignored.push('greeting');
        errors.push('Select a target scenario for greetings');
        continue;
      }
      const scenarios = cardScenarioList(data);
      const index = scenarios.findIndex(
        (entry) => isPlainObject(entry) && scenarioArtifactName(entry) === target,
      );
      if (index < 0) {
        ignored.push('greeting');
        errors.push(`Target scenario "${target}" was not found in the universe draft`);
        continue;
      }
      const current: Record<string, unknown> = isPlainObject(scenarios[index])
        ? { ...(scenarios[index] as Record<string, unknown>) }
        : { name: target };
      const existing = asStringArray(current.greetings) ?? [];
      current.greetings =
        options.greetingMode === 'append' ? [...existing, ...greetings] : [...greetings];
      scenarios[index] = current;
      data.scenarios = scenarios;
      applied.push('greeting');
    } else {
      ignored.push(item.kind);
    }
  }
  return { value: next, applied, ignored, errors };
}

/**
 * Merge accepted guided artifacts (character) into a character sheet draft
 * value (real character.Sheet shape). Preserves created_by/version; note is
 * not part of the sheet schema and is dropped; description/notes content map
 * to insertion-block text (`description`) while keeping existing spec fields.
 */
export function mergeGuidedIntoCharacter(
  sheet: Record<string, unknown>,
  artifacts: readonly GuidedArtifactLike[],
): GuidedMergeOutcome | null {
  if (artifacts.length === 0) return null;
  const next = cloneJsonRecord(sheet);
  const data = nestedRecord(next, 'data');
  const applied: string[] = [];
  const ignored: string[] = [];
  const errors: string[] = [];

  for (const item of artifacts) {
    const artifact = isPlainObject(item.artifact) ? item.artifact : null;
    if (!artifact || item.kind !== 'character') {
      ignored.push(item.kind);
      if (!artifact) errors.push(`Guided ${item.kind} result is not a JSON object`);
      continue;
    }
    const name = typeof artifact.name === 'string' ? artifact.name.trim() : '';
    if (name.length === 0) {
      ignored.push('character');
      errors.push('Character result requires a name');
      continue;
    }
    next.name = name;
    const tags = asStringArray(artifact.tags);
    if (tags) next.tags = tags;
    if (typeof artifact.persona === 'boolean') next.persona = artifact.persona;
    for (const key of ['created_by', 'version'] as const) {
      if (typeof artifact[key] === 'string' && artifact[key].trim().length > 0) {
        next[key] = artifact[key];
      }
    }
    if (typeof artifact.personality === 'string') data.personality = artifact.personality;
    if (typeof artifact.example === 'string') data.example = artifact.example;
    for (const key of ['description', 'notes'] as const) {
      const block = artifact[key];
      if (!isPlainObject(block)) continue;
      const text = typeof block.content === 'string' ? block.content : null;
      if (text === null) continue;
      const existing = isPlainObject(data[key]) ? (data[key] as Record<string, unknown>) : {};
      data[key] = { ...existing, description: text };
    }
    applied.push('character');
  }
  return { value: next, applied, ignored, errors };
}

// --- Library sections -------------------------------------------------------

/** Map a library route segment to its collections store kind. */
export type LibrarySection = 'universes' | 'characters' | 'lorebook' | 'promptbook';
export const LIBRARY_SECTIONS: readonly LibrarySection[] = [
  'universes',
  'characters',
  'lorebook',
  'promptbook',
];

export const LIBRARY_SECTION_TITLES: Record<LibrarySection, string> = {
  universes: 'Universes',
  characters: 'Characters',
  lorebook: 'Lorebooks',
  promptbook: 'Promptbook',
};

export function isLibrarySection(value: string): value is LibrarySection {
  return (LIBRARY_SECTIONS as readonly string[]).includes(value);
}

// --- Misc -------------------------------------------------------------------

/** Create a client-side id for locally tracked items. */
export function newLocalId(prefix: string): string {
  const cryptoObj = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  const raw = cryptoObj?.randomUUID
    ? cryptoObj.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}:${raw}`;
}

/** Copy arbitrary text to the clipboard; resolves false when unavailable. */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Clipboard permission/availability errors fall through to false.
  }
  return false;
}

/** Compact human byte size for media asset metadata. */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const rounded = Number.isInteger(value) ? String(value) : value >= 10 ? value.toFixed(0) : value.toFixed(1);
  return `${rounded} ${units[unit]}`;
}
