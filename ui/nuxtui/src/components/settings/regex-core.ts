// Pure helpers for Settings > Regex (whole-set editing over the wire Rule /
// RuleSet schema). No Vue/Pinia/UI imports so Node tests exercise every branch
// directly. Server validation is authoritative; client validation mirrors the
// blocking shape rules and keeps regex-compile/flag checks warning-only.
import type { Rule, RuleSet, RuleSetStrict, RuleStrict } from '@/contracts/wire.generated';
import { cloneValue, getByPath, isRecord } from '@/stores/helpers';
import { errorMessage } from '@/shared/errors';

export type RegexSection = 'request' | 'response' | 'display';

export interface RegexRuleSet {
  request: Rule[];
  response: Rule[];
  display: Rule[];
}

/** Shared drafts key kind/id for the whole profile regex rule set. */
export const PROFILE_REGEX_DRAFT_KIND = 'profile_regex';
export const PROFILE_REGEX_DRAFT_ID = 'profile';

export const REGEX_SECTIONS: readonly RegexSection[] = ['request', 'response', 'display'];

/** Request-side message targets (server regex schema). */
export const REQUEST_TARGET_OPTIONS: readonly string[] = [
  'user_message',
  'party_message',
  'party_generation_request',
];

/** Response-side message targets (server regex schema). */
export const RESPONSE_TARGET_OPTIONS: readonly string[] = [
  'to_user_response',
  'to_party_response',
  'to_party_generation',
];

/** Display targets: the message about to be shown. */
export const DISPLAY_TARGET_OPTIONS: readonly string[] = [
  'shown_user_message',
  'shown_reply',
  'shown_party_reply',
];

export const TARGET_OPTIONS: Readonly<Record<RegexSection, readonly string[]>> = {
  request: REQUEST_TARGET_OPTIONS,
  response: RESPONSE_TARGET_OPTIONS,
  display: DISPLAY_TARGET_OPTIONS,
};

/** Request-side block groups (boolean rule fields). */
export const REQUEST_BLOCK_GROUPS: readonly string[] = [
  'instruction',
  'lore',
  'scenario',
  'history',
];

export const REGEX_FLAG_CHARS = 'imsU';

/** Virtualize the rule list above this many filtered rows. */
export const REGEX_VIRTUALIZE_ABOVE = 50;
/** Estimated/fallback virtual row height in pixels. */
export const REGEX_VIRTUAL_ROW_HEIGHT = 64;

const KNOWN_TARGETS = new Set(Object.values(TARGET_OPTIONS).flat());

export type RegexRuleSort = 'order' | 'name';

export type RegexValidationField =
  | 'name'
  | 'find'
  | 'targets'
  | 'flags'
  | 'pattern'
  | 'block_groups'
  | 'older_than'
  | 'boundary_begin'
  | 'boundary_end';

export type RegexValidationSeverity = 'error' | 'warning';

export interface RegexValidationIssue {
  section: RegexSection;
  ruleIndex: number;
  ruleId: string;
  field: RegexValidationField;
  message: string;
  severity: RegexValidationSeverity;
  /** True for errors; warnings never block saving. */
  blocking: boolean;
}

/** Empty canonical set (fresh arrays for consumers that may append). */
export function emptyRuleSet(): RegexRuleSet {
  return { request: [], response: [], display: [] };
}

function normalizeRule(rule: unknown, section: RegexSection, index: number): Rule {
  const source: Record<string, unknown> = isRecord(rule)
    ? (cloneValue(rule) as Record<string, unknown>)
    : {};
  const existingId =
    typeof source.id === 'string' && source.id.trim().length > 0 ? source.id : null;
  return {
    ...source,
    id: existingId ?? `legacy:${section}:${index}`,
    name: typeof source.name === 'string' ? source.name : '',
    find: typeof source.find === 'string' ? source.find : '',
    replace: typeof source.replace === 'string' ? source.replace : '',
  } as Rule;
}

/** Normalize a wire RuleSet into two keyed arrays (stable ids added when absent). */
export function normalizeRuleSet(
  raw: RuleSet | RegexRuleSet | null | undefined,
): RegexRuleSet {
  const source: Record<string, unknown> = isRecord(raw) ? raw : {};
  const request = Array.isArray(source.request) ? source.request : [];
  const response = Array.isArray(source.response) ? source.response : [];
  const display = Array.isArray(source.display) ? source.display : [];
  return {
    request: request.map((rule, index) => normalizeRule(rule, 'request', index)),
    response: response.map((rule, index) => normalizeRule(rule, 'response', index)),
    display: display.map((rule, index) => normalizeRule(rule, 'display', index)),
  };
}

/** Keep only server rule fields relevant to one side (strict payload) for PUT. */
export function toRulePayload(section: RegexSection, rule: Rule): RuleStrict {
  const source: Record<string, unknown> = isRecord(rule) ? rule : {};
  const allowedTargets = TARGET_OPTIONS[section];
  const out: Record<string, unknown> = {
    name: typeof source.name === 'string' ? source.name : '',
    find: typeof source.find === 'string' ? source.find : '',
    replace: typeof source.replace === 'string' ? source.replace : '',
  };
  if (typeof source.id === 'string' && source.id.length > 0) out.id = source.id;
  if (typeof source.flags === 'string' && source.flags.length > 0) out.flags = source.flags;
  if (typeof source.note === 'string' && source.note.length > 0) out.note = source.note;
  if (typeof source.enabled === 'boolean') out.enabled = source.enabled;
  else if (source.enabled === null) out.enabled = null;

  const targets = Array.isArray(source.targets)
    ? Array.from(
        new Set(
          source.targets
            .filter((target): target is string => typeof target === 'string')
            .map((target) => target.trim())
            .filter((target) => target.length > 0 && allowedTargets.includes(target)),
        ),
      )
    : [];
  // Always emit targets (server requires at least one for enabled rules).
  out.targets = targets;

  if (section === 'request') {
    for (const group of REQUEST_BLOCK_GROUPS) {
      if (source[group] === true) out[group] = true;
    }
    if (typeof source.older_than === 'number' && Number.isInteger(source.older_than)) {
      out.older_than = source.older_than;
    }
  } else if (section === 'response') {
    for (const field of ['boundary_begin', 'boundary_end', 'command'] as const) {
      const value = source[field];
      if (typeof value === 'string' && value.length > 0) out[field] = value;
    }
    if (typeof source.capture_once === 'boolean') out.capture_once = source.capture_once;
  }
  return out as unknown as RuleStrict;
}

/** Wire-safe strict RuleSet payload: side-filtered fields, required strings. */
export function toRuleSetPayload(
  rules: RegexRuleSet | RuleSet | null | undefined,
): RuleSetStrict {
  const set = normalizeRuleSet(rules);
  return {
    request: set.request.map((rule) => toRulePayload('request', rule)),
    response: set.response.map((rule) => toRulePayload('response', rule)),
    display: set.display.map((rule) => toRulePayload('display', rule)),
  };
}

/** Resolve a conflict `current` payload (`{rules, revision}` or `{values, revision}`). */
export function rulesFromConflictCurrent(
  current: unknown,
): { rules: RuleSet; revision: number } | null {
  if (!isRecord(current)) return null;
  const revision = current.revision;
  if (typeof revision !== 'number' || !Number.isInteger(revision)) return null;
  let raw: unknown;
  if ('rules' in current) {
    raw = current.rules;
  } else if ('values' in current && isRecord(current.values)) {
    raw = getByPath(current.values, 'prompting.regex');
  } else if (REGEX_SECTIONS.some((section) => section in current)) {
    raw = current;
  }
  if (!isRecord(raw)) return null;
  return { rules: raw as RuleSet, revision };
}

/** Determine the side a target list belongs to (null when mixed/empty). */
export function targetsSide(targets: readonly string[]): RegexSection | 'mixed' | null {
  const sides = REGEX_SECTIONS.filter((section) =>
    targets.some((target) => TARGET_OPTIONS[section].includes(target)),
  );
  if (sides.length > 1) return 'mixed';
  return sides[0] ?? null;
}

/** Generate a client-side rule id: `rule-<time36>-<rand>`. */
export function newRuleId(
  now: number = Date.now(),
  random: number = Math.random(),
): string {
  const rand = random.toString(36).slice(2, 8) || '0';
  return `rule-${Math.trunc(now).toString(36)}-${rand}`;
}

/** Default rule appended by Add rule for a section (same-side target). */
export function createDefaultRule(
  section: RegexSection,
  id: string = newRuleId(),
): Rule {
  const defaultTarget = TARGET_OPTIONS[section][0] as string;
  const rule: Rule = {
    id,
    name: `New ${section} rule`,
    find: '',
    replace: '',
    enabled: true,
    targets: [defaultTarget],
  };
  if (section === 'request') rule.instruction = true;
  return rule;
}

export function findRuleIndex(
  set: RegexRuleSet,
  section: RegexSection,
  ruleId: string,
): number {
  return set[section].findIndex((rule) => rule.id === ruleId);
}

/** A copy of the set with one section replaced. */
function withSection(set: RegexRuleSet, section: RegexSection, rules: Rule[]): RegexRuleSet {
  const next = {
    request: [...set.request],
    response: [...set.response],
    display: [...set.display],
  };
  next[section] = rules;
  return next;
}

export function addRuleToSet(
  set: RegexRuleSet,
  section: RegexSection,
  rule: Rule,
): RegexRuleSet {
  const nextRule = cloneValue(rule);
  return withSection(set, section, [...set[section], nextRule]);
}

export function updateRuleInSet(
  set: RegexRuleSet,
  section: RegexSection,
  ruleId: string,
  patch: Partial<Rule>,
): RegexRuleSet {
  const list = set[section].map((rule) => {
    if (rule.id !== ruleId) return rule;
    const next = { ...cloneValue(rule) } as Record<string, unknown>;
    for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
      if (value === undefined) delete next[key];
      else next[key] = cloneValue(value);
    }
    next.id = rule.id;
    return next as unknown as Rule;
  });
  return withSection(set, section, list);
}

export function removeRuleFromSet(
  set: RegexRuleSet,
  section: RegexSection,
  ruleId: string,
): RegexRuleSet {
  return withSection(
    set,
    section,
    set[section].filter((rule) => rule.id !== ruleId),
  );
}

/** Duplicate a rule directly after the original with a new id and "copy" name. */
export function duplicateRuleInSet(
  set: RegexRuleSet,
  section: RegexSection,
  ruleId: string,
  newId: string = newRuleId(),
): RegexRuleSet | null {
  const list = set[section];
  const index = findRuleIndex(set, section, ruleId);
  if (index < 0) return null;
  const original = list[index] as Rule;
  const baseName =
    typeof original.name === 'string' && original.name.length > 0
      ? original.name
      : 'Untitled rule';
  const copy: Rule = {
    ...cloneValue(original),
    id: newId,
    name: `${baseName} copy`,
  };
  const next = [...list.slice(0, index + 1), copy, ...list.slice(index + 1)];
  return withSection(set, section, next);
}

function ruleSearchHaystack(rule: Rule): string {
  const parts: string[] = [];
  for (const key of ['name', 'find', 'replace', 'note', 'flags'] as const) {
    const value = rule[key];
    if (typeof value === 'string' && value.length > 0) parts.push(value);
  }
  if (Array.isArray(rule.targets)) {
    for (const target of rule.targets) {
      if (typeof target === 'string' && target.length > 0) parts.push(target);
    }
  }
  return parts.join('\n').toLowerCase();
}

/** True when every whitespace-separated query token matches the rule text. */
export function regexRuleMatches(rule: Rule, query: string): boolean {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);
  if (tokens.length === 0) return true;
  const haystack = ruleSearchHaystack(rule);
  return tokens.every((token) => haystack.includes(token));
}

export function filterRegexRules(rules: readonly Rule[], query: string): Rule[] {
  return rules.filter((rule) => regexRuleMatches(rule, query));
}

/** Sort regex rules by draft order (unchanged) or case-insensitive name. */
export function sortRegexRules(
  rules: readonly Rule[],
  mode: RegexRuleSort,
): Rule[] {
  if (mode !== 'name') return [...rules];
  return [...rules].sort((a, b) => {
    const aLabel = a.name || a.id || '';
    const bLabel = b.name || b.id || '';
    return aLabel.localeCompare(bLabel, undefined, { sensitivity: 'base' });
  });
}

/** Compact preview: `/find/flags`, optional `-> replace`, optional `- note`. */
export function regexRulePreview(rule: Rule): string {
  const find = typeof rule.find === 'string' ? rule.find : '';
  const flags = typeof rule.flags === 'string' ? rule.flags : '';
  let preview = `/${find}/${flags}`;
  const replace = typeof rule.replace === 'string' ? rule.replace.trim() : '';
  if (replace.length > 0) preview += ` -> ${replace}`;
  const note = typeof rule.note === 'string' ? rule.note.trim() : '';
  if (note.length > 0) preview += ` - ${note}`;
  return preview;
}

/** Compile a pattern with JS-supported flags; returns a message or null (warning only). */
export function regexPatternError(pattern: string, flags = ''): string | null {
  try {
    const jsPattern = pattern.replace(/\(\?P</g, '(?<');
    const jsFlags = [...new Set(flags.replace(/U/g, '').split(''))].join('');
    new RegExp(jsPattern, jsFlags);
    return null;
  } catch (err) {
    return errorMessage(err, 'Invalid regular expression');
  }
}

function blockGroupsOf(rule: Rule): string[] {
  const source = rule as Record<string, unknown>;
  return REQUEST_BLOCK_GROUPS.filter((group) => source[group] === true);
}

/**
 * Validate the whole draft set, returning per-section/rule-index issues.
 * Errors have `severity: 'error'`/`blocking: true` and block Save; regex
 * compile failures and unknown flags stay warnings (server compiles
 * authoritatively). Mirrors server/mock shape rules where they are explicit.
 */
export function validateRegexDraft(
  rules: RegexRuleSet | RuleSet | null | undefined,
): RegexValidationIssue[] {
  const set = normalizeRuleSet(rules);
  const issues: RegexValidationIssue[] = [];
  const pushIssue = (
    section: RegexSection,
    ruleIndex: number,
    ruleId: string,
    field: RegexValidationField,
    severity: RegexValidationSeverity,
    message: string,
  ): void => {
    issues.push({
      section,
      ruleIndex,
      ruleId,
      field,
      message,
      severity,
      blocking: severity === 'error',
    });
  };

  for (const section of REGEX_SECTIONS) {
    const list = set[section];
    list.forEach((rule, ruleIndex) => {
      const ruleId = typeof rule.id === 'string' ? rule.id : '';
      const error = (
        field: RegexValidationField,
        message: string,
      ): void => pushIssue(section, ruleIndex, ruleId, field, 'error', message);
      const warning = (
        field: RegexValidationField,
        message: string,
      ): void => pushIssue(section, ruleIndex, ruleId, field, 'warning', message);

      if (typeof rule.name !== 'string' || rule.name.trim().length === 0) {
        error('name', 'Rule name is required');
      }

      const find = typeof rule.find === 'string' ? rule.find : '';
      const flags = typeof rule.flags === 'string' ? rule.flags : '';
      if (find.trim().length === 0) {
        error('find', 'Find pattern is required');
      } else {
        const patternError = regexPatternError(find, flags);
        if (patternError) {
          warning('pattern', `Pattern does not compile client-side: ${patternError}`);
        }
      }

      const rawTargets = Array.isArray(rule.targets) ? rule.targets : [];
      const targetStrings = rawTargets.filter(
        (target): target is string => typeof target === 'string',
      );
      const trimmedTargets = targetStrings.map((target) => target.trim());
      if (rawTargets.length === 0) {
        error('targets', 'At least one target is required');
      } else {
        const unknown =
          targetStrings.length !== rawTargets.length ||
          trimmedTargets.some((target) => !KNOWN_TARGETS.has(target));
        if (unknown) error('targets', 'Targets must be known request, response or display targets');
        const known = trimmedTargets.filter((target) => KNOWN_TARGETS.has(target));
        const side = targetsSide(known);
        if (side === 'mixed') {
          error(
            'targets',
            'Targets must belong to one side only (request, response or display)',
          );
        } else if (side && side !== section) {
          error(
            'targets',
            `Targets belong to the ${side} side, but the rule section is ${section}`,
          );
        }
      }

      if (flags.length > 0) {
        const invalid = [...flags].filter((char) => !REGEX_FLAG_CHARS.includes(char));
        if (invalid.length > 0) {
          warning('flags', `Unknown regex flags: ${invalid.join(', ')}`);
        }
      }

      const groups = blockGroupsOf(rule);
      if (section === 'request') {
        if (groups.length === 0) error('block_groups', 'Choose at least one block group');
        if (
          typeof rule.boundary_begin === 'string' &&
          rule.boundary_begin.trim().length > 0
        ) {
          error('boundary_begin', 'Boundaries are response-only');
        }
        if (
          typeof rule.boundary_end === 'string' &&
          rule.boundary_end.trim().length > 0
        ) {
          error('boundary_end', 'Boundaries are response-only');
        }
      } else if (groups.length > 0) {
        error('block_groups', 'Block groups are request-only');
      }

      const olderThan = (rule as Record<string, unknown>).older_than;
      if (olderThan !== undefined && olderThan !== null) {
        if (
          typeof olderThan !== 'number' ||
          !Number.isInteger(olderThan) ||
          olderThan < -1
        ) {
          error('older_than', 'older_than must be -1 or greater');
        } else if (section === 'request') {
          if (olderThan !== -1 && rule.history !== true) {
            error('older_than', 'older_than requires the history group');
          }
        } else {
          error('older_than', 'older_than requires the history group');
        }
      }
    });
  }
  return issues;
}

/** Blocking errors only (warnings are advisory). */
export function regexValidationErrors(
  issues: readonly RegexValidationIssue[],
): RegexValidationIssue[] {
  return issues.filter((issue) => issue.blocking);
}
