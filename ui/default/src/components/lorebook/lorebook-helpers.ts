import type { EntryRecord } from '@/contracts/wire.generated';
import type { ValidationIssue } from '../collections/collection-helpers';
import {
  asArray,
  formatTagList,
  isPlainObject,
  parseTagList,
} from '../collections/collection-helpers';

// Pure helpers for the lorebook workspace over the real server contract:
// EntryRecord { key, position, spec } where spec is lore.Spec
// (description, enabled, transient, priority, ignore_budget, surfaces, scope,
// turn_type, on_turn_count, probability, match). No Vue/sync imports.

export interface LoreTurnTypeOption {
  value: 'user' | 'universe' | 'any';
  label: string;
}

export const LORE_TURN_TYPE_OPTIONS: LoreTurnTypeOption[] = [
  { value: 'user', label: 'User turns' },
  { value: 'universe', label: 'Universe turns' },
  { value: 'any', label: 'Any turn' },
];

export const PROBABILITY_ZERO_NOTE =
  'Probability 0 explicitly disables the probability method; it does not fall back to always-on.';

export const RECURSION_ONLY_NOTE =
  'Recursion-only (values above 0) requires keywords and cannot combine with probability (including 0) or an on-turn count.';

export const SURFACES_NOTE =
  'Surfaces restrict which prompt surfaces may place this entry; empty means every surface.';

export const PROBABILITY_PLACEHOLDER = 'Unset';

export const PROBABILITY_HELP =
  'Blank leaves the probability method unset; 0 explicitly disables the probability method (never falls back to always-on).';

export const PRIORITY_HELP =
  'Prompt ordering: lower numbers run earlier (default 1000). Not the same as the entry list Position.';

export const POSITION_HELP =
  'Entry list order in this book (ordered by position, then key). Not prompt ordering; see Priority.';

export const IGNORE_BUDGET_LABEL = 'Ignore lore budget (force into context)';

export const IGNORE_BUDGET_HELP =
  'Hard insert: force this entry into context, exempt from the lore pool, append cap, and lore trimming; still counted in LB/MCW and never silently dropped.';

/** Normalized home labels for read-only display (books from /lorebooks are home=user). */
export function bookHomeLabel(home: unknown): string {
  switch (home) {
    case 'chat':
      return 'Chat (G1)';
    case 'universe':
      return 'Universe (G2)';
    case 'user':
      return 'User (G4)';
    case 'character':
      return 'Character (G5)';
    default:
      return 'User (G4)';
  }
}

// --- Spec accessors ---------------------------------------------------------

export function specRecord(raw: unknown): Record<string, unknown> {
  return isPlainObject(raw) ? raw : {};
}

export function entrySpec(entry: Pick<EntryRecord, 'spec'>): Record<string, unknown> {
  return specRecord(entry.spec);
}

export function specScope(spec: Record<string, unknown>): Record<string, unknown> {
  return isPlainObject(spec.scope) ? spec.scope : {};
}

export function specMatch(spec: Record<string, unknown>): Record<string, unknown> {
  return isPlainObject(spec.match) ? spec.match : {};
}

export function specKeywordBlock(spec: Record<string, unknown>): Record<string, unknown> {
  const keyword = specMatch(spec).keyword;
  return isPlainObject(keyword) ? keyword : {};
}

export function keywordList(raw: unknown): string[] {
  return asArray<unknown>(raw)
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/** Entry keywords from `spec.match.keyword.list`. */
export function specKeywords(spec: Record<string, unknown>): string[] {
  return keywordList(specKeywordBlock(spec).list);
}

/** Parse comma/newline keyword text into unique trimmed keywords. */
export function parseKeywords(text: string): string[] {
  return parseTagList(text, true);
}

export function formatKeywords(raw: unknown): string {
  return formatTagList(keywordList(raw));
}

/** Effective recursion max (`scope.recursion_max`, server default 1). */
export function effectiveRecursionMax(spec: Record<string, unknown>): number {
  const value = specScope(spec).recursion_max;
  return typeof value === 'number' && Number.isFinite(value) ? value : 1;
}

/** Effective recursion-only depth (`scope.recursion_only`, server default 0). */
export function effectiveRecursionOnly(spec: Record<string, unknown>): number {
  const value = specScope(spec).recursion_only;
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export function isExplicitProbabilityZero(spec: Record<string, unknown>): boolean {
  return spec.probability === 0;
}

export function hasProbability(spec: Record<string, unknown>): boolean {
  return spec.probability !== undefined && spec.probability !== null;
}

// --- Numeric inputs ---------------------------------------------------------

/** Optional numeric text input parsing (blank/invalid -> null). */
export function parseOptionalNumber(text: string | undefined | null): number | null {
  const trimmed = (text ?? '').trim();
  if (trimmed.length === 0) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Optional integer text input parsing (blank/non-integer -> null). */
export function parseOptionalInt(text: string | undefined | null): number | null {
  const parsed = parseOptionalNumber(text);
  return parsed !== null && Number.isInteger(parsed) ? parsed : null;
}

export function numberText(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}

// --- Validation -------------------------------------------------------------

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

const LORE_SURFACES = new Set(['user', 'party', 'universe']);
const TURN_TYPES = new Set(['user', 'universe', 'any']);

/**
 * Client-side spec validation mirroring the server lore.Spec rules (UX only;
 * the server stays authoritative). `pathPrefix` names the spec field path.
 */
export function validateLoreSpec(
  spec: Record<string, unknown>,
  pathPrefix = 'spec',
): ValidationIssue[] {
  const at = (suffix: string): string => (pathPrefix ? `${pathPrefix}.${suffix}` : suffix);
  const issues: ValidationIssue[] = [];

  if (typeof spec.description !== 'string' || spec.description.trim().length === 0) {
    issues.push({ path: at('description'), message: 'Description is required' });
  }

  if (hasProbability(spec)) {
    const probability = spec.probability;
    if (!isFiniteNumber(probability) || probability < 0 || probability > 100) {
      issues.push({ path: at('probability'), message: 'Probability must be a number between 0 and 100' });
    }
  }

  if (spec.priority !== undefined && spec.priority !== null && !isInteger(spec.priority)) {
    issues.push({ path: at('priority'), message: 'Priority must be a whole number' });
  }

  if (spec.on_turn_count !== undefined && spec.on_turn_count !== null) {
    if (!isInteger(spec.on_turn_count) || spec.on_turn_count < 0) {
      issues.push({ path: at('on_turn_count'), message: 'On-turn count must be a whole number (0 or more)' });
    }
  }

  if (spec.turn_type !== undefined && spec.turn_type !== null) {
    if (typeof spec.turn_type !== 'string' || !TURN_TYPES.has(spec.turn_type)) {
      issues.push({ path: at('turn_type'), message: 'Turn type must be user, universe, or any' });
    }
  }

  if (spec.surfaces !== undefined && spec.surfaces !== null) {
    if (!Array.isArray(spec.surfaces)) {
      issues.push({ path: at('surfaces'), message: 'Surfaces must be a list of prompt surfaces' });
    } else if (spec.surfaces.some((surface) => typeof surface !== 'string' || !LORE_SURFACES.has(surface))) {
      issues.push({ path: at('surfaces'), message: 'Surfaces must be user, party, or universe' });
    }
  }

  const scope = spec.scope;
  if (scope !== undefined && scope !== null && !isPlainObject(scope)) {
    issues.push({ path: at('scope'), message: 'Scope must be a JSON object' });
  } else if (isPlainObject(scope)) {
    if (scope.recursion_max !== undefined && scope.recursion_max !== null) {
      if (!isInteger(scope.recursion_max) || scope.recursion_max < 0) {
        issues.push({ path: at('scope.recursion_max'), message: 'Recursion max must be a whole number (0 or more)' });
      }
    }
    if (scope.recursion_only !== undefined && scope.recursion_only !== null) {
      if (!isInteger(scope.recursion_only) || scope.recursion_only < 0) {
        issues.push({ path: at('scope.recursion_only'), message: 'Recursion only must be a whole number (0 or more)' });
      }
    }
    if (
      isInteger(scope.recursion_max) &&
      isInteger(scope.recursion_only) &&
      scope.recursion_only > scope.recursion_max
    ) {
      issues.push({
        path: at('scope.recursion_only'),
        message: 'Recursion only cannot exceed recursion max',
      });
    }
  }

  const match = spec.match;
  if (match !== undefined && match !== null && !isPlainObject(match)) {
    issues.push({ path: at('match'), message: 'Match settings must be a JSON object' });
  } else if (isPlainObject(match)) {
    if (match.match_turns !== undefined && match.match_turns !== null) {
      if (!isInteger(match.match_turns) || match.match_turns < 0) {
        issues.push({ path: at('match.match_turns'), message: 'Match turns must be a whole number (0 or more)' });
      }
    }
    if (match.match_token_window !== undefined && match.match_token_window !== null) {
      if (!isInteger(match.match_token_window) || match.match_token_window < 0) {
        issues.push({
          path: at('match.match_token_window'),
          message: 'Match token window must be a whole number (0 or more)',
        });
      }
    }
    if (match.keyword !== undefined && match.keyword !== null) {
      if (!isPlainObject(match.keyword)) {
        issues.push({ path: at('match.keyword'), message: 'Keyword settings must be a JSON object' });
      } else if (match.keyword.list !== undefined && match.keyword.list !== null && !Array.isArray(match.keyword.list)) {
        issues.push({ path: at('match.keyword.list'), message: 'Keywords must be a list' });
      }
    }
  }

  const recursionOnly = effectiveRecursionOnly(spec);
  if (recursionOnly > 0) {
    if (specKeywords(spec).length === 0) {
      issues.push({
        path: at('match.keyword.list'),
        message: 'Recursion-only entries require at least one keyword',
      });
    }
    if (hasProbability(spec)) {
      issues.push({
        path: at('probability'),
        message: 'Recursion-only entries cannot combine with probability (including 0)',
      });
    }
    if (isFiniteNumber(spec.on_turn_count) && spec.on_turn_count > 0) {
      issues.push({
        path: at('on_turn_count'),
        message: 'Recursion-only entries cannot combine with an on-turn count',
      });
    }
  }

  return issues;
}

/** Validate an editable entry draft `{ key, position?, spec }`. */
export function validateLoreEntryDraft(value: Record<string, unknown>): ValidationIssue[] {  const issues: ValidationIssue[] = [];
  if (typeof value.key !== 'string' || value.key.trim().length === 0) {
    issues.push({ path: 'key', message: 'Entry key is required' });
  }
  if (value.position !== undefined && value.position !== null) {
    if (!isInteger(value.position) || value.position < 0) {
      issues.push({ path: 'position', message: 'Position must be a whole number (0 or more)' });
    }
  }
  if (!isPlainObject(value.spec)) {
    issues.push({ path: 'spec', message: 'Entry spec must be a JSON object' });
    return issues;
  }
  issues.push(...validateLoreSpec(value.spec, 'spec'));
  return issues;
}

const CHARACTER_SCOPE_KEYS = new Set([
  'chat',
  'instructions',
  'active_party',
  'lorebooks',
  'recursion_max',
  'recursion_only',
]);

/**
 * Client validation for a character.Entry block (description/notes): content
 * may be empty; trigger fields mirror lore.Normalize through the flat shape.
 */
export function validateCharacterEntry(
  entry: Record<string, unknown>,
  pathPrefix: string,
): ValidationIssue[] {
  const at = (suffix: string): string => `${pathPrefix}.${suffix}`;
  const issues: ValidationIssue[] = [];

  if (hasProbability(entry)) {
    const probability = entry.probability;
    if (!isFiniteNumber(probability) || probability < 0 || probability > 100) {
      issues.push({ path: at('probability'), message: 'Probability must be a number between 0 and 100' });
    }
  }
  if (entry.priority !== undefined && entry.priority !== null && !isInteger(entry.priority)) {
    issues.push({ path: at('priority'), message: 'Priority must be a whole number' });
  }
  if (entry.on_turn_count !== undefined && entry.on_turn_count !== null) {
    if (!isInteger(entry.on_turn_count) || entry.on_turn_count < 0) {
      issues.push({ path: at('on_turn_count'), message: 'On-turn count must be a whole number (0 or more)' });
    }
  }
  if (entry.turn_type !== undefined && entry.turn_type !== null) {
    if (typeof entry.turn_type !== 'string' || !TURN_TYPES.has(entry.turn_type)) {
      issues.push({ path: at('turn_type'), message: 'Turn type must be user, universe, or any' });
    }
  }
  for (const field of ['match_turns', 'match_token_window'] as const) {
    const raw = entry[field];
    if (raw === undefined || raw === null) continue;
    if (!isInteger(raw) || raw < 0) {
      issues.push({ path: at(field), message: `${field === 'match_turns' ? 'Match turns' : 'Match token window'} must be a whole number (0 or more)` });
    }
  }

  const scope = entry.scope;
  let recursionOnly = 0;
  if (scope !== undefined && scope !== null) {
    if (!isPlainObject(scope)) {
      issues.push({ path: at('scope'), message: 'Scope must be a JSON object' });
    } else {
      for (const key of Object.keys(scope)) {
        if (!CHARACTER_SCOPE_KEYS.has(key)) {
          issues.push({ path: at('scope'), message: `Unknown scope field "${key}"` });
        }
      }
      if (scope.recursion_max !== undefined && scope.recursion_max !== null) {
        if (!isInteger(scope.recursion_max) || scope.recursion_max < 0) {
          issues.push({ path: at('scope'), message: 'Recursion max must be a whole number (0 or more)' });
        }
      }
      if (scope.recursion_only !== undefined && scope.recursion_only !== null) {
        if (!isInteger(scope.recursion_only) || scope.recursion_only < 0) {
          issues.push({ path: at('scope'), message: 'Recursion only must be a whole number (0 or more)' });
        } else {
          recursionOnly = scope.recursion_only;
        }
      }
      if (isInteger(scope.recursion_max) && isInteger(scope.recursion_only) && scope.recursion_only > scope.recursion_max) {
        issues.push({ path: at('scope'), message: 'Recursion only cannot exceed recursion max' });
      }
    }
  }
  if (recursionOnly > 0) {
    if (keywordList(entry.keywords).length === 0) {
      issues.push({ path: at('keywords'), message: 'Recursion-only entries require at least one keyword' });
    }
    if (hasProbability(entry)) {
      issues.push({ path: at('probability'), message: 'Recursion-only entries cannot combine with probability (including 0)' });
    }
    if (isFiniteNumber(entry.on_turn_count) && entry.on_turn_count > 0) {
      issues.push({ path: at('on_turn_count'), message: 'Recursion-only entries cannot combine with an on-turn count' });
    }
  }
  return issues;
}

/** True when a spec configures the score-match (BM25) fallback block. */
export function hasScoreMatchConfig(spec: Record<string, unknown>): boolean {
  const match = specMatch(spec);
  if (!('score_match' in match)) return false;
  const block = match.score_match;
  return isPlainObject(block) && Object.keys(block).length > 0;
}

/** Effective prompt priority (server default 1000; lower runs earlier). */
export function priorityValue(spec: Record<string, unknown>): number {
  const raw = spec.priority;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : 1000;
}

/** Next deterministic entry list position after the current book entries. */
export function nextEntryPosition(
  entries: readonly { position?: unknown }[],
): number {
  let max = -1;
  for (const entry of entries) {
    const pos = entry.position;
    if (typeof pos === 'number' && Number.isInteger(pos) && pos >= 0 && pos > max) {
      max = pos;
    }
  }
  return max >= 0 ? max + 1 : entries.length;
}

/** Live entry heading: key when present, else New entry / Untitled entry. */
export function entryHeading(value: Record<string, unknown>, isNew = false): string {
  const key = value.key;
  if (typeof key === 'string' && key.trim().length > 0) return key.trim();
  return isNew ? 'New entry' : 'Untitled entry';
}

export function entryTitle(value: Record<string, unknown>): string {
  return entryHeading(value, false);
}

/** One-line condition summary for list rows and editor headers. */
export function conditionSummary(spec: Record<string, unknown>): string {
  if (spec.enabled === false) return 'Disabled';
  const parts: string[] = [];
  const recursionOnly = effectiveRecursionOnly(spec);
  if (recursionOnly > 0) parts.push(`Recursion-only ${recursionOnly}`);
  const turnCount = spec.on_turn_count;
  if (isFiniteNumber(turnCount) && turnCount > 0) parts.push(`Cadence ${turnCount}`);
  const keywords = specKeywords(spec);
  if (keywords.length > 0) {
    const preview = keywords.slice(0, 3).join(', ');
    parts.push(keywords.length > 3 ? `${preview} +${keywords.length - 3}` : preview);
  }
  if (isFiniteNumber(spec.probability)) {
    parts.push(spec.probability === 0 ? 'Probability 0 (off)' : `Probability ${spec.probability}%`);
  }
  if (parts.length === 0) return 'Always-on';
  return parts.join(' / ');
}

export function surfacesSummary(raw: unknown): string {
  const surfaces = asArray<unknown>(raw).filter((entry): entry is string => typeof entry === 'string');
  if (surfaces.length === 0) return 'All surfaces';
  return surfaces.join(', ');
}

export function isEntryConflictError(error: { status?: number; code?: string } | null | undefined): boolean {
  if (!error) return false;
  return error.status === 409 || error.code === 'conflict';
}

/** Default lore.Spec object for a new entry (server-consistent defaults). */
export function createDefaultLoreSpec(): Record<string, unknown> {
  return {
    enabled: true,
    description: '',
    transient: false,
    priority: 1000,
    ignore_budget: false,
    surfaces: [],
    scope: {
      chat: true,
      instructions: false,
      active_party: true,
      lorebooks: false,
      recursion_max: 1,
      recursion_only: 0,
    },
    turn_type: 'user',
    match: {
      match_turns: 4,
      match_token_window: 2000,
      keyword: { list: [], fuzzy: true },
    },
  };
}
