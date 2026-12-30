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

/** Shipped rules whose match the AI writes because an instruction asks for it. */
export const COT_RULE_ID = 'preplan_summary';
/** The shipped promptbook entries that ask for a tag, by the rule that takes it out. */
export const TRIGGER_ENTRIES: Readonly<Record<string, { id: string; label: string; tag: string }>> = {
  image_tag: { id: 'image_trigger', label: 'Image trigger', tag: 'image' },
  music_tag: { id: 'music_trigger', label: 'Music trigger', tag: 'music' },
};

/** Request-side message targets (server regex schema). */
export const REQUEST_TARGET_OPTIONS: readonly string[] = [
  'user_message',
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

/** Where a rule applies, for people; files and the server keep the names. A
 * request target means the whole prompt of that call, not one message in it. */
const TARGET_LABELS: Readonly<Record<string, string>> = {
  user_message: 'Main reply: prompt to the AI',
  party_generation_request: 'Party replies and reactions: prompt to the AI',
  to_user_response: 'Main reply, as the AI writes it',
  to_party_response: 'Party reply, as the AI writes it',
  to_party_generation: 'Reaction to the party, as the AI writes it',
  shown_user_message: 'Your message, as shown',
  shown_reply: 'Main reply or reaction, as shown',
  shown_party_reply: 'Party reply, as shown',
};

export function targetLabel(target: string): string {
  return TARGET_LABELS[target] ?? target;
}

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

/** The messages that can be a character's own: its words, and the answer to them. */
export const OWN_TARGETS: Readonly<Record<RegexSection, readonly string[]>> = {
  request: ['party_generation_request'],
  response: ['to_party_response', 'to_party_generation'],
  display: ['shown_party_reply', 'shown_reply', 'shown_user_message'],
};

/** Which messages a character's rule reads: its own, or everyone's. */
export function ruleScopePatch(section: RegexSection, targets: readonly string[], general: boolean): Partial<Rule> {
  if (general) return { scope: 'general' };
  const own = targets.filter((target) => OWN_TARGETS[section].includes(target));
  return { scope: undefined, targets: own.length > 0 ? own : [OWN_TARGETS[section][0]!] } as Partial<Rule>;
}

const KNOWN_TARGETS = new Set(Object.values(TARGET_OPTIONS).flat());

/** Names no message any more. Cards and files may still list it: it is kept as
 * written and not shown, and the server accepts it. */
const RETIRED_TARGET = 'party_message';
const isRetired = (target: unknown): boolean => typeof target === 'string' && target.trim() === RETIRED_TARGET;

/** The targets of a rule that name a message. */
export function ruleTargets(rule: Rule): string[] {
  const targets: unknown = rule.targets;
  if (!Array.isArray(targets)) return [];
  return targets.filter((target): target is string => typeof target === 'string' && !isRetired(target));
}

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
            .filter((target) => allowedTargets.includes(target) || (section === 'request' && isRetired(target))),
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
  }
  if (typeof source.capture_once === 'boolean') out.capture_once = source.capture_once;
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
  character = false,
): Rule {
  const defaultTarget = (character ? OWN_TARGETS : TARGET_OPTIONS)[section][0] as string;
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

/** The rules with a patch laid over one of them; a patched `undefined` removes the field. */
export function updateRuleAt(rules: readonly Rule[], index: number, patch: Partial<Rule>): Rule[] {
  return rules.map((rule, current) => {
    if (current !== index) return rule;
    const next = { ...rule } as Record<string, unknown>;
    for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
      if (value === undefined) delete next[key];
      else next[key] = cloneValue(value);
    }
    return next as unknown as Rule;
  });
}

/** The rules with a "copy" directly behind the original, under an id of its own. */
export function duplicateRuleAt(
  rules: readonly Rule[],
  index: number,
  newId: string = newRuleId(),
): Rule[] {
  const original = rules[index];
  if (!original) return [...rules];
  const copy: Rule = {
    ...cloneValue(original),
    id: newId,
    name: `${original.name || 'Untitled rule'} copy`,
  };
  return [...rules.slice(0, index + 1), copy, ...rules.slice(index + 1)];
}

/** Whether a chat can switch the rule off: that goes by the id written in the rule. */
export function hasOwnRuleId(id: unknown): id is string {
  return typeof id === 'string' && id.trim().length > 0 && !id.trim().startsWith('legacy:');
}

/** "4 rules, 1 off". */
export function ruleSetSummary(set: RegexRuleSet): string {
  const rules = REGEX_SECTIONS.flatMap((section) => set[section]);
  if (rules.length === 0) return 'No rules';
  const off = rules.filter((rule) => rule.enabled === false).length;
  return `${rules.length} ${rules.length === 1 ? 'rule' : 'rules'}${off > 0 ? `, ${off} off` : ''}`;
}

// --- Rules of a card (`data.regex`) ------------------------------------------

/** The card's rules exactly as written; null when they are not lists of rules. */
export function cardRuleSet(raw: unknown): RegexRuleSet | null {
  if (raw === undefined || raw === null) return emptyRuleSet();
  if (!isRecord(raw)) return null;
  const set = emptyRuleSet();
  for (const section of REGEX_SECTIONS) {
    const rules = raw[section];
    if (rules === undefined || rules === null) continue;
    if (!Array.isArray(rules) || !rules.every(isRecord)) return null;
    set[section] = rules as unknown as Rule[];
  }
  return set;
}

/** The card's `regex` with one list replaced; everything else stays as written. */
export function withCardRules(raw: unknown, section: RegexSection, rules: Rule[]): unknown {
  const next: Record<string, unknown> = { ...(isRecord(raw) ? raw : {}), [section]: rules };
  if (rules.length === 0) delete next[section];
  return Object.keys(next).length > 0 ? next : undefined;
}

function ruleSearchHaystack(rule: Rule): string {
  const parts: string[] = [];
  for (const key of ['name', 'find', 'replace', 'note', 'flags'] as const) {
    const value = rule[key];
    if (typeof value === 'string' && value.length > 0) parts.push(value);
  }
  if (Array.isArray(rule.targets)) {
    for (const target of rule.targets) {
      if (typeof target === 'string' && target.length > 0) parts.push(target, targetLabel(target));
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
    // Go takes flags at the start of a pattern, (?s), which JavaScript does not.
    const inline = /^\(\?([imsU]+)\)/.exec(pattern);
    const jsPattern = pattern.slice(inline?.[0].length ?? 0).replace(/\(\?P</g, '(?<');
    const jsFlags = [...new Set((flags + (inline?.[1] ?? '')).replace(/U/g, '').split(''))].join('');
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
 * Errors have `severity: 'error'`/`blocking: true` and block Save; a missing
 * name, regex compile failures and unknown flags stay warnings (server compiles
 * authoritatively), and so does everything in a rule that is switched off, which
 * the server does not check. Mirrors server/mock shape rules where they are explicit.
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
      ): void =>
        pushIssue(section, ruleIndex, ruleId, field, rule.enabled === false ? 'warning' : 'error', message);
      const warning = (
        field: RegexValidationField,
        message: string,
      ): void => pushIssue(section, ruleIndex, ruleId, field, 'warning', message);

      if (typeof rule.name !== 'string' || rule.name.trim().length === 0) {
        warning('name', 'This rule has no name');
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

      const allTargets: unknown[] = Array.isArray(rule.targets) ? rule.targets : [];
      const rawTargets = allTargets.filter((target) => !isRetired(target));
      const targetStrings = rawTargets.filter(
        (target): target is string => typeof target === 'string',
      );
      const trimmedTargets = targetStrings.map((target) => target.trim());
      if (rawTargets.length === 0 && allTargets.length > 0) {
        warning('targets', 'This rule never runs: choose where it applies');
      } else if (rawTargets.length === 0) {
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
        } else if (olderThan !== -1) {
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
