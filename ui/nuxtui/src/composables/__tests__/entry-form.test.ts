import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MATCH_TOKEN_WINDOW,
  DEFAULT_MATCH_TURNS,
  DEFAULT_PRIORITY,
  DEFAULT_RECURSION_MAX,
  entryFormDirty,
  entryFormOutput,
  entryIsTransient,
  entryJoinSentence,
  entryRecordsDirty,
  normalizeLoreSpec,
  parseSpecJson,
  specToJson,
  validateEntryForm,
  variantDefaults,
} from '../entry-form';
import type { EntryEditorValue, LoreSpecValue } from '../entry-form';

function validLorebook(): EntryEditorValue {
  return {
    key: 'Gate rumor',
    spec: {
      description: 'A rumor about the north gate.',
    },
  };
}

function specWith(base: LoreSpecValue, overrides: Record<string, unknown>): EntryEditorValue {
  return { key: 'Entry', spec: { ...base, ...overrides } };
}

describe('entry-form variant defaults', () => {
  it('lorebook defaults use standard server lore defaults with no trigger method configured', () => {
    const defaults = variantDefaults('lorebook');
    expect(defaults).toMatchObject({
      enabled: true,
      description: '',
      transient: false,
      priority: DEFAULT_PRIORITY,
      ignore_budget: false,
      surfaces: [],
      turn_type: 'any',
      scope: {
        chat: true,
        instructions: false,
        active_party: true,
        lorebooks: false,
        recursion_max: DEFAULT_RECURSION_MAX,
        recursion_only: 0,
      },
      match: {
        match_turns: DEFAULT_MATCH_TURNS,
        match_token_window: DEFAULT_MATCH_TOKEN_WINDOW,
        keyword: { list: [], fuzzy: true },
      },
    });
    expect(defaults.on_turn_count).toBeUndefined();
    expect(defaults.probability).toBeUndefined();
    expect(defaults.match.keyword.word_order).toBeUndefined();
    expect('on_turn_count' in defaults).toBe(false);
    expect('probability' in defaults).toBe(false);
  });

  it('character-block description defaults: enabled, every-turn, user+party surfaces, chat+active_party scope', () => {
    const defaults = variantDefaults('character-block', 'description');
    expect(defaults.enabled).toBe(true);
    expect(defaults.transient).toBe(false);
    expect(defaults.ignore_budget).toBe(false);
    expect(defaults.surfaces).toEqual(['user', 'party']);
    expect(defaults.turn_type).toBe('any');
    expect(defaults.scope).toMatchObject({
      chat: true,
      active_party: true,
      instructions: false,
      lorebooks: false,
      recursion_max: 1,
      recursion_only: 0,
    });
    expect(defaults.match.keyword.list).toEqual([]);
    expect(defaults.match.keyword.fuzzy).toBe(true);
    expect(defaults.priority).toBe(1000);
    // Key matching for notes is trimmed + case-insensitive.
    expect(variantDefaults('character-block', '  NoTeS ')).not.toEqual(defaults);
    expect(variantDefaults('character-block', undefined)).toEqual(defaults);
  });

  it('character-block notes defaults: transient, fuzzy {{self}}, user-only surface, chat-only scan scope', () => {
    const notes = variantDefaults('character-block', '  NoTeS  ');
    expect(notes.enabled).toBe(true);
    expect(notes.transient).toBe(true);
    expect(notes.ignore_budget).toBe(false);
    expect(notes.priority).toBe(1000);
    expect(notes.surfaces).toEqual(['user']);
    expect(notes.turn_type).toBe('any');
    expect(notes.scope).toEqual({
      chat: true,
      instructions: false,
      active_party: false,
      lorebooks: false,
      recursion_max: 1,
      recursion_only: 0,
    });
    expect(notes.match.keyword).toEqual({ list: ['{{self}}'], fuzzy: true });
    expect(notes.on_turn_count).toBeUndefined();
    expect(notes.probability).toBeUndefined();
  });

  it('starred defaults: transient + ignore_budget quick note, always-on, all surfaces, chat scope defaults', () => {
    const starred = variantDefaults('starred');
    expect(starred.enabled).toBe(true);
    expect(starred.transient).toBe(true);
    expect(starred.ignore_budget).toBe(true);
    expect(starred.priority).toBe(1000);
    expect(starred.surfaces).toEqual([]);
    expect(starred.turn_type).toBe('any');
    expect(starred.scope).toEqual({
      chat: true,
      instructions: false,
      active_party: true,
      lorebooks: false,
      recursion_max: 1,
      recursion_only: 0,
    });
    expect(starred.match.keyword.list).toEqual([]);
    expect(starred.probability).toBeUndefined();
    expect(starred.on_turn_count).toBeUndefined();
    expect(starred.match.keyword.word_order).toBeUndefined();
  });

  it('returns fresh objects each call so callers cannot share defaults', () => {
    const first = variantDefaults('lorebook');
    first.match.keyword.list.push('mutated');
    first.scope.chat = false;
    first.surfaces.push('user');
    const second = variantDefaults('lorebook');
    expect(second.match.keyword.list).toEqual([]);
    expect(second.scope.chat).toBe(true);
    expect(second.surfaces).toEqual([]);
  });
});

describe('normalizeLoreSpec', () => {
  it('fills missing defaults and preserves unknown extra keys at every object level', () => {
    const raw = {
      description: 'Scout report',
      future_top: { nested: [1, 2, 3] },
      compressed: 'short summary',
      compressed_at: 1700000000,
      compressed_model: 'compress-v1',
      scope: { chat: false, future_scope: 'kept' },
      match: {
        keyword: { list: ['  one  ', '', 'two'], fuzzy: false, word_order: 'in_order', future_keyword: 7 },
        future_match: true,
      },
    };
    const normalized = normalizeLoreSpec(raw, 'lorebook', 'Entry');
    expect(normalized).toMatchObject({
      enabled: true,
      description: 'Scout report',
      transient: false,
      priority: 1000,
      ignore_budget: false,
      surfaces: [],
      turn_type: 'any',
      scope: { chat: false, instructions: false, active_party: true, lorebooks: false },
      match: {
        match_turns: 4,
        match_token_window: 2000,
        keyword: { list: ['one', 'two'], fuzzy: false, word_order: 'in_order' },
      },
      compressed: 'short summary',
      compressed_at: 1700000000,
      compressed_model: 'compress-v1',
      future_top: { nested: [1, 2, 3] },
    });
    expect(normalized.scope.future_scope).toBe('kept');
    expect(normalized.match.future_match).toBe(true);
    expect(normalized.match.keyword.future_keyword).toBe(7);
    // Input is not mutated with filled defaults.
    expect('enabled' in raw).toBe(false);
    expect('future_top' in raw).toBe(true);
  });

  it('explicit overrides win over variant defaults, including explicit false and empty arrays', () => {
    const normalized = normalizeLoreSpec(
      {
        transient: false,
        surfaces: [],
        probability: 0,
        on_turn_count: 3,
        match: { keyword: { list: [] } },
      },
      'character-block',
      'notes',
    );
    expect(normalized.transient).toBe(false);
    expect(normalized.surfaces).toEqual([]);
    expect(normalized.probability).toBe(0);
    expect(normalized.on_turn_count).toBe(3);
    expect(normalized.match.keyword.list).toEqual([]);
  });

  it('keeps variant defaults for notes and starred when fields are omitted', () => {
    const notes = normalizeLoreSpec({ description: 'x' }, 'character-block', 'notes');
    expect(notes.transient).toBe(true);
    expect(notes.surfaces).toEqual(['user']);
    expect(notes.match.keyword.list).toEqual(['{{self}}']);
    expect(notes.scope.active_party).toBe(false);

    const starred = normalizeLoreSpec({ description: 'scratch' }, 'starred');
    expect(starred.transient).toBe(true);
    expect(starred.ignore_budget).toBe(true);
    expect(starred.surfaces).toEqual([]);
    expect(starred.match.keyword.list).toEqual([]);
  });

  it('canonicalizes valid surfaces and turn types, dropping unknown surface tokens', () => {
    const normalized = normalizeLoreSpec(
      {
        description: 'x',
        surfaces: ['Universe', ' user ', 'party', 'universe', 'bogus'],
        turn_type: ' universe ',
      },
      'lorebook',
    );
    expect(normalized.surfaces).toEqual(['user', 'party', 'universe']);
    expect(normalized.turn_type).toBe('universe');
    const fallback = normalizeLoreSpec({ description: 'x', turn_type: 'later' }, 'lorebook');
    expect(fallback.turn_type).toBe('any');
  });

  it('preserves explicit probability 0 and on_turn_count 0 while omitting unset optional fields', () => {
    const zero = normalizeLoreSpec(
      { description: 'x', probability: 0, on_turn_count: 0 },
      'lorebook',
    );
    expect(zero.probability).toBe(0);
    expect(zero.on_turn_count).toBe(0);

    const bare = normalizeLoreSpec({ description: 'x' }, 'lorebook');
    expect('probability' in bare).toBe(false);
    expect('on_turn_count' in bare).toBe(false);
    expect('word_order' in bare.match.keyword).toBe(false);
    expect('compressed' in bare).toBe(false);
  });

  it('keeps type-valid number values that validation flags (range/integer) and coerces invalid types', () => {
    const normalized = normalizeLoreSpec(
      {
        description: 'x',
        priority: 1.5,
        probability: 150,
        on_turn_count: -2,
        match: { match_turns: 2.5 },
      },
      'lorebook',
    );
    expect(normalized.priority).toBe(1.5);
    expect(normalized.probability).toBe(150);
    expect(normalized.on_turn_count).toBe(-2);
    expect(normalized.match.match_turns).toBe(2.5);

    const coerced = normalizeLoreSpec(
      { description: 7, priority: 'high', surfaces: 'user', match: { keyword: { list: 'x' } } },
      'lorebook',
    );
    expect(coerced.description).toBe('');
    expect(coerced.priority).toBe(1000);
    expect(coerced.surfaces).toEqual([]);
    expect(coerced.match.keyword.list).toEqual([]);
  });
});

describe('validateEntryForm', () => {
  it('accepts a valid lorebook draft and ignores unknown extra spec fields', () => {
    expect(
      validateEntryForm(
        { key: 'Entry', spec: { description: 'Text', future_flag: true } },
        'lorebook',
      ),
    ).toEqual({});
  });

  it('requires a non-blank key and description (character blocks allow blank content)', () => {
    const blankKey = validateEntryForm({ key: '   ', spec: { description: 'Text' } }, 'lorebook');
    expect(blankKey.key).toBe('Give the entry a name');

    expect(
      validateEntryForm({ key: 'Entry', spec: { description: '   ' } }, 'lorebook').description,
    ).toBe('Description is required');
    expect(
      validateEntryForm({ key: 'Entry', spec: { description: '' } }, 'starred').description,
    ).toBe('Description is required');
    expect(
      validateEntryForm({ key: 'notes', spec: { description: '' } }, 'character-block'),
    ).toEqual({});
  });

  it('validates priority, probability, on_turn_count, turn_type, and surfaces', () => {
    expect(
      validateEntryForm(
        { key: 'e', spec: { description: 'x', priority: 1.5 } },
        'lorebook',
      ).priority,
    ).toBe('Priority must be a whole number');

    for (const probability of [-1, 101, '50']) {
      expect(
        validateEntryForm(
          { key: 'e', spec: { description: 'x', probability } },
          'lorebook',
        ).probability,
      ).toBe('Chance must be a number between 0 and 100');
    }
    expect(
      validateEntryForm({ key: 'e', spec: { description: 'x', probability: 0 } }, 'lorebook'),
    ).toEqual({});
    expect(
      validateEntryForm({ key: 'e', spec: { description: 'x', probability: 100 } }, 'lorebook'),
    ).toEqual({});

    expect(
      validateEntryForm(
        { key: 'e', spec: { description: 'x', on_turn_count: -1 } },
        'lorebook',
      ).on_turn_count,
    ).toBe('Cadence must be a whole number (0 or more)');
    expect(
      validateEntryForm(
        { key: 'e', spec: { description: 'x', on_turn_count: 1.5 } },
        'lorebook',
      ).on_turn_count,
    ).toBe('Cadence must be a whole number (0 or more)');
    expect(
      validateEntryForm({ key: 'e', spec: { description: 'x', on_turn_count: 0 } }, 'lorebook'),
    ).toEqual({});

    expect(
      validateEntryForm({ key: 'e', spec: { description: 'x', turn_type: 'later' } }, 'lorebook')
        .turn_type,
    ).toBe('Turn type must be user, universe, or any');
    expect(
      validateEntryForm(
        { key: 'e', spec: { description: 'x', surfaces: ['user', 'bogus'] } },
        'lorebook',
      ).surfaces,
    ).toBe('Surfaces must be user, party, or universe');
    expect(
      validateEntryForm(
        { key: 'e', spec: { description: 'x', surfaces: ['User', ' party '] } },
        'lorebook',
      ),
    ).toEqual({});
  });

  it('validates the match window and the keyword settings', () => {
    const errors = validateEntryForm(
      {
        key: 'e',
        spec: {
          description: 'x',
          match: {
            match_turns: -1,
            match_token_window: 1.5,
            keyword: { list: ['k'], fuzzy: 'yes', word_order: 'backwards' },
          },
        },
      },
      'lorebook',
    );
    expect(errors['match.match_turns']).toBe('Scan depth must be a whole number (0 or more)');
    expect(errors['match.match_token_window']).toBe(
      'Tokens to scan must be a whole number (0 or more)',
    );
    expect(errors['match.keyword.fuzzy']).toBe('Fuzzy matching must be true or false');
    expect(errors['match.keyword.word_order']).toContain('phrase, in_order or any_order');
  });

  it('enforces recursion bounds and recursion_only cross-field constraints', () => {
    expect(
      validateEntryForm(
        { key: 'e', spec: { description: 'x', scope: { recursion_max: -1 } } },
        'lorebook',
      )['scope.recursion_max'],
    ).toBe('Max recursion depth must be a whole number (0 or more)');
    expect(
      validateEntryForm(
        { key: 'e', spec: { description: 'x', scope: { recursion_only: -1 } } },
        'lorebook',
      )['scope.recursion_only'],
    ).toBe('The recursion depth must be a whole number (0 or more)');
    expect(
      validateEntryForm(
        {
          key: 'e',
          spec: {
            description: 'x',
            match: { keyword: { list: ['gate'] } },
            scope: { recursion_max: 1, recursion_only: 2 },
          },
        },
        'lorebook',
      )['scope.recursion_only'],
    ).toBe('This is deeper than the max recursion depth');
    // Omitted recursion_max defaults to 1 on the server.
    expect(
      validateEntryForm(
        {
          key: 'e',
          spec: { description: 'x', match: { keyword: { list: ['gate'] } }, scope: { recursion_only: 2 } },
        },
        'lorebook',
      )['scope.recursion_only'],
    ).toBe('This is deeper than the max recursion depth');

    const missingKeywords = validateEntryForm(
      {
        key: 'e',
        spec: { description: 'x', scope: { recursion_max: 2, recursion_only: 1 } },
      },
      'lorebook',
    );
    expect(missingKeywords['match.keyword.list']).toBe(
      'An entry that joins only by recursion needs a keyword',
    );

    const withProbability = validateEntryForm(
      {
        key: 'e',
        spec: {
          description: 'x',
          probability: 0,
          match: { keyword: { list: ['gate'] } },
          scope: { recursion_max: 2, recursion_only: 1 },
        },
      },
      'lorebook',
    );
    expect(withProbability.probability).toBe(
      'An entry that joins only by recursion cannot use probability',
    );

    const withCadence = validateEntryForm(
      {
        key: 'e',
        spec: {
          description: 'x',
          on_turn_count: 2,
          match: { keyword: { list: ['gate'] } },
          scope: { recursion_max: 2, recursion_only: 1 },
        },
      },
      'lorebook',
    );
    expect(withCadence.on_turn_count).toBe(
      'An entry that joins only by recursion cannot use cadence',
    );

    // recursion_only with keywords, no probability, and zero cadence is valid.
    expect(
      validateEntryForm(
        {
          key: 'e',
          spec: {
            description: 'x',
            on_turn_count: 0,
            match: { keyword: { list: ['gate'] } },
            scope: { recursion_max: 2, recursion_only: 1 },
          },
        },
        'lorebook',
      ),
    ).toEqual({});
  });

  it('rejects non-object specs and invalid scopes/match shapes', () => {
    expect(validateEntryForm({ key: 'e', spec: ['x'] }, 'lorebook').spec).toBe(
      'Spec must be a JSON object',
    );
    expect(
      validateEntryForm({ key: 'e', spec: { description: 'x', scope: 'nope' } }, 'lorebook')
        .scope,
    ).toBe('Scope must be a JSON object');
    expect(
      validateEntryForm({ key: 'e', spec: { description: 'x', match: [] } }, 'lorebook').match,
    ).toBe('Match settings must be a JSON object');
  });
});

describe('specToJson and parseSpecJson', () => {
  it('round-trips a normalized spec through pretty JSON preserving unknown keys', () => {
    const normalized = normalizeLoreSpec(
      {
        description: 'Note',
        future_field: { nested: true },
        match: { keyword: { list: ['gate'], fuzzy: true } },
      },
      'starred',
    );
    const json = specToJson(normalized);
    expect(json).toContain('\n');
    const parsed = parseSpecJson(json, 'starred');
    expect(parsed).toEqual({ ok: true, spec: normalized });
    if (parsed.ok) {
      expect(parsed.spec.future_field).toEqual({ nested: true });
    }
  });

  it('reports JSON syntax errors, empty input, and non-object roots', () => {
    const syntax = parseSpecJson('{ bad json', 'lorebook');
    expect(syntax.ok).toBe(false);
    if (!syntax.ok) {
      expect(syntax.errors).toHaveLength(1);
      expect(syntax.errors[0]).toContain('Invalid JSON');
    }
    const empty = parseSpecJson('   ', 'lorebook');
    expect(empty).toEqual({ ok: false, errors: ['Spec JSON is empty'] });
    const array = parseSpecJson('[1,2]', 'lorebook');
    expect(array).toEqual({ ok: false, errors: ['Spec must be a JSON object'] });
  });

  it('validates spec fields on parse and returns field-prefixed errors', () => {
    const invalid = parseSpecJson(
      JSON.stringify({
        description: 'x',
        priority: 1.5,
        probability: 150,
        future_flag: true,
        scope: { recursion_max: 1, recursion_only: 2 },
      }),
      'lorebook',
    );
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.errors).toContain('priority: Priority must be a whole number');
      expect(invalid.errors).toContain('probability: Chance must be a number between 0 and 100');
      expect(invalid.errors).toContain('scope.recursion_only: This is deeper than the max recursion depth');
      expect(invalid.errors).toContain(
        'match.keyword.list: An entry that joins only by recursion needs a keyword',
      );
    }
  });

  it('fills defaults for omitted fields and preserves unknowns on valid parse', () => {
    const parsed = parseSpecJson(
      JSON.stringify({ description: 'x', future_flag: true }),
      'lorebook',
      'Entry',
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.spec.priority).toBe(1000);
      expect(parsed.spec.future_flag).toBe(true);
      expect(parsed.spec.match.match_turns).toBe(DEFAULT_MATCH_TURNS);
      expect(parsed.spec.match.match_token_window).toBe(DEFAULT_MATCH_TOKEN_WINDOW);
    }
  });
});

describe('dirty helpers and form output', () => {
  it('entryFormDirty compares trimmed keys and deep {key, spec}; key order is ignored', () => {
    const first = normalizeLoreSpec(
      { description: 'a', future: { x: 1, y: 2 } },
      'lorebook',
    );
    const second = normalizeLoreSpec(
      { description: 'a', future: { y: 2, x: 1 } },
      'lorebook',
    );
    expect(entryFormDirty({ key: 'Entry', spec: first }, { key: ' Entry ', spec: second })).toBe(
      false,
    );
    expect(
      entryFormDirty(
        { key: 'Entry', spec: normalizeLoreSpec({ description: 'b' }, 'lorebook') },
        { key: 'Entry', spec: first },
      ),
    ).toBe(true);
    expect(entryFormDirty({ key: 'Other', spec: first }, { key: 'Entry', spec: first })).toBe(
      true,
    );
    expect(
      entryFormDirty(
        { key: 'Entry', spec: normalizeLoreSpec({ description: 'a', future: { x: 2 } }, 'lorebook') },
        { key: 'Entry', spec: first },
      ),
    ).toBe(true);
  });

  it('entryRecordsDirty compares normalized output against raw baseline under the variant', () => {
    const baseline: EntryEditorValue = {
      key: '  Entry  ',
      spec: { description: 'a', future: { x: 1 } },
    };
    const output = entryFormOutput(baseline, 'lorebook');
    expect(output.key).toBe('Entry');
    expect(output.spec.priority).toBe(1000);
    expect(output.spec.future).toEqual({ x: 1 });
    expect(entryRecordsDirty(output, baseline, 'lorebook')).toBe(false);
    expect(entryRecordsDirty(output, baseline)).toBe(true);

    const changedDescription = entryFormOutput(
      { key: 'Entry', spec: { description: 'b', future: { x: 1 } } },
      'lorebook',
    );
    expect(entryRecordsDirty(changedDescription, baseline, 'lorebook')).toBe(true);

    const changedUnknown = entryFormOutput(
      { key: 'Entry', spec: { description: 'a', future: { x: 2 } } },
      'lorebook',
    );
    expect(entryRecordsDirty(changedUnknown, baseline, 'lorebook')).toBe(true);

    const changedKey = entryFormOutput(
      { key: 'Renamed', spec: { description: 'a', future: { x: 1 } } },
      'lorebook',
    );
    expect(entryRecordsDirty(changedKey, baseline, 'lorebook')).toBe(true);
  });

  it('variant defaults participate in output normalization for character-block notes', () => {
    const output = entryFormOutput(
      { key: ' notes ', spec: { description: 'secret' } },
      'character-block',
    );
    expect(output.key).toBe('notes');
    expect(output.spec.transient).toBe(true);
    expect(output.spec.surfaces).toEqual(['user']);
    expect(output.spec.match.keyword.list).toEqual(['{{self}}']);
    const baseline: EntryEditorValue = { key: 'notes', spec: { description: 'secret' } };
    expect(entryRecordsDirty(output, baseline, 'character-block')).toBe(false);
    expect(
      validateEntryForm(specWith(variantDefaults('lorebook'), { description: '' }), 'lorebook'),
    ).toHaveProperty('description');
  });
});

describe('probability gate, stay and cooldown', () => {
  it('omits the off values, keeps set ones and validates them', () => {
    const off = normalizeLoreSpec({ probability_gate: false, sticky: 0, cooldown: 0 }, 'lorebook');
    expect(off).not.toHaveProperty('probability_gate');
    expect(off).not.toHaveProperty('cooldown');
    expect(off).not.toHaveProperty('sticky');
    const on = normalizeLoreSpec({ probability: 50, probability_gate: true, sticky: 2, cooldown: 3 }, 'lorebook');
    expect(on).toMatchObject({ probability_gate: true, sticky: 2, cooldown: 3 });

    const spec = { description: 'd', probability_gate: true, sticky: 1.5, cooldown: -1 };
    const errors = validateEntryForm({ key: 'k', spec } as never, 'lorebook');
    expect(errors.probability_gate).toBe('Rolling probability first needs a chance');
    expect(errors.cooldown).toContain('0 or more');
    expect(errors.sticky).toContain('0 or more');
  });
});

describe('entryIsTransient', () => {
  it.each([
    [{}, false],
    [{ probability: 50 }, false],
    [{ transient: true }, true],
    [{ cooldown: 2 }, false],
    [{ probability: 50, cooldown: 2 }, true],
    [{ probability: 50, probability_gate: true }, true],
  ])('%j -> %s', (spec, expected) => {
    expect(entryIsTransient(normalizeLoreSpec({ description: 'x', ...spec }, 'lorebook'))).toBe(expected);
  });
});

describe('entryJoinSentence', () => {
  const keyword = (...list: string[]) => ({ match: { keyword: { list } } });
  it.each([
    ['Always on: it joins every turn.', {}],
    ['Always on: it joins every turn.', { on_turn_count: 1, ...keyword('storm') }],
    ['Triggers are off, so it never joins.', { enabled: false }],
    ['Joins every 3 turns, when "storm" or "ship" comes up or by a 30% chance.', { on_turn_count: 3, probability: 30, ...keyword('storm', 'ship') }],
    ['Joins when "a", "b" or 2 more comes up.', keyword('a', 'b', 'c', 'd')],
    ['Never joins: a 0% chance is its only trigger.', { probability: 0 }],
    ['Joins by a 30% chance.', { probability: 30, probability_gate: true }],
    ['Never joins: a 0% chance is rolled first.', { probability: 0, probability_gate: true, ...keyword('storm') }],
    ['Rolls a 30% chance first. If it passes, joins when "storm" comes up. Then it stays out for 1 turn.', { probability: 30, probability_gate: true, cooldown: 1, ...keyword('storm') }],
    ['Joins only by recursion, when "storm" comes up in an entry that joined.', { scope: { recursion_only: 1 }, ...keyword('storm') }],
    ['Joins whenever it can. Then it stays out for 2 turns.', { transient: true, cooldown: 2 }],
    ['Always on: it joins every turn.', { cooldown: 2 }],
    ['Always on: it joins every turn.', { transient: true, sticky: 2 }],
    ['Joins when "storm" comes up. Then it stays for 1 more turn, and after that stays out for 2 turns.', { transient: true, sticky: 1, cooldown: 2, ...keyword('storm') }],
  ])('%s', (sentence, spec) => {
    expect(entryJoinSentence(normalizeLoreSpec({ description: 'x', ...spec }, 'lorebook'))).toBe(sentence);
  });
});

describe('entry-form relevance', () => {
  it('keeps relevance only when it is on, and says so in the join sentence', () => {
    const off = normalizeLoreSpec({ description: 'x', match: { relevance: false } }, 'lorebook');
    expect('relevance' in off.match).toBe(false);
    const on = normalizeLoreSpec({ description: 'x', match: { relevance: true } }, 'lorebook');
    expect(on.match.relevance).toBe(true);
    expect(entryJoinSentence(on)).toBe('Joins when the recent messages are about it.');
  });
});
