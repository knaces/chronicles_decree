// Regex rules as a file of their own, in the bundle shape every export has:
// `{format, version, kind: 'regex', items: [ruleSet]}`. Reading one only plans
// the change; the owner of the rules checks and saves them like typed ones.
import { BUNDLE_FORMAT, BUNDLE_VERSION } from '@/components/library/import/import-helpers';
import type { Rule } from '@/contracts/wire.generated';
import { isRecord } from '@/shared/json';
import { OWN_TARGETS, REGEX_SECTIONS, cardRuleSet, emptyRuleSet, hasOwnRuleId, newRuleId, toRulePayload } from './regex-core';
import type { RegexRuleSet, RegexSection } from './regex-core';

export const REGEX_FILE_NAME = 'regex-rules.json';
const KIND = 'regex';

/** All rules of the list, saved or not. An id the app only made up for itself stays out. */
export function regexFile(set: RegexRuleSet): unknown {
  const rules = emptyRuleSet();
  for (const section of REGEX_SECTIONS) {
    rules[section] = set[section].map((rule) => {
      const { id, ...rest } = rule;
      return hasOwnRuleId(id) ? { id, ...rest } : (rest as Rule);
    });
  }
  return { format: BUNDLE_FORMAT, version: BUNDLE_VERSION, kind: KIND, items: [rules] };
}

export function parseRegexFile(text: string): { rules: RegexRuleSet; error: null } | { rules: null; error: string } {
  const fail = (error: string) => ({ rules: null, error });
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail('This file is not valid JSON.');
  }
  if (!isRecord(raw) || raw.format !== BUNDLE_FORMAT || raw.kind !== KIND || !Array.isArray(raw.items)) {
    return fail('This file holds no regex rules. Choose one that Export made here.');
  }
  if (raw.version !== BUNDLE_VERSION) return fail('This file was made by another version of the app.');
  const rules = emptyRuleSet();
  for (const item of raw.items) {
    const set = cardRuleSet(item);
    if (!set) return fail('The rules in this file cannot be read.');
    for (const section of REGEX_SECTIONS) rules[section].push(...set[section]);
  }
  if (REGEX_SECTIONS.every((section) => rules[section].length === 0)) return fail('This file has no rules in it.');
  return { rules, error: null };
}

/** The rule as its new owner takes it: only a character's rules say whose messages they read. */
function adopted(section: RegexSection, rule: Rule, character: boolean): Rule {
  const next = toRulePayload(section, rule) as Rule;
  if (!hasOwnRuleId(next.id)) next.id = newRuleId();
  if (!character) return next;
  const beyondOwn = (next.targets ?? []).some((target) => !OWN_TARGETS[section].includes(target));
  if (rule.scope === 'general' || beyondOwn) next.scope = 'general';
  return next;
}

export interface RegexImport {
  rules: RegexRuleSet;
  added: number;
  /** Names of rules here that the file has in another form. */
  replaced: string[];
  /** Rules that are here already, exactly so. */
  same: number;
}

const content = (section: RegexSection, rule: Rule, character: boolean): string => {
  const plain = adopted(section, rule, character) as Record<string, unknown>;
  return JSON.stringify(Object.keys(plain).sort().map((key) => [key, plain[key]]));
};

/** The rules with those of a file: one with the id of a rule here takes its place, others go to the end. */
export function planRegexImport(current: RegexRuleSet, file: RegexRuleSet, character = false): RegexImport {
  const plan: RegexImport = { rules: emptyRuleSet(), added: 0, replaced: [], same: 0 };
  for (const section of REGEX_SECTIONS) {
    const rules = [...current[section]];
    for (const rule of file[section]) {
      const next = adopted(section, rule, character);
      const at = rules.findIndex((held) => held.id === next.id);
      const held = rules[at];
      if (!held) {
        rules.push(next);
        plan.added++;
      } else if (content(section, held, character) === content(section, next, character)) {
        plan.same++;
      } else {
        rules[at] = next;
        plan.replaced.push(held.name?.trim() || 'Untitled rule');
      }
    }
    plan.rules[section] = rules;
  }
  return plan;
}

/** "2 rules added, 1 replaced, 3 already here". */
export function regexImportSummary(plan: RegexImport): string {
  const parts = [
    plan.added > 0 && `${plan.added} ${plan.added === 1 ? 'rule' : 'rules'} added`,
    plan.replaced.length > 0 && `${plan.replaced.length} replaced`,
    plan.same > 0 && `${plan.same} already here`,
  ];
  return parts.filter(Boolean).join(', ');
}
