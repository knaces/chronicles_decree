import { describe, expect, it } from 'vitest';
import {
  IGNORE_BUDGET_HELP,
  IGNORE_BUDGET_LABEL,
  PRIORITY_HELP,
  PROBABILITY_HELP,
  PROBABILITY_PLACEHOLDER,
  PROBABILITY_ZERO_NOTE,
  bookHomeLabel,
  conditionSummary,
  createDefaultLoreSpec,
  effectiveRecursionMax,
  effectiveRecursionOnly,
  entryHeading,
  entrySpec,
  entryTitle,
  formatKeywords,
  hasProbability,
  hasScoreMatchConfig,
  isEntryConflictError,
  isExplicitProbabilityZero,
  keywordList,
  nextEntryPosition,
  numberText,
  parseKeywords,
  parseOptionalInt,
  parseOptionalNumber,
  priorityValue,
  specKeywords,
  specScope,
  surfacesSummary,
  validateCharacterEntry,
  validateLoreEntryDraft,
  validateLoreSpec,
} from '../lorebook-helpers';

function baseSpec(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    description: 'The tavern is warm.',
    enabled: true,
    priority: 1000,
    scope: { recursion_max: 1, recursion_only: 0 },
    match: { keyword: { list: [] } },
    ...overrides,
  };
}

describe('book home labels and entry accessors', () => {
  it('labels homes and reads nested spec fields', () => {
    expect(bookHomeLabel('user')).toBe('User (G4)');
    expect(bookHomeLabel('universe')).toBe('Universe (G2)');
    expect(bookHomeLabel('character')).toBe('Character (G5)');
    expect(bookHomeLabel('chat')).toBe('Chat (G1)');
    expect(bookHomeLabel('unknown')).toBe('User (G4)');
    expect(entrySpec({ spec: { description: 'x' } })).toEqual({ description: 'x' });
    expect(entrySpec({ spec: 'not-object' })).toEqual({});
    expect(specScope(baseSpec())).toEqual({ recursion_max: 1, recursion_only: 0 });
    expect(specKeywords({ match: { keyword: { list: ['a', 3, ' b '] } } })).toEqual(['a', 'b']);
  });
});

describe('keywords and number inputs', () => {
  it('parses unique keywords and formats arrays', () => {
    expect(parseKeywords('tavern, cozy\ntavern,  ')).toEqual(['tavern', 'cozy']);
    expect(formatKeywords(['tavern', 'cozy'])).toBe('tavern, cozy');
    expect(keywordList([' a ', '', 3])).toEqual(['a']);
    expect(parseOptionalNumber('42')).toBe(42);
    expect(parseOptionalNumber('1.5')).toBe(1.5);
    expect(parseOptionalNumber('')).toBeNull();
    expect(parseOptionalNumber('abc')).toBeNull();
    expect(parseOptionalInt('12')).toBe(12);
    expect(parseOptionalInt('1.5')).toBeNull();
    expect(numberText(0)).toBe('0');
    expect(numberText(undefined)).toBe('');
  });
});

describe('validateLoreSpec', () => {
  it('requires description text and validates probability range', () => {
    expect(validateLoreSpec(baseSpec({ description: '   ' }))).toEqual([
      { path: 'spec.description', message: 'Description is required' },
    ]);
    const zero = baseSpec({ probability: 0 });
    expect(validateLoreSpec(zero)).toEqual([]);
    expect(isExplicitProbabilityZero(zero)).toBe(true);
    expect(hasProbability(zero)).toBe(true);
    expect(PROBABILITY_ZERO_NOTE).toContain('does not fall back to always-on');
    expect(conditionSummary(zero)).toContain('Probability 0 (off)');
    expect(validateLoreSpec(baseSpec({ probability: 101 })).map((issue) => issue.path)).toContain('spec.probability');
    expect(validateLoreSpec(baseSpec({ probability: -1 })).map((issue) => issue.path)).toContain('spec.probability');
    expect(validateLoreSpec(baseSpec({ probability: '50' })).map((issue) => issue.path)).toContain('spec.probability');
    expect(validateLoreSpec(baseSpec({ probability: 100 }))).toEqual([]);
  });

  it('rejects invalid integers, turn types, and surfaces', () => {
    expect(validateLoreSpec(baseSpec({ priority: 1.5 })).map((issue) => issue.path)).toContain('spec.priority');
    expect(validateLoreSpec(baseSpec({ on_turn_count: -1 })).map((issue) => issue.path)).toContain('spec.on_turn_count');
    expect(validateLoreSpec(baseSpec({ turn_type: 'bogus' })).map((issue) => issue.path)).toContain('spec.turn_type');
    expect(validateLoreSpec(baseSpec({ surfaces: ['user', 'narrator'] })).map((issue) => issue.path)).toContain('spec.surfaces');
    expect(validateLoreSpec(baseSpec({ surfaces: ['user', 'party'] }))).toEqual([]);
    expect(
      validateLoreSpec(baseSpec({ match: { match_turns: 1.5, match_token_window: -1 } })).map((issue) => issue.path),
    ).toEqual(expect.arrayContaining(['spec.match.match_turns', 'spec.match.match_token_window']));
  });

  it('validates recursion limits and recursion-only constraints', () => {
    expect(
      validateLoreSpec(baseSpec({ scope: { recursion_max: 1, recursion_only: 2 } })).map((i) => i.path),
    ).toContain('spec.scope.recursion_only');
    expect(
      validateLoreSpec(baseSpec({ scope: { recursion_max: -1, recursion_only: 0 } })).map((i) => i.path),
    ).toContain('spec.scope.recursion_max');

    const recursionOnlyNoKeywords = validateLoreSpec(
      baseSpec({ scope: { recursion_max: 2, recursion_only: 1 } }),
    );
    expect(recursionOnlyNoKeywords.map((i) => i.path)).toContain('spec.match.keyword.list');

    const withKeywords = baseSpec({
      scope: { recursion_max: 2, recursion_only: 1 },
      match: { keyword: { list: ['tavern'] } },
    });
    expect(validateLoreSpec(withKeywords)).toEqual([]);

    const withProbability = validateLoreSpec(
      baseSpec({
        scope: { recursion_max: 2, recursion_only: 1 },
        match: { keyword: { list: ['tavern'] } },
        probability: 25,
      }),
    );
    expect(withProbability.map((i) => i.path)).toContain('spec.probability');

    const withZeroProbability = validateLoreSpec(
      baseSpec({
        scope: { recursion_max: 2, recursion_only: 1 },
        match: { keyword: { list: ['tavern'] } },
        probability: 0,
      }),
    );
    expect(withZeroProbability.map((i) => i.path)).toContain('spec.probability');

    const withCadence = validateLoreSpec(
      baseSpec({
        scope: { recursion_max: 2, recursion_only: 1 },
        match: { keyword: { list: ['tavern'] } },
        on_turn_count: 3,
      }),
    );
    expect(withCadence.map((i) => i.path)).toContain('spec.on_turn_count');
  });

  it('accepts keyword/cadence/probability entries without recursion-only', () => {
    expect(
      validateLoreSpec(
        baseSpec({
          match: { match_turns: 4, match_token_window: 2000, keyword: { list: ['tavern'] } },
          on_turn_count: 4,
          probability: 50,
        }),
      ),
    ).toEqual([]);
  });

  it('prefixes issue paths for embedded entries', () => {
    const issues = validateLoreSpec(baseSpec({ description: '' }), 'data.lorebook.0.spec');
    expect(issues[0]).toEqual({
      path: 'data.lorebook.0.spec.description',
      message: 'Description is required',
    });
  });
});

describe('validateLoreEntryDraft', () => {
  it('validates key, position, and nested spec', () => {
    expect(validateLoreEntryDraft({ key: '', spec: baseSpec() })).toEqual([
      { path: 'key', message: 'Entry key is required' },
    ]);
    expect(validateLoreEntryDraft({ key: 'a', position: 1.5, spec: baseSpec() }).map((i) => i.path)).toEqual([
      'position',
    ]);
    expect(validateLoreEntryDraft({ key: 'a', spec: 'bad' })).toEqual([
      { path: 'spec', message: 'Entry spec must be a JSON object' },
    ]);
    expect(validateLoreEntryDraft({ key: 'a', position: 0, spec: baseSpec() })).toEqual([]);
  });
});

describe('validateCharacterEntry', () => {
  it('allows an empty description and validates lore.Spec trigger fields', () => {
    expect(validateCharacterEntry({ description: '' }, 'data.description')).toEqual([]);
    expect(validateCharacterEntry({}, 'data.description').map((i) => i.path)).toEqual([
      'data.description.description',
    ]);
    expect(
      validateCharacterEntry({ description: 'x', probability: 101 }, 'data.description').map((i) => i.path),
    ).toEqual(['data.description.probability']);
    expect(
      validateCharacterEntry({ description: 'x', scope: { bogus: true } }, 'data.notes').map((i) => i.path),
    ).toEqual(['data.notes.scope']);
    expect(
      validateCharacterEntry(
        { description: 'x', scope: { recursion_max: 1, recursion_only: 2 } },
        'data.notes',
      ).map((i) => i.path),
    ).toContain('data.notes.scope.recursion_only');
    expect(
      validateCharacterEntry(
        {
          description: 'x',
          scope: { recursion_max: 2, recursion_only: 1 },
          match: { keyword: { list: [] } },
          probability: 0,
          on_turn_count: 2,
        },
        'data.notes',
      ).map((i) => i.path),
    ).toEqual(
      expect.arrayContaining([
        'data.notes.match.keyword.list',
        'data.notes.probability',
        'data.notes.on_turn_count',
      ]),
    );
  });
});

describe('entry summaries and defaults', () => {
  it('summarizes titles, conditions, and surfaces', () => {
    expect(entryTitle({ key: ' Tavern ' })).toBe('Tavern');
    expect(entryTitle({})).toBe('Untitled entry');
    expect(conditionSummary(baseSpec())).toBe('Always-on');
    expect(conditionSummary(baseSpec({ enabled: false }))).toBe('Disabled');
    expect(
      conditionSummary(
        baseSpec({
          on_turn_count: 2,
          probability: 30,
          match: { keyword: { list: ['a', 'b', 'c', 'd'] } },
        }),
      ),
    ).toBe('Cadence 2 / a, b, c +1 / Probability 30%');
    expect(
      conditionSummary(
        baseSpec({ scope: { recursion_max: 2, recursion_only: 1 }, match: { keyword: { list: ['x'] } } }),
      ),
    ).toBe('Recursion-only 1 / x');
    expect(surfacesSummary([])).toBe('All surfaces');
    expect(surfacesSummary(['user', 'party'])).toBe('user, party');
  });

  it('creates real default specs and resolves effective recursion values', () => {
    const spec = createDefaultLoreSpec();
    expect(spec.description).toBe('');
    expect(spec.enabled).toBe(true);
    expect(spec.priority).toBe(1000);
    expect(specScope(spec)).toMatchObject({
      chat: true,
      instructions: false,
      active_party: true,
      lorebooks: false,
      recursion_max: 1,
      recursion_only: 0,
    });
    expect(specKeywords(spec)).toEqual([]);
    expect(effectiveRecursionMax(spec)).toBe(1);
    expect(effectiveRecursionOnly(spec)).toBe(0);
    expect(effectiveRecursionMax({})).toBe(1);
    expect(effectiveRecursionOnly({})).toBe(0);
    const next = { ...spec, description: 'Warm room' };
    expect(validateLoreSpec(next)).toEqual([]);
    expect(validateLoreEntryDraft({ key: 'tavern', spec: next })).toEqual([]);
  });

  it('recognizes 409 conflict errors', () => {
    expect(isEntryConflictError({ status: 409 })).toBe(true);
    expect(isEntryConflictError({ code: 'conflict' })).toBe(true);
    expect(isEntryConflictError({ status: 500, code: 'internal' })).toBe(false);
    expect(isEntryConflictError(null)).toBe(false);
  });

  it('derives live headings, positions, priority ordering, and score config presence', () => {
    expect(entryHeading({ key: ' Tavern ' }, true)).toBe('Tavern');
    expect(entryHeading({ key: '' }, true)).toBe('New entry');
    expect(entryHeading({}, true)).toBe('New entry');
    expect(entryHeading({}, false)).toBe('Untitled entry');
    expect(nextEntryPosition([])).toBe(0);
    expect(nextEntryPosition([{ position: 0 }, { position: 4 }, { position: 2 }])).toBe(5);
    expect(nextEntryPosition([{ position: 'bad' }, { position: 1.5 }])).toBe(2);
    expect(priorityValue({ priority: 25 })).toBe(25);
    expect(priorityValue({})).toBe(1000);
    // Lower priority number sorts earlier.
    const sorted = [baseSpec({ priority: 1000 }), baseSpec({ priority: 10 })].sort(
      (a, b) => priorityValue(a) - priorityValue(b),
    );
    expect(priorityValue(sorted[0] as Record<string, unknown>)).toBe(10);
    expect(hasScoreMatchConfig(baseSpec())).toBe(false);
    expect(hasScoreMatchConfig(baseSpec({ match: { score_match: {} } }))).toBe(false);
    expect(hasScoreMatchConfig(baseSpec({ match: { score_match: { enabled: false } } }))).toBe(true);
    expect(PROBABILITY_PLACEHOLDER).toBe('Unset');
    expect(PROBABILITY_PLACEHOLDER).not.toBe('Off');
    expect(PROBABILITY_HELP).toContain('0 explicitly');
    expect(PRIORITY_HELP).toContain('lower numbers');
    expect(PRIORITY_HELP).toContain('Entry list order is independent');
    expect(PRIORITY_HELP).not.toContain('Position');
    expect(IGNORE_BUDGET_LABEL).toContain('force into context');
    expect(IGNORE_BUDGET_HELP).toContain('Hard insert');
  });
});
