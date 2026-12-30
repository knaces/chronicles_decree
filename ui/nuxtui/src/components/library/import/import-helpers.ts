// Pure helpers for the Library import/export/Templates/SillyTavern overlay
// flows: flow + mode options, strict JSON bundle validation, file kind/type
// detection and size limits, export context mapping, tally labels, and the
// read-only SillyTavern preview summary. No store/DOM access.
import { icons } from '@/design/icons';
import type {
  CatalogResult,
  JSONBundle,
  SillyTavernPreviewResponse,
  Tally,
  TemplateItem,
  TemplatesImportRequestStrict,
} from '@/contracts/wire.generated';
import type {
  ArchiveExportKind,
  BundleExportKind,
  ImportMode,
  SillyTavernLorebookTarget,
} from '@/stores/library';
import type { CollectionKind } from '@/stores';

export const IMPORT_MODES: readonly ImportMode[] = ['skip', 'overwrite', 'copy'] as const;
export const IMPORT_MODE_OPTIONS: Array<{ label: string; value: ImportMode }> = [
  { label: 'Skip existing', value: 'skip' },
  { label: 'Overwrite existing', value: 'overwrite' },
  { label: 'Copy as renamed', value: 'copy' },
];

export function normalizeImportMode(raw: unknown): ImportMode {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && (IMPORT_MODES as readonly string[]).includes(value)
    ? (value as ImportMode)
    : 'skip';
}

/** How the library's copy of a shipped card compares with it. */
export function templateMarks(item: TemplateItem): Array<{ label: string; color: 'info' | 'warning' | 'neutral' }> {
  if (!item.imported) return [];
  return [
    item.newer
      ? { label: 'Newer version available', color: 'warning' }
      : { label: 'Imported', color: 'info' },
    ...(item.edited ? [{ label: 'Edited by you', color: 'neutral' as const }] : []),
  ];
}

// --- Bundle / archive files -------------------------------------------------

export const BUNDLE_FORMAT = 'chronicles-decree';
export const BUNDLE_VERSION = 1;
export const BUNDLE_EXPORT_KINDS: readonly BundleExportKind[] = [
  'universe',
  'character',
  'lorebook',
  'promptbook',
  'quick_reply',
  'connection',
] as const;

export const BUNDLE_KIND_LABELS: Record<BundleExportKind, string> = {
  universe: 'Universe',
  character: 'Character',
  lorebook: 'Lorebook',
  promptbook: 'Promptbook',
  quick_reply: 'Quick reply',
  connection: 'Connection',
};

export const BUNDLE_KIND_OPTIONS: Array<{ label: string; value: BundleExportKind }> =
  BUNDLE_EXPORT_KINDS.map((kind) => ({ label: BUNDLE_KIND_LABELS[kind], value: kind }));

export function isBundleExportKind(raw: unknown): raw is BundleExportKind {
  return typeof raw === 'string' && (BUNDLE_EXPORT_KINDS as readonly string[]).includes(raw);
}

export function isArchiveExportKind(kind: BundleExportKind): kind is ArchiveExportKind {
  return kind === 'universe' || kind === 'character';
}

/** The library collection of a kind; connections are not a library collection. */
export const BUNDLE_KIND_COLLECTIONS: Record<
  Exclude<BundleExportKind, 'connection'>,
  CollectionKind
> = {
  universe: 'universes',
  character: 'characters',
  lorebook: 'lorebooks',
  promptbook: 'promptbook',
  quick_reply: 'quickReplies',
};

/**
 * Resolve the export kind from the canonical `library.import` context
 * `entityKind`. Unknown kinds, quick replies, and missing context return null
 * (no silent universe fallback); the export flow renders an explicit
 * unavailable reason.
 */
export function bundleKindForLibraryContext(entityKind?: string): BundleExportKind | null {
  return isBundleExportKind(entityKind) ? entityKind : null;
}

export const EXPORT_KIND_UNAVAILABLE_REASON =
  'Export is available only from a library collection.';

export const IMPORT_ACCEPT_ATTR = '.json,.jsonc,.zip,application/json,application/zip';

export type ImportFileKind = 'bundle' | 'archive';

export interface ImportFileLike {
  name?: string;
  type?: string;
  size?: number;
}

/** Classify a chosen import file as a JSON bundle or a zip archive. */
export function detectImportFileKind(file: ImportFileLike): ImportFileKind | null {
  const name = (file.name ?? '').trim().toLowerCase();
  const type = (file.type ?? '').trim().toLowerCase();
  if (name.endsWith('.json') || name.endsWith('.jsonc')) return 'bundle';
  if (name.endsWith('.zip')) return 'archive';
  if (type === 'application/json') return 'bundle';
  if (type === 'application/zip' || type === 'application/x-zip-compressed') return 'archive';
  return null;
}

export function importFileError(file: ImportFileLike): string | null {
  const size = typeof file.size === 'number' ? file.size : 0;
  if (size <= 0) return 'File is empty.';
  if (detectImportFileKind(file) === null) {
    return 'Choose a card file (.json or .jsonc), or a .zip with a card and its pictures.';
  }
  return null;
}

export interface JsonBundleParseResult {
  bundle: JSONBundle | null;
  /** The file is not plain JSON; the server reads comments and <<< >>> blocks. */
  text?: string;
  error: string | null;
}

const BUNDLE_KEYS = ['format', 'items', 'kind', 'version'] as const;

/**
 * Parse and validate the basic strict JSON bundle shape
 * `{format:'chronicles-decree', version:1, kind, items}` (exact four keys).
 */
export function parseJsonBundleText(text: string): JsonBundleParseResult {
  const trimmed = text.trim();
  if (trimmed.length === 0) return { bundle: null, error: 'Bundle file is empty.' };
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    return { bundle: null, text, error: null };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { bundle: null, error: 'Bundle JSON must be an object.' };
  }
  const record = raw as Record<string, unknown>;
  const keys = Object.keys(record);
  const extra = keys.filter((key) => !(BUNDLE_KEYS as readonly string[]).includes(key)).sort();
  if (extra.length > 0) {
    return { bundle: null, error: `Bundle has unsupported fields: ${extra.join(', ')}.` };
  }
  const missing = BUNDLE_KEYS.filter((key) => !Object.prototype.hasOwnProperty.call(record, key));
  if (missing.length > 0) {
    return { bundle: null, error: `Bundle is missing required fields: ${missing.join(', ')}.` };
  }
  if (record.format !== BUNDLE_FORMAT) {
    return { bundle: null, error: `Bundle format must be "${BUNDLE_FORMAT}".` };
  }
  if (record.version !== BUNDLE_VERSION) {
    return { bundle: null, error: `Bundle version must be ${BUNDLE_VERSION}.` };
  }
  if (!isBundleExportKind(record.kind)) {
    return { bundle: null, error: 'Bundle kind must be universe, character, lorebook, promptbook, quick_reply, or connection.' };
  }
  if (!Array.isArray(record.items)) {
    return { bundle: null, error: 'Bundle items must be an array.' };
  }
  return {
    bundle: {
      format: BUNDLE_FORMAT,
      version: BUNDLE_VERSION,
      kind: record.kind,
      items: record.items,
    },
    error: null,
  };
}

// --- Tally / catalog result display ----------------------------------------

export const TALLY_FIELDS: ReadonlyArray<{ key: keyof Tally; label: string }> = [
  { key: 'added', label: 'Added' },
  { key: 'updated', label: 'Updated' },
  { key: 'overwritten', label: 'Overwritten' },
  { key: 'renamed', label: 'Renamed' },
  { key: 'skipped', label: 'Skipped' },
  { key: 'duplicate', label: 'Duplicate' },
];

export interface TallyEntry {
  key: keyof Tally | 'error';
  label: string;
  count: number;
}

/** What happened how often, failures first. The server counts no failures; the results do. */
export function tallyEntries(tally: Tally, results: readonly CatalogResult[] = []): TallyEntry[] {
  const failed = results.filter((result) => result.action === 'error').length;
  const counts = TALLY_FIELDS.map(({ key, label }) => ({
    key,
    label,
    count: Number.isFinite(Number(tally[key])) ? Number(tally[key]) : 0,
  }));
  return [{ key: 'error' as const, label: 'Failed', count: failed }, ...counts].filter((entry) => entry.count > 0);
}

const CATALOG_ACTION_LABELS: Record<string, string> = {
  added: 'Added',
  updated: 'Updated',
  overwritten: 'Overwritten',
  renamed: 'Renamed',
  skipped: 'Skipped',
  duplicate: 'Duplicate',
  error: 'Failed',
};

export function catalogActionLabel(action: string): string {
  return CATALOG_ACTION_LABELS[action] ?? action;
}

export function catalogActionColor(
  action: string,
): 'success' | 'info' | 'warning' | 'neutral' | 'error' {
  switch (action) {
    case 'added':
      return 'success';
    case 'updated':
    case 'overwritten':
    case 'renamed':
      return 'info';
    case 'skipped':
    case 'duplicate':
      return 'warning';
    case 'error':
      return 'error';
    default:
      return 'neutral';
  }
}

/** The sign beside the word, so a result does not depend on its color. */
export function catalogActionIcon(action: string): string | undefined {
  const color = catalogActionColor(action);
  if (color === 'error') return icons.circleX;
  if (color === 'warning') return icons.circleMinus;
  if (color === 'neutral') return undefined;
  return color === 'success' ? icons.circleCheck : icons.refreshCw;
}

/** True when a catalog result row carries a per-item failure or id. */
export function catalogResultHasError(result: CatalogResult): boolean {
  return typeof result.error === 'string' && result.error.length > 0;
}

// --- Templates --------------------------------------------------------------

export function toggleSelectedName(
  selected: readonly string[],
  name: string,
  checked: boolean,
): string[] {
  if (checked) return selected.includes(name) ? [...selected] : [...selected, name];
  return selected.filter((item) => item !== name);
}

/** Names of the shipped templates that are ticked, by kind. */
export interface TemplateSelection {
  universes: string[];
  characters: string[];
  lorebooks: string[];
}

export const NO_TEMPLATES: Readonly<TemplateSelection> = { universes: [], characters: [], lorebooks: [] };

export const templateCount = (selection: TemplateSelection): number =>
  selection.universes.length + selection.characters.length + selection.lorebooks.length;

const counted = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

/** "10 universes and 8 characters", without a kind that has none. */
export function countOf(selection: TemplateSelection): string {
  const parts = [
    ...(selection.universes.length ? [counted(selection.universes.length, 'universe')] : []),
    ...(selection.characters.length ? [counted(selection.characters.length, 'character')] : []),
    ...(selection.lorebooks.length ? [counted(selection.lorebooks.length, 'lorebook')] : []),
  ];
  return parts.join(' and ') || 'nothing';
}

/** What a shipped template is, in its own words. */
export function templateText(item: TemplateItem): string {
  return item.description || (item.persona ? 'A blank character for you to play.' : '');
}

/** What a universe brings along in its own card; empty when only itself. */
export function templateBrings(item: TemplateItem): string {
  const parts = [
    ...(item.scenarios ? [counted(item.scenarios, 'scenario')] : []),
    ...(item.characters ? [counted(item.characters, 'character')] : []),
    ...(item.lore ? [counted(item.lore, 'lore entry', 'lore entries')] : []),
  ];
  return parts.length ? `Includes ${parts.join(', ')}` : '';
}

export function buildTemplatesImportBody(selection: TemplateSelection, mode: ImportMode): TemplatesImportRequestStrict {
  return {
    universes: [...selection.universes],
    characters: [...selection.characters],
    lorebooks: [...selection.lorebooks],
    mode,
  };
}

// --- SillyTavern ------------------------------------------------------------

export const ST_MAX_BYTES = 16 * 1024 * 1024;
export const ST_ACCEPT_ATTR = 'image/png,.png,.json,application/json';
export const ST_ACCEPTED_LABEL = 'PNG character card or JSON card/world-info';

export const ST_LOREBOOK_TARGETS: readonly SillyTavernLorebookTarget[] = [
  'embedded',
  'user',
  'none',
] as const;
export const ST_LOREBOOK_TARGET_OPTIONS: Array<{
  label: string;
  value: SillyTavernLorebookTarget;
}> = [
  { label: 'Embedded in card', value: 'embedded' },
  { label: 'User lorebook', value: 'user' },
  { label: 'None (skip card lorebook)', value: 'none' },
];
export const ST_LOREBOOK_NOTE =
  'World-info files always import as a user lorebook; this target applies to card-embedded lorebooks only.';

export function normalizeLorebookTarget(raw: unknown): SillyTavernLorebookTarget {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && (ST_LOREBOOK_TARGETS as readonly string[]).includes(value)
    ? (value as SillyTavernLorebookTarget)
    : 'embedded';
}

/** Content-Type derived from the chosen file name first, then MIME type. */
export function sillyTavernContentType(file: ImportFileLike): 'image/png' | 'application/json' | null {
  const name = (file.name ?? '').trim().toLowerCase();
  const type = (file.type ?? '').trim().toLowerCase();
  if (name.endsWith('.png')) return 'image/png';
  if (name.endsWith('.json')) return 'application/json';
  if (type === 'image/png') return 'image/png';
  if (type === 'application/json' || type === 'text/json') return 'application/json';
  return null;
}

export function sillyTavernFileError(file: ImportFileLike): string | null {
  const size = typeof file.size === 'number' ? file.size : 0;
  if (size <= 0) return 'File is empty.';
  if (size > ST_MAX_BYTES) {
    return `File is too large. Maximum size is ${ST_MAX_BYTES / (1024 * 1024)} MiB.`;
  }
  if (sillyTavernContentType(file) === null) {
    return 'Unsupported file type. Choose a PNG character card or a JSON file.';
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function textOf(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === 'string' ? value : '';
}

function stringListOf(record: Record<string, unknown>, key: string): string[] {
  const value = record[key];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

const PREVIEW_TEXT_LIMIT = 240;

/** Bounded read-only text preview (full text stays in the raw JSON view). */
export function previewText(text: string, limit = PREVIEW_TEXT_LIMIT): string {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  return `${trimmed.slice(0, limit)}...`;
}

export interface SillyTavernInstructionSummary {
  name: string;
  text: string;
}

export interface SillyTavernScenarioSummary {
  name: string;
  instruction: string;
  postInstruction: string;
  greetingCount: number;
  greetings: string[];
}

export interface SillyTavernUniverseSummary {
  name: string;
  createdBy: string;
  version: string;
  tags: string[];
  instructions: SillyTavernInstructionSummary[];
  postInstructions: SillyTavernInstructionSummary[];
  scenarios: SillyTavernScenarioSummary[];
  greetingCount: number;
  embeddedLoreCount: number;
  note: string;
  example: string;
}

export interface SillyTavernLorebookEntrySummary {
  key: string;
  position: number | null;
  text: string;
}

export interface SillyTavernLorebookSummary {
  name: string;
  version: string;
  tags: string[];
  entryCount: number;
  entries: SillyTavernLorebookEntrySummary[];
}

export interface SillyTavernPreviewSummary {
  universe: SillyTavernUniverseSummary | null;
  lorebook: SillyTavernLorebookSummary | null;
}

function instructionSummaries(raw: unknown): SillyTavernInstructionSummary[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    const record = asRecord(item);
    return { name: textOf(record, 'name'), text: previewText(textOf(record, 'instructions')) };
  });
}

function scenarioSummaries(raw: unknown): SillyTavernScenarioSummary[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    const record = asRecord(item);
    const greetings = stringListOf(record, 'greetings');
    return {
      name: textOf(record, 'name'),
      instruction: previewText(textOf(record, 'instruction')),
      postInstruction: previewText(textOf(record, 'post_instruction')),
      greetingCount: greetings.length,
      greetings: greetings.map((greeting) => previewText(greeting)),
    };
  });
}

function loreEntryText(spec: unknown): string {
  const record = asRecord(spec);
  return previewText(textOf(record, 'description') || textOf(record, 'text') || textOf(record, 'content'));
}

/** Summarize the read-only preview universe/lorebook payload for display. */
export function buildSillyTavernPreviewSummary(
  preview: Pick<SillyTavernPreviewResponse, 'universe' | 'lorebook'>,
): SillyTavernPreviewSummary {
  let universe: SillyTavernUniverseSummary | null = null;
  if (preview.universe) {
    const record = asRecord(preview.universe);
    const data = asRecord(record.data);
    const scenarios = scenarioSummaries(data.scenarios);
    universe = {
      name: textOf(record, 'name'),
      createdBy: textOf(record, 'created_by'),
      version: textOf(record, 'version'),
      tags: stringListOf(record, 'tags'),
      instructions: instructionSummaries(data.instructions),
      postInstructions: instructionSummaries(data.post_instructions),
      scenarios,
      greetingCount: scenarios.reduce((total, scenario) => total + scenario.greetingCount, 0),
      embeddedLoreCount: Array.isArray(data.lorebook) ? data.lorebook.length : 0,
      note: previewText(textOf(data, 'note')),
      example: previewText(textOf(data, 'example')),
    };
  }
  let lorebook: SillyTavernLorebookSummary | null = null;
  if (preview.lorebook) {
    const record = asRecord(preview.lorebook);
    const rawEntries = Array.isArray(record.entries) ? record.entries : [];
    const entries = rawEntries.map((item) => {
      const entry = asRecord(item);
      const position =
        typeof entry.position === 'number' && Number.isFinite(entry.position)
          ? entry.position
          : null;
      return {
        key: textOf(entry, 'key'),
        position,
        text: loreEntryText(entry.spec),
      };
    });
    lorebook = {
      name: textOf(record, 'name'),
      version: textOf(record, 'version'),
      tags: stringListOf(record, 'tags'),
      entryCount: entries.length,
      entries,
    };
  }
  return { universe, lorebook };
}
