// Pure form model for the shared EntryEditor (lorebook entries, character sheet
// blocks, starred entries). Mirrors the server lore.Spec JSON shape (server
// internal lore/spec.go + variant defaults in variant.go) with UX-only
// validation; the server stays authoritative.
//
// Exports:
//   - EntryVariant / EntryEditorValue / EntryEditorOutput / LoreSpecValue types
//   - variantDefaults(variant) -> full default spec for one host variant
//   - normalizeLoreSpec(raw, variant) -> full spec with defaults filled,
//     known fields coerced/kept, unknown extra keys preserved
//   - validateEntryForm(value, variant) -> field -> message map (UX only)
//   - entryFormOutput(value, variant) -> normalized {key, spec} output
//   - entryFormDirty(value, baseline) -> deep diff on {key, spec}
//   - entryRecordsDirty(output, baselineValue, variant?) -> output vs baseline
//   - entryJoinSentence(spec) -> when the entry joins, in one sentence
//   - specToJson(spec) / parseSpecJson(text, variant) -> Form/JSON helpers

import { errorMessage } from '@/shared/errors';
import { cloneValue } from '@/shared/json';

/** One name and one explanation for the `ignore_budget` option, in the editor and in lists. */
export const IGNORE_BUDGET_LABEL = 'Ignore budget';
export const IGNORE_BUDGET_HELP =
  "Always included when it triggers, even past the lore limits. Only for entries the story can't do without: it takes room from chat history and can force the prompt to rebuild.";

export type EntryVariant = 'lorebook' | 'character-block' | 'starred';

/** `self` stands alone: only the reply that writes the entry's own character. */
export type LoreSurface = 'user' | 'party' | 'universe' | 'self';
export const LORE_SURFACES: readonly LoreSurface[] = ['user', 'party', 'universe'];

export type LoreTurnType = 'user' | 'universe' | 'any';
export const LORE_TURN_TYPES: readonly LoreTurnType[] = ['user', 'universe', 'any'];

export const DEFAULT_PRIORITY = 1000;
export const DEFAULT_MATCH_TURNS = 4;
export const DEFAULT_MATCH_TOKEN_WINDOW = 2000;
export const DEFAULT_RECURSION_MAX = 1;
export const DEFAULT_RECURSION_ONLY = 0;

/** EntryRecord-shape input; passthrough fields stay on the parent record. */
export interface EntryEditorValue {
  key: string;
  spec?: unknown;
  [extra: string]: unknown;
}

export interface LoreScopeValue {
  chat: boolean;
  instructions: boolean;
  active_party: boolean;
  lorebooks: boolean;
  recursion_max: number;
  recursion_only: number;
  [extra: string]: unknown;
}

export interface LoreKeywordValue {
  list: string[];
  fuzzy: boolean;
  /** How a keyword of several words matches; absent is any order. */
  word_order?: LoreWordOrder;
  [extra: string]: unknown;
}

export type LoreWordOrder = 'phrase' | 'in_order' | 'any_order' | 'any_word';

/** How a keyword of several words matches, for lore entries and party members. */
export const WORD_ORDER_OPTIONS: { label: string; value: LoreWordOrder }[] = [
  { label: 'All words, any order', value: 'any_order' },
  { label: 'In this order', value: 'in_order' },
  { label: 'Exact phrase', value: 'phrase' },
  { label: 'Split: any one word', value: 'any_word' },
];
export const WORD_ORDER_LABEL = 'Multi-word match';
export const WORD_ORDER_HELP =
  'How a keyword such as "iron sword" is found. All words, any order: both words are somewhere in one message. In this order: iron comes before sword, and other words may stand between. Exact phrase: only "iron sword". Split: iron alone or sword alone is enough, which suits names. Small words such as "the" and "of" count only in an exact phrase and in Split. One keyword of the list is always enough.';

/** The word order as the server reads it: any order when nothing valid is set. */
export function readWordOrder(value: unknown): LoreWordOrder {
  return value === 'phrase' || value === 'in_order' || value === 'any_word' ? value : 'any_order';
}

export interface LoreMatchValue {
  match_turns: number;
  match_token_window: number;
  keyword: LoreKeywordValue;
  /** Also joins when the recent messages are about the entry; omitted when off. */
  relevance?: boolean;
  [extra: string]: unknown;
}

/** Typed server lore.Spec shape (full normalized form; optional fields omit when unset). */
export interface LoreSpecValue {
  enabled: boolean;
  description: string;
  transient: boolean;
  priority: number;
  ignore_budget: boolean;
  surfaces: LoreSurface[];
  scope: LoreScopeValue;
  turn_type: LoreTurnType;
  /** 1 is every turn, 0 is off. An entry that names no trigger at all has 1. */
  on_turn_count: number;
  probability?: number;
  /** Probability filters the pull instead of triggering it. */
  probability_gate?: boolean;
  /** Turns the entry stays after it joined, and then stays out: see `entryComesAndGoes`. */
  sticky?: number;
  cooldown?: number;
  match: LoreMatchValue;
  [extra: string]: unknown;
}

/** Normalized full spec from form values; unknown extra spec keys are preserved. */
export interface EntryEditorOutput {
  key: string;
  spec: LoreSpecValue;
}

/** Map of field path -> human message (UX validation only). */
export type EntryFormErrors = Record<string, string>;

/**
 * Whether `sticky` and `cooldown` have a say, like the server: ordinary lore
 * stays in the prompt once sent, so there is nothing to keep or to hold back.
 */
export function entryComesAndGoes(spec: Pick<LoreSpecValue, 'transient' | 'probability' | 'probability_gate'>): boolean {
  return spec.transient || spec.probability_gate === true || (spec.probability ?? 0) > 0;
}

/** Whether nothing can bring the entry in: every trigger is off. */
export function entryHasNoTrigger(
  spec: Pick<LoreSpecValue, 'on_turn_count' | 'probability' | 'match'>,
): boolean {
  return (
    spec.on_turn_count === 0 &&
    spec.match.keyword.list.length === 0 &&
    spec.match.relevance !== true &&
    spec.probability === undefined
  );
}

/** Like the server: every turn, with no roll before it and no cooldown that keeps it out. */
export function entryIsAlwaysActive(spec: LoreSpecValue): boolean {
  return spec.on_turn_count === 1 && !spec.probability_gate && !(spec.cooldown && entryComesAndGoes(spec));
}

/** Whether only the reply that writes the entry's own character gets it. */
export function entryIsSecret(spec: Pick<LoreSpecValue, 'surfaces'>): boolean {
  return spec.surfaces.includes('self');
}

export type SpecJsonParseResult =
  | { ok: true; spec: LoreSpecValue }
  | { ok: false; errors: string[] };

const SPEC_KEYS = new Set([
  'enabled',
  'description',
  'transient',
  'priority',
  'ignore_budget',
  'surfaces',
  'scope',
  'turn_type',
  'on_turn_count',
  'probability',
  'probability_gate',
  'sticky',
  'cooldown',
  'match',
]);
const SCOPE_KEYS = new Set([
  'chat',
  'instructions',
  'active_party',
  'lorebooks',
  'recursion_max',
  'recursion_only',
]);
const MATCH_KEYS = new Set(['match_turns', 'match_token_window', 'keyword', 'relevance']);
const KEYWORD_KEYS = new Set(['list', 'fuzzy', 'word_order']);
const SURFACE_SET = new Set<string>([...LORE_SURFACES, 'self']);
const TURN_TYPE_SET = new Set<string>(LORE_TURN_TYPES);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function copyUnknown(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  known: Set<string>,
): void {
  for (const [key, value] of Object.entries(source)) {
    if (known.has(key) || value === undefined) continue;
    target[key] = cloneValue(value);
  }
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readTurnType(value: unknown, fallback: LoreTurnType): LoreTurnType {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return TURN_TYPE_SET.has(trimmed) ? (trimmed as LoreTurnType) : fallback;
}

function normalizeSurfaces(raw: unknown, fallback: LoreSurface[]): LoreSurface[] {
  if (!Array.isArray(raw)) return [...fallback];
  const selected = new Set<LoreSurface>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const normalized = item.trim().toLowerCase();
    if (SURFACE_SET.has(normalized)) selected.add(normalized as LoreSurface);
  }
  return selected.has('self') ? ['self'] : LORE_SURFACES.filter((surface) => selected.has(surface));
}

function defaultScope(): LoreScopeValue {
  return {
    chat: true,
    instructions: false,
    active_party: true,
    lorebooks: false,
    recursion_max: DEFAULT_RECURSION_MAX,
    recursion_only: DEFAULT_RECURSION_ONLY,
  };
}

function normalizeScope(raw: unknown, defaults: LoreScopeValue): LoreScopeValue {
  const out: LoreScopeValue = {
    chat: defaults.chat,
    instructions: defaults.instructions,
    active_party: defaults.active_party,
    lorebooks: defaults.lorebooks,
    recursion_max: defaults.recursion_max,
    recursion_only: defaults.recursion_only,
  };
  if (!isPlainObject(raw)) return out;
  out.chat = readBoolean(raw.chat, defaults.chat);
  out.instructions = readBoolean(raw.instructions, defaults.instructions);
  out.active_party = readBoolean(raw.active_party, defaults.active_party);
  out.lorebooks = readBoolean(raw.lorebooks, defaults.lorebooks);
  const recursionMax = readFiniteNumber(raw.recursion_max);
  if (recursionMax !== undefined) out.recursion_max = recursionMax;
  const recursionOnly = readFiniteNumber(raw.recursion_only);
  if (recursionOnly !== undefined) out.recursion_only = recursionOnly;
  copyUnknown(out, raw, SCOPE_KEYS);
  return out;
}

function normalizeKeyword(raw: unknown, defaults: LoreKeywordValue): LoreKeywordValue {
  const out: LoreKeywordValue = { list: [...defaults.list], fuzzy: defaults.fuzzy };
  if (!isPlainObject(raw)) return out;
  if (Array.isArray(raw.list)) {
    out.list = raw.list
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  if (typeof raw.fuzzy === 'boolean') out.fuzzy = raw.fuzzy;
  const wordOrder = readWordOrder(raw.word_order);
  if (wordOrder !== 'any_order') out.word_order = wordOrder;
  copyUnknown(out, raw, KEYWORD_KEYS);
  return out;
}

function normalizeMatch(raw: unknown, defaults: LoreMatchValue): LoreMatchValue {
  const out: LoreMatchValue = {
    match_turns: defaults.match_turns,
    match_token_window: defaults.match_token_window,
    keyword: normalizeKeyword(undefined, defaults.keyword),
  };
  if (!isPlainObject(raw)) return out;
  const matchTurns = readFiniteNumber(raw.match_turns);
  if (matchTurns !== undefined) out.match_turns = matchTurns;
  const matchTokenWindow = readFiniteNumber(raw.match_token_window);
  if (matchTokenWindow !== undefined) out.match_token_window = matchTokenWindow;
  out.keyword = normalizeKeyword(raw.keyword, defaults.keyword);
  if (raw.relevance === true) out.relevance = true;
  copyUnknown(out, raw, MATCH_KEYS);
  return out;
}

function baseMatch(keywordList: string[]): LoreMatchValue {
  return {
    match_turns: DEFAULT_MATCH_TURNS,
    match_token_window: DEFAULT_MATCH_TOKEN_WINDOW,
    keyword: { list: [...keywordList], fuzzy: true },
  };
}

/**
 * Variant defaults applied when optional spec fields are missing.
 * All of them join every turn, which is a cadence of 1.
 * - lorebook: standard lore defaults (user turn type, all surfaces)
 * - character-block: description defaults (user+party surfaces,
 *   chat+active_party scope)
 * - starred: quick-note semantics (transient, ignore_budget, all surfaces); the
 *   server adds the priority, after the notes that are there
 */
export function variantDefaults(variant: EntryVariant): LoreSpecValue {
  const scope = defaultScope();
  if (variant === 'character-block') {
    return {
      enabled: true,
      description: '',
      transient: false,
      priority: DEFAULT_PRIORITY,
      ignore_budget: false,
      surfaces: ['user', 'party'],
      scope: {
        ...scope,
        chat: true,
        active_party: true,
      },
      turn_type: 'any',
      on_turn_count: 1,
      match: baseMatch([]),
    };
  }
  if (variant === 'starred') {
    return {
      enabled: true,
      description: '',
      transient: true,
      priority: DEFAULT_PRIORITY,
      ignore_budget: true,
      surfaces: [],
      scope: { ...scope },
      turn_type: 'any',
      on_turn_count: 1,
      match: baseMatch([]),
    };
  }
  return {
    enabled: true,
    description: '',
    transient: false,
    priority: DEFAULT_PRIORITY,
    ignore_budget: false,
    surfaces: [],
    scope: { ...scope },
    turn_type: 'any',
    on_turn_count: 1,
    match: baseMatch([]),
  };
}

/**
 * Fill defaults for missing optional fields from the variant, keep/coerce valid
 * field values, and preserve unknown extra keys (top-level and nested objects).
 * The input is never mutated.
 */
export function normalizeLoreSpec(raw: unknown, variant: EntryVariant): LoreSpecValue {
  const defaults = variantDefaults(variant);
  const record = isPlainObject(raw) ? raw : {};
  const out: LoreSpecValue = {
    enabled: readBoolean(record.enabled, defaults.enabled),
    description: typeof record.description === 'string' ? record.description : defaults.description,
    transient: readBoolean(record.transient, defaults.transient),
    priority: readFiniteNumber(record.priority) ?? defaults.priority,
    ignore_budget: readBoolean(record.ignore_budget, defaults.ignore_budget),
    surfaces: normalizeSurfaces(record.surfaces, defaults.surfaces),
    scope: normalizeScope(record.scope, defaults.scope),
    turn_type: readTurnType(record.turn_type, defaults.turn_type),
    on_turn_count: 0,
    match: normalizeMatch(record.match, defaults.match),
  };
  const probability = readFiniteNumber(record.probability);
  if (probability !== undefined) out.probability = probability;
  out.on_turn_count = readFiniteNumber(record.on_turn_count) ?? (entryHasNoTrigger(out) ? defaults.on_turn_count : 0);
  // These default to off and are omitted then.
  if (record.probability_gate === true) out.probability_gate = true;
  const sticky = readFiniteNumber(record.sticky);
  if (sticky !== undefined && sticky !== 0) out.sticky = sticky;
  const cooldown = readFiniteNumber(record.cooldown);
  if (cooldown !== undefined && cooldown !== 0) out.cooldown = cooldown;
  copyUnknown(out, record, SPEC_KEYS);
  return out;
}

function isValidInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value);
}

function isValidNonNegativeInteger(value: unknown): value is number {
  return isValidInteger(value) && value >= 0;
}

function rawKeywords(match: Record<string, unknown>): string[] {
  const keyword = isPlainObject(match.keyword) ? match.keyword : {};
  if (!Array.isArray(keyword.list)) return [];
  return keyword.list
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function validateSpecObject(
  spec: Record<string, unknown>,
  variant: EntryVariant,
): EntryFormErrors {
  const errors: EntryFormErrors = {};

  const description = spec.description;
  if (description !== undefined && description !== null && typeof description !== 'string') {
    errors.description = 'Description must be text';
  } else if (
    variant !== 'character-block' &&
    (typeof description !== 'string' || description.trim().length === 0)
  ) {
    errors.description = 'Description is required';
  }

  const booleanFields = {
    enabled: 'Enabled',
    transient: 'Transient',
    ignore_budget: IGNORE_BUDGET_LABEL,
    probability_gate: 'Probability gate',
  };
  for (const [field, label] of Object.entries(booleanFields)) {
    const value = spec[field];
    if (value !== undefined && value !== null && typeof value !== 'boolean') {
      errors[field] = `${label} must be true or false`;
    }
  }

  if (
    spec.probability_gate === true &&
    (spec.probability === undefined || spec.probability === null)
  ) {
    errors.probability_gate = 'Rolling probability first needs a chance';
  }

  for (const field of ['sticky', 'cooldown'] as const) {
    const turns = spec[field];
    if (turns !== undefined && turns !== null && !isValidNonNegativeInteger(turns)) {
      errors[field] = 'Turns must be a whole number (0 or more)';
    }
  }

  if (
    spec.priority !== undefined &&
    spec.priority !== null &&
    !isValidInteger(spec.priority)
  ) {
    errors.priority = 'Priority must be a whole number';
  }

  if (spec.probability !== undefined && spec.probability !== null) {
    const probability = spec.probability;
    if (
      typeof probability !== 'number' ||
      !Number.isFinite(probability) ||
      probability < 0 ||
      probability > 100
    ) {
      errors.probability = 'Chance must be a number between 0 and 100';
    }
  }

  if (spec.on_turn_count !== undefined && spec.on_turn_count !== null) {
    if (!isValidNonNegativeInteger(spec.on_turn_count)) {
      errors.on_turn_count = 'Cadence must be a whole number (0 or more)';
    }
  }

  if (spec.turn_type !== undefined && spec.turn_type !== null) {
    if (typeof spec.turn_type !== 'string') {
      errors.turn_type = 'Turn type must be user, universe, or any';
    } else {
      const trimmed = spec.turn_type.trim();
      if (trimmed.length > 0 && !TURN_TYPE_SET.has(trimmed)) {
        errors.turn_type = 'Turn type must be user, universe, or any';
      }
    }
  }

  if (spec.surfaces !== undefined && spec.surfaces !== null) {
    if (!Array.isArray(spec.surfaces)) {
      errors.surfaces = 'Surfaces must be a list of prompt surfaces';
    } else if (
      spec.surfaces.some(
        (surface) =>
          typeof surface !== 'string' || !SURFACE_SET.has(surface.trim().toLowerCase()),
      )
    ) {
      errors.surfaces = 'Surfaces must be user, party, or universe, or self alone';
    } else if (spec.surfaces.length > 1 && spec.surfaces.some((surface) => String(surface).trim().toLowerCase() === 'self')) {
      errors.surfaces = 'self stands alone: only the replies of the character of this entry';
    }
  }

  const scopeRaw = spec.scope;
  if (scopeRaw !== undefined && scopeRaw !== null && !isPlainObject(scopeRaw)) {
    errors.scope = 'Scope must be a JSON object';
  }
  const scope = isPlainObject(scopeRaw) ? scopeRaw : {};
  for (const field of ['chat', 'instructions', 'active_party', 'lorebooks'] as const) {
    const value = scope[field];
    if (value !== undefined && value !== null && typeof value !== 'boolean') {
      errors[`scope.${field}`] = `Scope ${field.replace('_', ' ')} must be true or false`;
    }
  }
  const recursionMaxRaw = scope.recursion_max;
  const recursionOnlyRaw = scope.recursion_only;
  const recursionMaxOk = recursionMaxRaw === undefined || recursionMaxRaw === null || isValidNonNegativeInteger(recursionMaxRaw);
  if (!recursionMaxOk) {
    errors['scope.recursion_max'] = 'Max recursion depth must be a whole number (0 or more)';
  }
  const recursionOnlyOk = recursionOnlyRaw === undefined || recursionOnlyRaw === null || isValidNonNegativeInteger(recursionOnlyRaw);
  if (!recursionOnlyOk) {
    errors['scope.recursion_only'] = 'The recursion depth must be a whole number (0 or more)';
  }
  const effectiveMax = isValidNonNegativeInteger(recursionMaxRaw)
    ? recursionMaxRaw
    : DEFAULT_RECURSION_MAX;
  const effectiveOnly = isValidNonNegativeInteger(recursionOnlyRaw)
    ? recursionOnlyRaw
    : DEFAULT_RECURSION_ONLY;
  if (
    recursionMaxOk &&
    recursionOnlyOk &&
    isValidNonNegativeInteger(recursionOnlyRaw) &&
    effectiveOnly > effectiveMax
  ) {
    errors['scope.recursion_only'] = 'This is deeper than the max recursion depth';
  }

  const matchRaw = spec.match;
  if (matchRaw !== undefined && matchRaw !== null && !isPlainObject(matchRaw)) {
    errors.match = 'Match settings must be a JSON object';
  }
  const match = isPlainObject(matchRaw) ? matchRaw : {};

  if (match.match_turns !== undefined && match.match_turns !== null) {
    if (!isValidNonNegativeInteger(match.match_turns)) {
      errors['match.match_turns'] = 'Scan depth must be a whole number (0 or more)';
    }
  }
  if (match.match_token_window !== undefined && match.match_token_window !== null) {
    if (!isValidNonNegativeInteger(match.match_token_window)) {
      errors['match.match_token_window'] = 'Tokens to scan must be a whole number (0 or more)';
    }
  }

  if (match.relevance !== undefined && match.relevance !== null && typeof match.relevance !== 'boolean') {
    errors['match.relevance'] = 'Relevance must be true or false';
  }

  const keywordRaw = match.keyword;
  if (keywordRaw !== undefined && keywordRaw !== null && !isPlainObject(keywordRaw)) {
    errors['match.keyword'] = 'Keyword settings must be a JSON object';
  }
  const keyword = isPlainObject(keywordRaw) ? keywordRaw : {};
  if (keyword.list !== undefined && keyword.list !== null) {
    if (!Array.isArray(keyword.list)) {
      errors['match.keyword.list'] = 'Keywords must be a list';
    } else if (keyword.list.some((item) => typeof item !== 'string')) {
      errors['match.keyword.list'] = 'Keywords must be a list of text values';
    }
  }
  if (keyword.fuzzy !== undefined && keyword.fuzzy !== null && typeof keyword.fuzzy !== 'boolean') {
    errors['match.keyword.fuzzy'] = 'Fuzzy matching must be true or false';
  }
  if (keyword.word_order && !WORD_ORDER_OPTIONS.some((option) => option.value === keyword.word_order)) {
    errors['match.keyword.word_order'] = 'Multi-word match must be phrase, in_order, any_order or any_word';
  }

  // recursion_only cross-field constraints (server lore.Normalize rules)
  if (effectiveOnly > 0) {
    if (rawKeywords(match).length === 0) {
      errors['match.keyword.list'] = 'An entry that joins only by recursion needs a keyword';
    }
    if (spec.probability !== undefined && spec.probability !== null) {
      if (!errors.probability) {
        errors.probability = 'An entry that joins only by recursion cannot use probability';
      }
    }
    if (
      typeof spec.on_turn_count === 'number' &&
      Number.isFinite(spec.on_turn_count) &&
      spec.on_turn_count > 0
    ) {
      if (!errors.on_turn_count) {
        errors.on_turn_count = 'An entry that joins only by recursion cannot use cadence';
      }
    }
  }

  return errors;
}

/**
 * Validate an editor draft `{key, spec}` under a variant. UX-only mirror of the
 * server rules; unknown extra spec fields are preserved and not rejected here.
 * Field keys use the spec paths (for example `key`, `description`, `priority`,
 * `probability`, `on_turn_count`, `match.match_turns`,
 * `match.keyword.word_order`, `scope.recursion_only`).
 */
export function validateEntryForm(value: EntryEditorValue, variant: EntryVariant): EntryFormErrors {
  const errors: EntryFormErrors = {};
  const key = typeof value?.key === 'string' ? value.key.trim() : '';
  if (key.length === 0) errors.key = 'Give the entry a name';

  const rawSpec = value?.spec;
  if (rawSpec !== undefined && rawSpec !== null && !isPlainObject(rawSpec)) {
    errors.spec = 'Spec must be a JSON object';
    return errors;
  }
  const specErrors = validateSpecObject(isPlainObject(rawSpec) ? rawSpec : {}, variant);
  for (const [field, message] of Object.entries(specErrors)) {
    errors[field] = message;
  }
  return errors;
}

/** Normalize a draft/record into the emit shape `{key (trimmed), spec}`. */
export function entryFormOutput(
  value: Pick<EntryEditorValue, 'key' | 'spec'>,
  variant: EntryVariant,
): EntryEditorOutput {
  const key = typeof value.key === 'string' ? value.key.trim() : '';
  return {
    key,
    spec: normalizeLoreSpec(value.spec, variant),
  };
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let index = 0; index < a.length; index += 1) {
      if (!deepEqual(a[index], b[index])) return false;
    }
    return true;
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    const leftKeys = Object.keys(left).filter((key) => left[key] !== undefined);
    const rightKeys = Object.keys(right).filter((key) => right[key] !== undefined);
    if (leftKeys.length !== rightKeys.length) return false;
    for (const key of leftKeys) {
      if (!Object.prototype.hasOwnProperty.call(right, key)) return false;
      if (!deepEqual(left[key], right[key])) return false;
    }
    return true;
  }
  return false;
}

function compareKey(key: unknown): string {
  return typeof key === 'string' ? key.trim() : '';
}

/**
 * Deep diff on the `{key, spec}` pair: keys compare trimmed (the server trims
 * keys), specs compare structurally with deep equality. Callers normalize specs
 * with the variant first (entryRecordsDirty does this).
 */
export function entryFormDirty(
  value: Pick<EntryEditorValue, 'key' | 'spec'>,
  baseline: Pick<EntryEditorValue, 'key' | 'spec'>,
): boolean {
  if (compareKey(value.key) !== compareKey(baseline.key)) return true;
  return !deepEqual(value.spec ?? {}, baseline.spec ?? {});
}

/**
 * Compare a normalized editor output against a record-shape baseline value.
 * With a variant, the baseline spec is normalized under the variant defaults so
 * omitted server fields compare equal to their materialized defaults; without
 * one the `{key, spec}` pair is compared literally.
 */
export function entryRecordsDirty(
  output: EntryEditorOutput,
  baselineValue: EntryEditorValue,
  variant?: EntryVariant,
): boolean {
  const baselineKey = compareKey(baselineValue.key);
  if (compareKey(output.key) !== baselineKey) return true;
  if (!variant) {
    return !deepEqual(output.spec, baselineValue.spec ?? {});
  }
  const baselineSpec = normalizeLoreSpec(baselineValue.spec, variant);
  return !deepEqual(output.spec, baselineSpec);
}

/** The first few keywords, quoted: `"storm", "ship" or 2 more`. */
function quotedKeywords(list: string[]): string {
  const shown = list.length > 3 ? list.slice(0, 2) : list;
  const parts = shown.map((word) => `"${word}"`);
  if (list.length > shown.length) parts.push(`${list.length - shown.length} more`);
  return joinWords(parts);
}

function joinWords(parts: string[]): string {
  return parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} or ${parts.at(-1)}`;
}

/** Whether the server always sends the entry fresh at the end: a roll at the start does that, and a chance with turns to stay or stay out. */
export function entryIsTransient(spec: LoreSpecValue): boolean {
  return (
    spec.transient ||
    spec.probability_gate === true ||
    (entryComesAndGoes(spec) && Boolean(spec.sticky || spec.cooldown))
  );
}

/** When the entry joins the prompt, following the server's trigger order. */
export function entryJoinSentence(spec: LoreSpecValue): string {
  if (!spec.enabled) return 'Triggers are off, so it never joins.';
  const { on_turn_count: every, probability } = spec;
  const { sticky = 0, cooldown = 0 } = entryComesAndGoes(spec) ? spec : {};
  const turns = (count: number): string => (count === 1 ? '1 turn' : `${count} turns`);
  const words = spec.match.keyword.list;
  const mention = words.length > 0 ? `when ${quotedKeywords(words)} comes up` : '';
  const about = spec.match.relevance === true ? 'when the recent messages are about it' : '';
  // Staying longer says nothing about an entry that joins every turn anyway.
  const everyTurn = every === 1;
  const after = [
    sticky > 0 && !(everyTurn && cooldown === 0) ? `stays for ${turns(sticky).replace(' ', ' more ')}` : '',
    cooldown > 0 ? `stays out for ${turns(cooldown)}` : '',
  ].filter(Boolean);
  const rest = after.length > 0 ? ` Then it ${after.join(', and after that ')}.` : '';
  if (spec.scope.recursion_only > 0) {
    return mention ? `Joins only by recursion, ${mention} in an entry that joined.${rest}` : 'Never joins: recursion needs a keyword.';
  }
  const gate = spec.probability_gate === true && probability !== undefined;
  if (gate && probability <= 0) return 'Never joins: a 0% chance is rolled first.';
  const cadence = every === 1 ? 'every turn' : every > 0 ? `every ${every} turns` : '';
  const chance = !gate && probability ? `by a ${probability}% chance` : '';
  // Joining every turn leaves nothing for the triggers after it.
  const ways = every === 1 ? [cadence] : [cadence, mention, chance, about].filter(Boolean);
  if (gate) {
    return ways.length > 0
      ? `Rolls a ${probability}% chance first. If it passes, joins ${joinWords(ways)}.${rest}`
      : `Joins by a ${probability}% chance.${rest}`;
  }
  if (ways.length > 0) return `Joins ${joinWords(ways)}.${rest}`;
  return probability !== undefined ? 'Never joins: a 0% chance is its only trigger.' : 'No trigger is on, so it never joins.';
}

export type EntryTriggerKind = 'always' | 'cadence' | 'keywords' | 'probability' | 'relevance' | 'off' | 'never';

/** Whether nothing can bring the entry in as it is set. */
export function entryNeverJoins(spec: LoreSpecValue): boolean {
  return /never joins/i.test(entryJoinSentence(spec));
}

/**
 * What can bring the entry in, in the order the server checks it: cadence,
 * keywords, chance, relevance, or the chance first when it is rolled before the
 * others. A trigger that can never decide is left out: after "every turn"
 * nothing else is asked. `always` is every turn without exception.
 */
export function entryTriggerKinds(spec: LoreSpecValue): EntryTriggerKind[] {
  if (!spec.enabled) return ['off'];
  if (entryNeverJoins(spec)) return ['never'];
  if (spec.scope.recursion_only > 0) return ['keywords'];
  if (entryIsAlwaysActive(spec)) return ['always'];
  const chance = (spec.probability ?? 0) > 0;
  const gate = spec.probability_gate === true && chance;
  const everyTurn = spec.on_turn_count === 1;
  const kinds: EntryTriggerKind[] = [];
  if (gate) kinds.push('probability');
  if (spec.on_turn_count > 0) kinds.push('cadence');
  if (!everyTurn && spec.match.keyword.list.length > 0) kinds.push('keywords');
  if (!everyTurn && chance && !gate) kinds.push('probability');
  if (!everyTurn && spec.match.relevance === true) kinds.push('relevance');
  return kinds;
}

/** Serialize a spec for the JSON editor segment. */
export function specToJson(spec: unknown): string {
  const value = spec === undefined ? {} : spec;
  const text = JSON.stringify(value, null, 2);
  return typeof text === 'string' ? text : '{}';
}

/**
 * Parse and validate the full spec JSON. Unknown extra keys are preserved on
 * success; failures return human-readable `field: message` entries. JSON to
 * Form switching must only proceed when `ok` is true.
 */
export function parseSpecJson(
  text: string,
  variant: EntryVariant,
): SpecJsonParseResult {
  if (typeof text !== 'string' || text.trim().length === 0) {
    return { ok: false, errors: ['Spec JSON is empty'] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const message = errorMessage(error);
    return { ok: false, errors: [`Invalid JSON: ${message}`] };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, errors: ['Spec must be a JSON object'] };
  }
  const errorMap = validateSpecObject(parsed, variant);
  const errors = Object.entries(errorMap).map(([field, message]) => `${field}: ${message}`);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, spec: normalizeLoreSpec(parsed, variant) };
}
