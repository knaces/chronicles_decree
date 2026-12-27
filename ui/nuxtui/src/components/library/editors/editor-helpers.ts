// Pure editor model/helpers shared by the Library entity editors and the
// EntityGallery (validation, draft value contracts, strict update bodies,
// JSON shape validation, tag text parsing, shortcut normalization, display
// names). No store, DOM, or network access so tests cover every rule in Node.

import type {
  Card,
  CardData,
  CardDataStrict,
  CardPicturePromptRequestStrict,
  Character,
  CharacterUpdateRequestStrict,
  PromptbookEntry,
  PromptbookUpdateRequestStrict,
  QuickReply,
  QuickReplyUpdateRequestStrict,
  Sheet,
  InstructionSet,
  SheetData,
  SheetDataStrict,
  UniverseUpdateRequestStrict,
} from '@/contracts/wire.generated';
import type { DraftEcho } from '@/stores/drafts';
import { cloneValue, isRecord, jsonEqual } from '@/stores/helpers';
import { IDENTITY_PREFIX_RE, entityDisplayName } from '@/shared/entities';
import { errorMessage } from '@/shared/errors';

/** The instructions a card or character has. */
export interface CardInstructions {
  instructions?: InstructionSet[];
  post_instructions?: InstructionSet[];
}

export const CHARACTER_INSTRUCTION_HINTS = {
  instructions: 'Rules about this character. The story gets those of everyone in the party; a party member gets only its own.',
};

/** The data with one part replaced, or left out when it is undefined. */
export function withPart<T extends object>(data: T, key: string, part: unknown): T {
  const { [key]: _old, ...others } = data as Record<string, unknown>;
  return (part === undefined ? others : { ...others, [key]: part }) as T;
}

// --- Long text boxes --------------------------------------------------------

/**
 * Shared autosize for prose fields. `field-sizing-content` also sizes boxes in
 * hidden tabs, which the component's scroll-height measurement reads as zero;
 * the height is capped at 20 whole lines, after which the box scrolls.
 */
export const LONG_TEXT_PROPS = {
  autoresize: true,
  maxrows: 20,
  // A text alone keeps a readable line; side by side (`long-text-grid`) texts
  // share the whole width.
  class: 'max-w-(--long-text-width,52rem)',
  ui: { base: 'field-sizing-content min-h-20 max-h-[calc(20lh+0.75rem)]' },
} as const;

/** A note: one line like the fields beside it, more when its text needs them. */
export const NOTE_PROPS = {
  autoresize: true,
  rows: 1,
  maxrows: 6,
  ui: { base: 'field-sizing-content min-h-8 max-h-40' },
} as const;

// --- Lists of big items -----------------------------------------------------

/** The first line with text, without markdown marks, for a one-line preview. */
export function firstLine(text: string): string {
  for (const line of text.split('\n')) {
    const plain = line.replace(/^[\s#>*_-]+/, '').replace(/[*_`]+/g, '').trim();
    if (plain) return plain;
  }
  return '';
}

/** `list` with a copy of an item after it; the named text fields stay unique. */
export function duplicateArrayItem<T>(list: readonly T[], index: number, ...unique: string[]): T[] {
  const item = list[index];
  if (item === undefined) return [...list];
  const copy = cloneValue(item) as T;
  if (isRecord(copy)) {
    for (const field of unique) {
      const taken = list.map((other) => String((other as Record<string, unknown>)[field] ?? ''));
      (copy as Record<string, unknown>)[field] = uniqueName(`${String(copy[field] ?? '')} copy`, taken);
    }
  }
  return [...list.slice(0, index + 1), copy, ...list.slice(index + 1)];
}

// --- Surface context -------------------------------------------------------

/** Resolve the entity id carried by a `library.editor` surface context. */
export function editorEntityId(context: { entityId?: unknown } | null | undefined): string {
  const raw = context?.entityId;
  return typeof raw === 'string' ? raw.trim() : '';
}

// --- Tag text parsing ------------------------------------------------------

/** Comma/newline separated tag input -> trimmed, non-empty, deduplicated list. */
export function parseTagsText(text: string | null | undefined): string[] {
  const raw = typeof text === 'string' ? text : '';
  const out: string[] = [];
  const seen = new Set<string>();
  for (const piece of raw.split(/[,\n]/)) {
    const tag = piece.trim();
    if (tag.length === 0 || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

/** Unicode code-point (rune) length used by server caps/messages. */
export function runeLength(value: string): number {
  return Array.from(value).length;
}

// --- Small immutable list helpers ------------------------------------------

/** The list with the item at `from` taken to `to`. */
export function moveArrayItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/** First free name: `base`, `base 2`, `base 3`, ... (case-insensitive check). */
export function uniqueName(base: string, existing: readonly string[]): string {
  const taken = new Set(existing.map((item) => item.trim().toLowerCase()).filter((item) => item.length > 0));
  const root = base.trim() || 'Item';
  if (!taken.has(root.toLowerCase())) return root;
  let n = 2;
  while (taken.has(`${root} ${n}`.toLowerCase())) n += 1;
  return `${root} ${n}`;
}

// --- Draft value contracts (shared with guided host merge) -----------------

export interface UniverseDraftValue {
  name: string;
  created_by: string;
  created_date: string;
  version: string;
  tags: string[];
  data: CardData;
}

export interface CharacterDraftValue {
  name: string;
  persona: boolean;
  created_by: string;
  created_date: string;
  version: string;
  tags: string[];
  data: SheetData;
}

export type PromptbookPlacement = 'instruction' | 'post';

export interface PromptbookDraftValue {
  name: string;
  placement: PromptbookPlacement;
  text: string;
  scope: string[];
  tags: string[];
  created_by: string;
  version: string;
}

export interface QuickReplyDraftValue {
  name: string;
  shortcut: string;
  text: string;
  category: string;
  created_by: string;
  version: string;
  tags: string[];
}

export type DraftFieldErrors = Record<string, string>;

// --- Server <-> draft value mapping ----------------------------------------

function normalizedSheetData(raw: unknown): SheetData {
  const data = isRecord(raw) ? (cloneValue(raw) as SheetData) : ({} as SheetData);
  if (!isRecord(data.description)) {
    (data as Record<string, unknown>).description = { description: '' };
  }
  if (!isRecord(data.notes)) {
    (data as Record<string, unknown>).notes = { description: '' };
  }
  return data;
}

export function universeDraftValueFromCard(card: Card): UniverseDraftValue {
  return {
    name: entityDisplayName(card),
    created_by: card.created_by ?? '',
    created_date: card.created_date ?? '',
    version: card.version ?? '',
    tags: [...(card.tags ?? [])],
    data: cloneValue(isRecord(card.data) ? card.data : {}) as CardData,
  };
}

export function universeEchoFromCard(card: Card): DraftEcho<UniverseDraftValue> {
  return { value: universeDraftValueFromCard(card), revision: card.revision };
}

export function characterDraftValueFromSheet(sheet: Sheet): CharacterDraftValue {
  return {
    name: entityDisplayName(sheet),
    persona: sheet.persona === true,
    created_by: sheet.created_by ?? '',
    created_date: sheet.created_date ?? '',
    version: sheet.version ?? '',
    tags: [...(sheet.tags ?? [])],
    data: normalizedSheetData(sheet.data),
  };
}

/** A character bundled with a universe, as the value the character form edits. */
export function bundledCharacterDraft(row: Character): CharacterDraftValue {
  return {
    name: row.name ?? '',
    persona: row.persona === true,
    created_by: row.created_by ?? '',
    created_date: row.created_date ?? '',
    version: row.version ?? '',
    tags: row.tags ?? [],
    data: {
      ...row.data,
      description: row.data?.description ?? { description: '' },
      notes: row.data?.notes ?? { description: '' },
    },
  };
}

/** The bundled character for an edited form value; blank fields stay out. */
export function bundledCharacterFromDraft(key: string, value: CharacterDraftValue): Character {
  const row: Character = { key, name: value.name, data: value.data };
  if (value.persona) row.persona = true;
  if (value.created_by) row.created_by = value.created_by;
  if (value.created_date) row.created_date = value.created_date;
  if (value.version) row.version = value.version;
  if (value.tags.length > 0) row.tags = value.tags;
  return row;
}

export function characterEchoFromSheet(sheet: Sheet): DraftEcho<CharacterDraftValue> {
  return { value: characterDraftValueFromSheet(sheet), revision: sheet.revision };
}

export function promptbookDraftValueFromEntry(entry: PromptbookEntry): PromptbookDraftValue {
  return {
    name: entityDisplayName(entry),
    placement: entry.placement === 'post' ? 'post' : 'instruction',
    text: entry.text ?? '',
    scope: [...(entry.scope ?? [])],
    tags: [...(entry.tags ?? [])],
    created_by: entry.created_by ?? '',
    version: entry.version ?? '',
  };
}

export function promptbookEchoFromEntry(entry: PromptbookEntry): DraftEcho<PromptbookDraftValue> {
  return { value: promptbookDraftValueFromEntry(entry), revision: entry.revision };
}

export function quickReplyDraftValueFromEntry(entry: QuickReply): QuickReplyDraftValue {
  return {
    name: entityDisplayName(entry),
    shortcut: entry.shortcut ?? '',
    text: entry.text ?? '',
    category: entry.category ?? '',
    created_by: entry.created_by ?? '',
    version: entry.version ?? '',
    tags: [...(entry.tags ?? [])],
  };
}

export function quickReplyEchoFromEntry(entry: QuickReply): DraftEcho<QuickReplyDraftValue> {
  return { value: quickReplyDraftValueFromEntry(entry), revision: entry.revision };
}

// --- Conflict adopt transforms ---------------------------------------------

interface RevisionRecord {
  revision?: unknown;
  [key: string]: unknown;
}

function hasRevision(current: unknown): current is RevisionRecord {
  return (
    isRecord(current) &&
    typeof current.revision === 'number' &&
    Number.isFinite(current.revision)
  );
}

export function adoptUniverseCard(current: unknown): DraftEcho<UniverseDraftValue> | null {
  if (!hasRevision(current)) return null;
  if (typeof current.name !== 'string' && typeof current.display_name !== 'string') return null;
  if (!isRecord(current.data)) return null;
  const card = current as unknown as Card;
  return universeEchoFromCard(card);
}

export function adoptCharacterSheet(current: unknown): DraftEcho<CharacterDraftValue> | null {
  if (!hasRevision(current)) return null;
  if (typeof current.name !== 'string' && typeof current.display_name !== 'string') return null;
  if (!isRecord(current.data)) return null;
  const sheet = current as unknown as Sheet;
  return characterEchoFromSheet(sheet);
}

export function adoptPromptbookEntry(current: unknown): DraftEcho<PromptbookDraftValue> | null {
  if (!hasRevision(current)) return null;
  if (typeof current.name !== 'string') return null;
  if (typeof current.text !== 'string') return null;
  const entry = current as unknown as PromptbookEntry;
  return promptbookEchoFromEntry(entry);
}

export function adoptQuickReply(current: unknown): DraftEcho<QuickReplyDraftValue> | null {
  if (!hasRevision(current)) return null;
  if (typeof current.name !== 'string') return null;
  if (typeof current.text !== 'string') return null;
  const entry = current as unknown as QuickReply;
  return quickReplyEchoFromEntry(entry);
}

// --- Strict update bodies --------------------------------------------------

/** Fields of the Metadata section that changed. */
export interface MetadataPatch {
  tags?: string[];
  created_by?: string;
  version?: string;
  note?: string;
}

/** Strict universe update body from the draft value (`name` is the display name). */
export function buildUniverseUpdateBody(
  value: UniverseDraftValue,
  expectedRevision: number,
): UniverseUpdateRequestStrict {
  return {
    expected_revision: expectedRevision,
    name: value.name.trim(),
    created_by: value.created_by.trim(),
    created_date: value.created_date.trim(),
    version: value.version.trim(),
    tags: [...value.tags],
    data: cloneValue(value.data) as unknown as CardDataStrict,
  };
}

export function buildCharacterUpdateBody(
  value: CharacterDraftValue,
  expectedRevision: number,
): CharacterUpdateRequestStrict {
  return {
    expected_revision: expectedRevision,
    name: value.name.trim(),
    persona: value.persona === true,
    created_by: value.created_by.trim(),
    created_date: value.created_date.trim(),
    version: value.version.trim(),
    tags: [...value.tags],
    data: cloneValue(normalizedSheetData(value.data)) as unknown as SheetDataStrict,
  };
}

/** An edited character, as the picture dialog sends it to be described. */
export function characterPictureCard(value: CharacterDraftValue): CardPicturePromptRequestStrict {
  const { expected_revision: _, ...character } = buildCharacterUpdateBody(value, 0);
  return { character };
}

/** An edited universe, as the picture dialog sends it to be described. */
export function universePictureCard(value: UniverseDraftValue): CardPicturePromptRequestStrict {
  const { expected_revision: _, ...universe } = buildUniverseUpdateBody(value, 0);
  return { universe };
}

export const PROMPT_SCOPES: readonly string[] = ['user', 'party', 'universe'] as const;
export const PROMPT_SCOPE_ITEMS = [
  { label: 'Reply to you', value: 'user' },
  { label: 'Party members', value: 'party' },
  { label: 'Universe reactions', value: 'universe' },
];
export const PROMPTBOOK_PLACEMENT_ITEMS: { label: string; value: PromptbookPlacement }[] = [
  { label: 'Start of the prompt', value: 'instruction' },
  { label: 'After the messages', value: 'post' },
];

export function canonicalPromptScope(scope: readonly string[]): string[] {
  const selected = new Set(scope.map((item) => item.trim()));
  return PROMPT_SCOPES.filter((surface) => selected.has(surface));
}

export function buildPromptbookUpdateBody(
  value: PromptbookDraftValue,
  expectedRevision: number,
): PromptbookUpdateRequestStrict {
  return {
    expected_revision: expectedRevision,
    name: value.name.trim(),
    placement: value.placement,
    text: value.text.trim(),
    scope: canonicalPromptScope(value.scope),
    created_by: value.created_by.trim(),
    version: value.version.trim(),
    tags: [...value.tags],
  };
}

export function buildQuickReplyUpdateBody(
  value: QuickReplyDraftValue,
  expectedRevision: number,
): QuickReplyUpdateRequestStrict {
  return {
    expected_revision: expectedRevision,
    name: value.name.trim(),
    shortcut: normalizeQuickReplyShortcut(value.shortcut),
    text: value.text.trim(),
    category: value.category.trim(),
    created_by: value.created_by.trim(),
    version: value.version.trim(),
    tags: [...value.tags],
  };
}

/**
 * Whether the server would refuse this display name: names are unique together
 * with their date code, which an update keeps.
 */
function nameTaken(
  name: string,
  others: readonly { id: string; name: string }[],
  entityId: string,
): boolean {
  const own = others.find((entry) => entry.id === entityId)?.name ?? '';
  const code = IDENTITY_PREFIX_RE.exec(own)?.[0] ?? '';
  return others.some((entry) => entry.id !== entityId && entry.name.trim() === `${code}${name}`);
}

// --- Promptbook validation -------------------------------------------------

export function promptbookFieldErrors(
  value: PromptbookDraftValue,
  others: readonly Pick<PromptbookEntry, 'id' | 'name'>[],
  entityId: string,
): DraftFieldErrors {
  const errors: DraftFieldErrors = {};
  const name = value.name.trim();
  if (name.length === 0) {
    errors.name = 'Name is required';
  } else if (nameTaken(name, others, entityId)) {
    errors.name = 'Another promptbook entry already uses this name';
  }
  if (value.placement !== 'instruction' && value.placement !== 'post') {
    errors.placement = 'Placement must be instruction or post';
  }
  if (value.text.trim().length === 0) {
    errors.text = 'Text is required';
  }
  return errors;
}

// --- Quick replies: shortcut normalization / validation / duplicates -------

/** Built-in reserved command names/aliases (server registry owns the full set). */
export const RESERVED_COMMAND_SHORTCUTS: readonly string[] = [
  'search',
  'roll',
  'image',
  'img',
  'party',
  'db',
  'compress',
  'summary',
  'lastreply',
  'store',
  'expression',
  'if',
  'calc',
] as const;

export const QUICK_REPLY_SHORTCUT_RE = /^\/[a-z0-9_-]+$/;

/** Trim, lowercase, and add the leading slash when missing (UX mirror). */
export function normalizeQuickReplyShortcut(raw: string | null | undefined): string {
  let shortcut = typeof raw === 'string' ? raw.trim() : '';
  if (shortcut.length === 0) return '';
  if (!shortcut.startsWith('/')) shortcut = `/${shortcut}`;
  return shortcut.toLowerCase();
}

/** Field message for a shortcut (empty is allowed); null when valid. */
export function validateQuickReplyShortcut(raw: string | null | undefined): string | null {
  const shortcut = normalizeQuickReplyShortcut(raw);
  if (shortcut.length === 0) return null;
  if (shortcut.length < 2 || !QUICK_REPLY_SHORTCUT_RE.test(shortcut)) {
    return 'Shortcut may contain only letters, digits, _ and -';
  }
  const reserved = new Set(RESERVED_COMMAND_SHORTCUTS);
  if (reserved.has(shortcut.slice(1))) {
    return 'Shortcut is a reserved command name';
  }
  return null;
}

export function quickReplyFieldErrors(
  value: QuickReplyDraftValue,
  others: readonly Pick<QuickReply, 'id' | 'name' | 'shortcut'>[],
  entityId: string,
): DraftFieldErrors {
  const errors: DraftFieldErrors = {};
  const name = value.name.trim();
  if (name.length === 0) {
    errors.name = 'Name is required';
  } else if (nameTaken(name, others, entityId)) {
    errors.name = 'Another quick reply already uses this name';
  }
  const shortcutError = validateQuickReplyShortcut(value.shortcut);
  if (shortcutError) {
    errors.shortcut = shortcutError;
  } else {
    const normalized = normalizeQuickReplyShortcut(value.shortcut);
    if (
      normalized.length > 0 &&
      others.some(
        (entry) =>
          entry.id !== entityId &&
          normalizeQuickReplyShortcut(entry.shortcut) === normalized,
      )
    ) {
      errors.shortcut = 'Another quick reply already uses this shortcut';
    }
  }
  if (value.text.trim().length === 0) {
    errors.text = 'Text is required';
  }
  return errors;
}

// --- Structured Advanced JSON validation -----------------------------------

export type JsonShapeResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: string[] };

function validateCommonEntityJson(
  raw: unknown,
  allowed: readonly string[],
): { errors: string[]; record: Record<string, unknown> } {
  const errors: string[] = [];
  if (!isRecord(raw)) {
    return { errors: ['Draft value must be a JSON object'], record: {} };
  }
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) errors.push(`Unknown field "${key}"`);
  }
  if (typeof raw.name !== 'string' || raw.name.trim().length === 0) {
    errors.push('name: Name is required');
  }
  if (typeof raw.created_by !== 'string') {
    errors.push('created_by: Created by must be text');
  }
  if (typeof raw.created_date !== 'string') {
    errors.push('created_date: Created date must be text');
  }
  if (typeof raw.version !== 'string') {
    errors.push('version: Version must be text');
  }
  if (!Array.isArray(raw.tags) || raw.tags.some((tag) => typeof tag !== 'string')) {
    errors.push('tags: Tags must be an array of text values');
  }
  if (!isRecord(raw.data)) {
    errors.push('data: Data must be a JSON object');
  }
  return { errors, record: raw };
}

const UNIVERSE_VALUE_KEYS = ['name', 'created_by', 'created_date', 'version', 'tags', 'data'];
const CHARACTER_VALUE_KEYS = [
  'name',
  'persona',
  'created_by',
  'created_date',
  'version',
  'tags',
  'data',
];

export function validateUniverseDraftJson(raw: unknown): JsonShapeResult<UniverseDraftValue> {
  const { errors } = validateCommonEntityJson(raw, UNIVERSE_VALUE_KEYS);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: cloneValue(raw as UniverseDraftValue) };
}

export function validateCharacterDraftJson(raw: unknown): JsonShapeResult<CharacterDraftValue> {
  const { errors, record } = validateCommonEntityJson(raw, CHARACTER_VALUE_KEYS);
  if (typeof record.persona !== 'boolean') {
    errors.push('persona: Persona must be true or false');
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: cloneValue(raw as CharacterDraftValue) };
}

export function prettyJson(value: unknown): string {
  const text = JSON.stringify(value ?? null, null, 2);
  return typeof text === 'string' ? text : '';
}

export function parseJsonText(
  text: string,
): { ok: true; value: unknown } | { ok: false; errors: string[] } {
  if (typeof text !== 'string' || text.trim().length === 0) {
    return { ok: false, errors: ['JSON is empty'] };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (error) {
    const message = errorMessage(error);
    return { ok: false, errors: [`Invalid JSON: ${message}`] };
  }
}

// --- Draft equality --------------------------------------------------------

export function draftsEqual(a: unknown, b: unknown): boolean {
  return jsonEqual(a, b);
}
