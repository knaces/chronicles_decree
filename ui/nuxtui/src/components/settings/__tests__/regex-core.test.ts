import { describe, expect, it } from 'vitest';
import type { Rule, RuleSet } from '@/contracts/wire.generated';
import {
  PROFILE_REGEX_DRAFT_ID,
  PROFILE_REGEX_DRAFT_KIND,
  REGEX_FLAG_CHARS,
  REGEX_VIRTUAL_ROW_HEIGHT,
  REGEX_VIRTUALIZE_ABOVE,
  REQUEST_BLOCK_GROUPS,
  REQUEST_TARGET_OPTIONS,
  RESPONSE_TARGET_OPTIONS,
  createDefaultRule,
  ruleScopePatch,
  cardRuleSet,
  duplicateRuleAt,
  emptyRuleSet,
  filterRegexRules,
  targetLabel,
  TARGET_OPTIONS,
  newRuleId,
  normalizeRuleSet,
  regexPatternError,
  ruleTargets,
  regexRuleMatches,
  regexRulePreview,
  regexValidationErrors,
  rulesFromConflictCurrent,
  sortRegexRules,
  targetsSide,
  toRulePayload,
  toRuleSetPayload,
  ruleSetSummary,
  updateRuleAt,
  validateRegexDraft,
  withCardRules,
} from '../regex-core';

function requestRule(overrides: Partial<Rule> = {}): Rule {
  return {
    id: 'req-1',
    name: 'Alpha',
    find: 'foo',
    replace: '',
    targets: ['user_message'],
    instruction: true,
    ...overrides,
  };
}

function responseRule(overrides: Partial<Rule> = {}): Rule {
  return {
    id: 'res-1',
    name: 'Beta',
    find: 'bar',
    replace: '',
    targets: ['to_user_response'],
    ...overrides,
  };
}

describe('regex-core constants and normalization', () => {
  it('exposes section targets, block groups, flags, draft key, and virtual thresholds', () => {
    expect(PROFILE_REGEX_DRAFT_KIND).toBe('profile_regex');
    expect(PROFILE_REGEX_DRAFT_ID).toBe('profile');
    expect(REQUEST_TARGET_OPTIONS).toEqual([
      'user_message',
      'party_generation_request',
    ]);
    expect(RESPONSE_TARGET_OPTIONS).toEqual([
      'to_user_response',
      'to_party_response',
      'to_party_generation',
    ]);
    expect(REQUEST_BLOCK_GROUPS).toEqual(['instruction', 'lore', 'scenario', 'history']);
    expect(REGEX_FLAG_CHARS).toBe('imsU');
    expect(REGEX_VIRTUALIZE_ABOVE).toBe(50);
    expect(REGEX_VIRTUAL_ROW_HEIGHT).toBe(64);
    expect(emptyRuleSet()).toEqual({ request: [], response: [], display: [] });
  });

  it('normalizes null/partial rule sets to two arrays with stable ids', () => {
    expect(normalizeRuleSet(null)).toEqual({ request: [], response: [], display: [] });
    expect(normalizeRuleSet(undefined)).toEqual({ request: [], response: [], display: [] });
    const raw = {
      request: [{ name: 'A', find: 'a', replace: '' }, { id: 'kept', name: 'B', find: 'b', replace: '' }],
      response: [{ id: '  ', name: 'C', find: 'c', replace: '' }],
    } as unknown as RuleSet;
    const normalized = normalizeRuleSet(raw);
    expect(normalized.request[0]?.id).toBe('legacy:request:0');
    expect(normalized.request[1]?.id).toBe('kept');
    expect(normalized.response[0]?.id).toBe('legacy:response:0');
    // Defensive required strings and deep clone isolation.
    const missing = normalizeRuleSet({ request: [{ id: 'x' }] } as unknown as RuleSet);
    expect(missing.request[0]).toMatchObject({ id: 'x', name: '', find: '', replace: '' });
    expect(normalized.request[0]).not.toBe((raw as { request: unknown[] }).request[0]);
  });
});

describe('regex-core payloads and conflict snapshots', () => {
  it('emits required strings and targets, filtering same-side target values', () => {
    const payload = toRuleSetPayload({
      request: [
        requestRule({
          id: 'req-1',
          targets: [' user_message ', 'to_user_response', 'bogus', 'user_message'],
          flags: 'im',
          note: 'note text',
          enabled: false,
          lore: true,
          instruction: undefined as unknown as boolean,
          history: false,
          older_than: 3,
          boundary_begin: '^<',
          boundary_end: '>$',
          command: '/x',
          capture_once: true,
          replace: '',
        }),
      ],
    });
    expect(payload.request?.[0]).toEqual({
      id: 'req-1',
      name: 'Alpha',
      find: 'foo',
      replace: '',
      targets: ['user_message'],
      flags: 'im',
      note: 'note text',
      enabled: false,
      lore: true,
      older_than: 3,
      capture_once: true,
    });
    expect(payload.request?.[0]?.replace).toBe('');

    const emptyTargets = toRuleSetPayload({
      request: [requestRule({ targets: ['to_user_response'], find: 'a' })],
    });
    expect(emptyTargets.request?.[0]?.targets).toEqual([]);
    expect(emptyTargets.request?.[0]?.name).toBe('Alpha');
  });

  it('drops response block groups/older_than and keeps boundary/command/capture_once', () => {
    const payload = toRuleSetPayload({
      response: [
        responseRule({
          id: 'res-1',
          note: '',
          flags: '',
          boundary_begin: '^<',
          boundary_end: '>$',
          command: '/image $1',
          capture_once: true,
          instruction: true,
          history: true,
          older_than: 2,
          targets: ['user_message', 'to_party_generation'],
        }),
      ],
    });
    expect(payload.response?.[0]).toEqual({
      id: 'res-1',
      name: 'Beta',
      find: 'bar',
      replace: '',
      targets: ['to_party_generation'],
      boundary_begin: '^<',
      boundary_end: '>$',
      command: '/image $1',
      capture_once: true,
    });
    // Request side drops response-only fields, response side drops request-only fields.
    const requestPayload = toRulePayload(
      'request',
      requestRule({ instruction: true, older_than: undefined, enabled: null }),
    );
    expect(requestPayload.instruction).toBe(true);
    expect(requestPayload.older_than).toBeUndefined();
    expect(requestPayload.enabled).toBeNull();
    expect(requestPayload.boundary_begin).toBeUndefined();
  });

  it('resolves conflict current from rules or profile values snapshots', () => {
    const fromRules = rulesFromConflictCurrent({
      rules: { request: [requestRule()], response: [] },
      revision: 4,
    });
    expect(fromRules?.revision).toBe(4);
    expect(fromRules?.rules.request?.[0]?.name).toBe('Alpha');

    const fromValues = rulesFromConflictCurrent({
      values: { prompting: { regex: { request: [], response: [responseRule()] } } },
      revision: 9,
      updated_at: 1,
    });
    expect(fromValues?.revision).toBe(9);
    expect(fromValues?.rules.response?.[0]?.name).toBe('Beta');

    expect(rulesFromConflictCurrent(null)).toBeNull();
    expect(rulesFromConflictCurrent({ rules: { request: [] } })).toBeNull();
    expect(rulesFromConflictCurrent({ revision: 1 })).toBeNull();
  });
});

describe('regex-core rule set mutations', () => {
  it('creates default rules and ids per section', () => {
    expect(newRuleId(1000, 0.5)).toMatch(/^rule-[a-z0-9]+-[a-z0-9]+$/);
    const requestDefault = createDefaultRule('request', 'rule-fixed');
    expect(requestDefault).toEqual({
      id: 'rule-fixed',
      name: 'New request rule',
      find: '',
      replace: '',
      enabled: true,
      targets: ['user_message'],
      instruction: true,
    });
    const responseDefault = createDefaultRule('response', 'rule-fixed');
    expect(responseDefault.targets).toEqual(['to_user_response']);
    expect(responseDefault.instruction).toBeUndefined();
    expect(requestDefault.targets).toEqual(['user_message']);
  });

  it('updates (including clearing fields) and duplicates one rule, leaving the others alone', () => {
    const rules = [requestRule(), requestRule({ id: undefined, extra: 'kept' })];
    const updated = updateRuleAt(rules, 1, { name: 'Renamed', note: 'hello', older_than: 4 });
    expect(updated[0]).toBe(rules[0]);
    expect(updated[1]).toMatchObject({ name: 'Renamed', note: 'hello', older_than: 4, extra: 'kept' });
    const cleared = updateRuleAt(updated, 1, { note: undefined, older_than: undefined });
    expect(cleared[1]).not.toHaveProperty('note');
    expect(cleared[1]).not.toHaveProperty('older_than');
    expect(updateRuleAt(rules, 9, { name: 'X' })).toEqual(rules);

    const copied = duplicateRuleAt(rules, 0);
    expect(copied.map((rule) => rule.name)).toEqual(['Alpha', 'Alpha copy', 'Alpha']);
    expect(copied[1]?.id).toMatch(/^rule-/);
    expect(duplicateRuleAt(rules, 9)).toEqual(rules);
  });
});

describe('regex-core card rules', () => {
  it('reads the lists of a card as written and refuses what is no list of rules', () => {
    const rule = { find: 'a', targets: ['shown_reply'], unknown: 1 };
    expect(cardRuleSet(undefined)).toEqual(emptyRuleSet());
    expect(cardRuleSet({ display: [rule] })?.display[0]).toBe(rule);
    expect(cardRuleSet([])).toBeNull();
    expect(cardRuleSet({ request: {} })).toBeNull();
    expect(cardRuleSet({ request: ['a'] })).toBeNull();
  });

  it('replaces one list and leaves no empty rest', () => {
    const response = [responseRule()];
    const raw = { response, other: true };
    expect(withCardRules(raw, 'request', [requestRule()])).toEqual({ ...raw, request: [requestRule()] });
    expect(withCardRules({ response }, 'response', [])).toBeUndefined();
  });

  it('counts rules and those switched off', () => {
    expect(ruleSetSummary(emptyRuleSet())).toBe('No rules');
    expect(ruleSetSummary({ ...emptyRuleSet(), request: [requestRule()] })).toBe('1 rule');
    expect(
      ruleSetSummary({ ...emptyRuleSet(), request: [requestRule()], response: [responseRule({ enabled: false })] }),
    ).toBe('2 rules, 1 off');
  });
});

describe('regex-core search, sort, preview, and pattern checks', () => {
  const rules = [
    { id: 'r1', name: 'Zeta strip', find: 'foo(\\d+)', replace: '', note: 'remove tags', flags: 'im', targets: ['user_message'] },
    { id: 'r2', name: 'alpha clean', find: '\\s+$', replace: 'cut', note: 'spaces cleanup', flags: '', targets: ['party_generation_request'] },
    { id: 'r3', name: 'Beta', find: 'bar', replace: '', note: '', flags: 'i', targets: ['to_user_response'] },
  ] as unknown as Rule[];

  it('filters with case-insensitive whitespace tokens across name/find/replace/note/targets/flags', () => {
    expect(filterRegexRules(rules, '').map((rule) => rule.id)).toEqual(['r1', 'r2', 'r3']);
    expect(filterRegexRules(rules, 'alpha').map((rule) => rule.id)).toEqual(['r2']);
    expect(filterRegexRules(rules, 'foo(').map((rule) => rule.id)).toEqual(['r1']);
    expect(filterRegexRules(rules, 'SPACES cut').map((rule) => rule.id)).toEqual(['r2']);
    expect(filterRegexRules(rules, 'to_user_response').map((rule) => rule.id)).toEqual(['r3']);
    expect(filterRegexRules(rules, 'im').map((rule) => rule.id)).toEqual(['r1']);
    expect(filterRegexRules(rules, 'party_generation_request spaces').map((rule) => rule.id)).toEqual(['r2']);
    expect(filterRegexRules(rules, 'missing').map((rule) => rule.id)).toEqual([]);
    expect(regexRuleMatches(rules[0] as Rule, 'tags')).toBe(true);
    expect(regexRuleMatches(rules[0] as Rule, 'missing')).toBe(false);
  });

  it('sorts by order or case-insensitive name', () => {
    expect(sortRegexRules(rules, 'order').map((rule) => rule.id)).toEqual(['r1', 'r2', 'r3']);
    expect(sortRegexRules(rules, 'name').map((rule) => rule.id)).toEqual(['r2', 'r3', 'r1']);
  });

  it('formats previews with find/flags, optional replace, and note', () => {
    expect(regexRulePreview(rules[0] as Rule)).toBe('/foo(\\d+)/im - remove tags');
    expect(regexRulePreview(rules[2] as Rule)).toBe('/bar/i');
    expect(
      regexRulePreview({ id: 'x', name: 'x', find: 'a', replace: ' $1 ', note: 'note' }),
    ).toBe('/a/ -> $1 - note');
  });

  it('reports pattern compile errors and target sides', () => {
    expect(regexPatternError('foo', 'i')).toBeNull();
    expect(regexPatternError('(?P<name>a)', 'i')).toBeNull();
    expect(regexPatternError('(?sU)<a>.*</a>', 's')).toBeNull();
    expect(regexPatternError('(', '')).not.toBeNull();
    expect(regexPatternError('foo', 'z')).not.toBeNull();
    expect(regexPatternError('foo', 'U')).toBeNull();
    expect(targetsSide(['user_message', 'party_generation_request'])).toBe('request');
    expect(targetsSide(['to_user_response', 'to_party_response'])).toBe('response');
    expect(targetsSide(['user_message', 'to_user_response'])).toBe('mixed');
    expect(targetsSide([])).toBeNull();
  });
});

describe('a rule that lists the retired party_message', () => {
  const rule = (targets: string[]) => ({ id: 'r', name: 'Old', find: 'a', replace: '', history: true, targets }) as unknown as Rule;

  it('is no error, keeps what is written, and shows only the targets that name a message', () => {
    const mixed = rule(['user_message', 'party_message']);
    expect(validateRegexDraft({ request: [mixed] })).toEqual([]);
    expect(ruleTargets(mixed)).toEqual(['user_message']);
    expect(toRuleSetPayload({ request: [mixed] }).request?.[0]?.targets).toEqual(['user_message', 'party_message']);
  });

  it('warns without blocking when no other target is left', () => {
    const issues = validateRegexDraft({ request: [rule(['party_message'])] });
    expect(issues.map((issue) => [issue.field, issue.severity])).toEqual([['targets', 'warning']]);
  });
});

describe('regex-core validation', () => {
  it('accepts valid request and response rules', () => {
    expect(
      validateRegexDraft({
        request: [requestRule({ history: true, older_than: 4 })],
        response: [responseRule({ boundary_begin: '^<', capture_once: true })],
      }),
    ).toEqual([]);
    // -1 cutoff is allowed on request without history (server default).
    expect(
      validateRegexDraft({
        request: [requestRule({ older_than: -1 })],
        response: [],
      }),
    ).toEqual([]);
  });

  it('reports missing find/name/targets and target side mismatches', () => {
    const issues = validateRegexDraft({
      request: [
        requestRule({ name: ' ', find: ' ', targets: [] }),
        requestRule({ id: 'req-2', targets: ['user_message', 'to_user_response'] }),
        requestRule({
          id: 'req-3',
          targets: ['to_user_response'],
        }),
      ],
      response: [
        responseRule({ targets: ['bogus_target'] }),
        responseRule({ id: 'res-2', targets: [] }),
      ],
    });
    const byField = (section: string, ruleIndex: number, field: string) =>
      issues.filter(
        (issue) =>
          issue.section === section &&
          issue.ruleIndex === ruleIndex &&
          issue.field === field,
      );
    expect(byField('request', 0, 'name')[0]?.message).toBe('This rule has no name');
    expect(byField('request', 0, 'find')[0]?.message).toBe('Find pattern is required');
    expect(byField('request', 0, 'targets')[0]?.message).toBe('At least one target is required');
    expect(byField('request', 1, 'targets')[0]?.message).toContain('one side only');
    expect(byField('request', 2, 'targets')[0]?.message).toContain('response side');
    expect(byField('response', 0, 'targets')[0]?.message).toBe(
      'Targets must be known request, response or display targets',
    );
    expect(byField('response', 1, 'targets')[0]?.message).toBe(
      'At least one target is required',
    );
    const first = byField('request', 0, 'find')[0];
    expect(first).toMatchObject({
      ruleId: 'req-1',
      severity: 'error',
      blocking: true,
    });
    expect(regexValidationErrors(issues)).toEqual(issues.filter((issue) => issue.blocking));
  });

  it('enforces block groups per side and older_than history rules', () => {
    const requestGroups = validateRegexDraft({
      request: [requestRule({ instruction: undefined, lore: undefined, scenario: undefined, history: undefined })],
      response: [],
    });
    expect(
      requestGroups.find((issue) => issue.field === 'block_groups')?.message,
    ).toBe('Choose at least one block group');

    const responseGroups = validateRegexDraft({
      request: [],
      response: [responseRule({ instruction: true })],
    });
    expect(
      responseGroups.find((issue) => issue.field === 'block_groups')?.message,
    ).toBe('Block groups are request-only');

    const requestOlder = validateRegexDraft({
      request: [requestRule({ older_than: 5 })],
      response: [],
    });
    expect(requestOlder.find((issue) => issue.field === 'older_than')?.message).toBe(
      'older_than requires the history group',
    );
    const invalidOlder = validateRegexDraft({
      request: [requestRule({ history: true, older_than: -2 })],
      response: [],
    });
    expect(invalidOlder.find((issue) => issue.field === 'older_than')?.message).toBe(
      'older_than must be -1 or greater',
    );
    const responseOlder = validateRegexDraft({
      request: [],
      response: [responseRule({ older_than: 0 })],
    });
    expect(responseOlder.find((issue) => issue.field === 'older_than')?.message).toBe(
      'older_than requires the history group',
    );
    const requestBoundary = validateRegexDraft({
      request: [requestRule({ boundary_begin: '^<' })],
      response: [],
    });
    expect(requestBoundary.find((issue) => issue.field === 'boundary_begin')?.message).toBe(
      'Boundaries are response-only',
    );
  });

  it('only warns about a rule that is switched off, like the server', () => {
    const issues = validateRegexDraft({ request: [requestRule({ find: '', targets: [], enabled: false })] });
    expect(issues).toHaveLength(2);
    expect(regexValidationErrors(issues)).toEqual([]);
  });

  it('keeps a rule of a character on its own messages unless it is for everyone', () => {
    expect(createDefaultRule('response', 'r1', true).targets).toEqual(['to_party_response']);
    expect(ruleScopePatch('response', ['to_user_response'], true)).toEqual({ scope: 'general' });
    expect(ruleScopePatch('response', ['to_user_response', 'to_party_generation'], false).targets).toEqual(['to_party_generation']);
    expect(ruleScopePatch('response', ['to_user_response'], false).targets).toEqual(['to_party_response']);
  });

  it('keeps unknown flags and invalid regex patterns as non-blocking warnings', () => {
    const issues = validateRegexDraft({
      request: [],
      response: [
        responseRule({
          find: '(unclosed',
          flags: 'iz',
          targets: ['to_user_response'],
        }),
      ],
    });
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([]);
    expect(issues.some((issue) => issue.field === 'flags' && issue.message.includes('Unknown regex flags'))).toBe(true);
    expect(issues.some((issue) => issue.field === 'pattern' && issue.message.includes('does not compile'))).toBe(true);
    for (const issue of issues) {
      expect(issue.severity).toBe('warning');
      expect(issue.blocking).toBe(false);
    }
  });
});

it('every target has a label of its own, and a rule is found by it', () => {
  const targets = Object.values(TARGET_OPTIONS).flat();
  const labels = targets.map(targetLabel);
  expect(new Set(labels).size).toBe(targets.length);
  expect(labels.filter((label) => label.includes('_'))).toEqual([]);
  const rules = [{ id: 'r1', name: 'One', find: 'a', replace: '', targets: ['to_party_response'] }];
  expect(filterRegexRules(rules, 'party reply')).toHaveLength(1);
  expect(filterRegexRules(rules, 'to_party_response')).toHaveLength(1);
});
