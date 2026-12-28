import { describe, expect, it } from 'vitest';
import type { ConnectionDTO, RuleSet } from '@/contracts/wire.generated';
import {
  CHAT_NAME_MAX_LENGTH,
  CHAT_SETTING_DEFS,
  chatSettingDef,
  chatTabDefs,
  chatTabKeys,
  clearSettingOverride,
  cloneSettingsValues,
  dirtySettingKeys,
  extractChatRegexRules,
  instructionToggles,
  withToggle,
  formatNumberInput,
  hasOverride,
  initialSettingsDraft,
  isSettingDirty,
  nextSettingsExpectedRevision,
  normalizeChatName,
  normalizeRefArray,
  parseBooleanMapInput,
  parseIntegerInput,
  parseNumberInput,
  parseSettingDraftValue,
  regexDisabledIds,
  settingsDraftDiff,
  toggleRegexRuleDisabled,
  validateChatName,
  validateSettingValue,
  validateSettingsDraft,
} from '../chat-settings-helpers';

const ALL_KEYS = [
  'promptbook.refs',
  'context.settings.max_tokens',
  'context.settings.rebuild_turns',
  'scroll.lore.percent',
  'scroll.lore.tokens',
  'scroll.recall.max_tokens',
  'toggles.instructions',
  'toggles.promptbook',
  'actions.toggles.db',
  'actions.toggles.texts',
  'history.main_turns',
  'history.older_turns',
  'history.main_images',
  'history.older_images',
  'expressions.mode',
  'chat.internet_pictures',
  'image.connection_id',
  'image.text_connection_id',
  'image.style',
  'image.auto_every',
  'image.auto_max',
  'image.auto_turns',
  'image.auto_rest',
  'image.auto_per_speaker',
  'image.scene_backgrounds',
  'image.max_tokens',
  'image.max_turns',
  'image.width',
  'image.height',
  'image.steps',
  'image.cfg',
  'speech.connection_id',
  'speech.read',
  'speech.narrator_voice',
  'regex.disabled',
];

const CONNECTIONS = [
  { id: 'img-1', type: 'image', name: 'Images', model: '' },
  { id: 'chat-1', type: 'chat', name: 'Chat', model: 'model-a' },
] as unknown as ConnectionDTO[];

describe('chat-settings-helpers registry', () => {
  it('declares exactly the editable keys with per-tab key lists', () => {
    expect(CHAT_SETTING_DEFS.map((def) => def.key)).toEqual(ALL_KEYS);
    expect(chatTabKeys('general')).toEqual([
      'promptbook.refs',
      'context.settings.max_tokens',
      'context.settings.rebuild_turns',
      'scroll.lore.percent',
      'scroll.lore.tokens',
      'scroll.recall.max_tokens',
      'toggles.instructions',
      'toggles.promptbook',
      'actions.toggles.db',
      'actions.toggles.texts',
      'expressions.mode',
      'chat.internet_pictures',
    ]);
    expect(chatTabKeys('history')).toEqual([
      'history.main_turns',
      'history.older_turns',
      'history.main_images',
      'history.older_images',
    ]);
    expect(chatTabKeys('images')).toEqual([
      'image.connection_id',
      'image.text_connection_id',
      'image.style',
      'image.auto_every',
      'image.auto_max',
      'image.auto_turns',
      'image.auto_rest',
      'image.auto_per_speaker',
      'image.scene_backgrounds',
      'image.max_tokens',
      'image.max_turns',
      'image.width',
      'image.height',
      'image.steps',
      'image.cfg',
    ]);
    expect(chatTabKeys('speech')).toEqual([
      'speech.connection_id',
      'speech.read',
      'speech.narrator_voice',
    ]);
    expect(chatTabKeys('regex')).toEqual(['regex.disabled']);
    expect(chatTabDefs('history').every((def) => def.section === 'history')).toBe(true);

    const keys = new Set(CHAT_SETTING_DEFS.map((def) => def.key));
    for (const hidden of [
      'universe_id',
      'scenario',
      'greetings',
      'greeting_index',
      'lorebook.refs',
      'connection_id',
      'party.enabled',
      'party.response_connection_id',
      'party.generation_connection_id',
    ]) {
      expect(keys.has(hidden)).toBe(false);
    }
  });

  it('declares types, bounds, refs, and bool-map hints', () => {
    expect(chatSettingDef('context.settings.max_tokens')).toMatchObject({ type: 'int', min: 1 });
    expect(chatSettingDef('context.settings.rebuild_turns')).toMatchObject({
      type: 'int',
      min: 0,
    });
    expect(chatSettingDef('toggles.instructions')?.type).toBe('bool-map');
    expect(chatSettingDef('actions.toggles.db')?.type).toBe('bool');
    expect(chatSettingDef('image.connection_id')?.connectionKind).toBe('any');
    expect(chatSettingDef('image.text_connection_id')?.connectionKind).toBe('chat');
    expect(chatSettingDef('speech.connection_id')?.connectionKind).toBe('tts');
    expect(chatSettingDef('image.cfg')?.type).toBe('float-positive');
    expect(chatSettingDef('history.main_turns')).toMatchObject({ type: 'int', min: 1 });
    expect(chatSettingDef('regex.disabled')?.type).toBe('string-array');
    expect(chatSettingDef('promptbook.refs')?.type).toBe('ref-array');
    expect(chatSettingDef('nope')).toBeUndefined();
  });
});

describe('draft initialization and cloning', () => {
  it('copies only registered keys and deep-clones mutable values', () => {
    const source: Record<string, unknown> = {
      'context.settings.max_tokens': 512,
      'history.main_turns': 4,
      'toggles.instructions': { a: true },
      'promptbook.refs': ['p1', 'p2'],
      'regex.disabled': ['r2'],
      universe_id: 'u1',
      scenario: 'night',
      greetings: ['hi'],
      greeting_index: 0,
      'lorebook.refs': ['lb1'],
      connection_id: 'chat-1',
      unknown_key: 'x',
    };
    const draft = initialSettingsDraft(source);
    expect(draft).toEqual({
      'context.settings.max_tokens': 512,
      'history.main_turns': 4,
      'toggles.instructions': { a: true },
      'promptbook.refs': ['p1', 'p2'],
      'regex.disabled': ['r2'],
    });
    (source['promptbook.refs'] as string[]).push('p3');
    (source['toggles.instructions'] as Record<string, boolean>).a = false;
    (source['regex.disabled'] as string[]).push('r3');
    expect(draft['promptbook.refs']).toEqual(['p1', 'p2']);
    expect(draft['toggles.instructions']).toEqual({ a: true });
    expect(draft['regex.disabled']).toEqual(['r2']);
    expect(initialSettingsDraft(null)).toEqual({});
    expect(initialSettingsDraft(undefined)).toEqual({});
  });

  it('cloneSettingsValues drops undefined and clones nested values', () => {
    const values = { a: 'x', b: ['y'], c: { d: true }, e: undefined };
    const cloned = cloneSettingsValues(values);
    expect(cloned).toEqual({ a: 'x', b: ['y'], c: { d: true } });
    expect(cloned.b).not.toBe(values.b);
    expect(cloned.c).not.toBe(values.c);
  });
});

describe('override state helpers', () => {
  it('detects presence and clears without mutating the source map', () => {
    const values: Record<string, unknown> = { a: 1, b: undefined };
    expect(hasOverride('a', values)).toBe(true);
    expect(hasOverride('b', values)).toBe(false);
    expect(hasOverride('missing', values)).toBe(false);
    expect(hasOverride('a', null)).toBe(false);

    const cleared = clearSettingOverride({ a: 1, b: 2 }, 'a');
    expect(cleared).toEqual({ b: 2 });
    expect(hasOverride('a', cleared)).toBe(false);
    expect(hasOverride('a', { a: 1 })).toBe(true);
  });
});

describe('dirty checks and draft diff', () => {
  it('compares canonical values (typed vs raw input strings, trimmed strings, bool-map keys)', () => {
    const baseline = {
      'context.settings.max_tokens': 512,
      'image.style': ' ink ',
      'toggles.instructions': { a: true, b: false },
      'promptbook.refs': ['p1'],
      'actions.toggles.db': true,
    };
    expect(isSettingDirty('context.settings.max_tokens', baseline, { ...baseline, 'context.settings.max_tokens': '512' })).toBe(false);
    expect(isSettingDirty('image.style', baseline, { ...baseline, 'image.style': ' ink ' })).toBe(false);
    expect(
      isSettingDirty('toggles.instructions', baseline, {
        'toggles.instructions': '{"b":false,"a":true}',
      } as Record<string, unknown>),
    ).toBe(false);
    expect(isSettingDirty('history.main_turns', {}, { 'history.main_turns': 3 })).toBe(true);
    expect(isSettingDirty('history.main_turns', { 'history.main_turns': 3 }, {})).toBe(true);
    expect(isSettingDirty('history.main_turns', {}, {})).toBe(false);
    expect(isSettingDirty('context.settings.max_tokens', baseline, { ...baseline, 'context.settings.max_tokens': 'abc' })).toBe(true);
    expect(dirtySettingKeys(baseline, baseline)).toEqual([]);
    expect(
      dirtySettingKeys(baseline, {
        ...baseline,
        'context.settings.max_tokens': '1024',
        'promptbook.refs': ['p1', 'p2'],
      }),
    ).toEqual(['promptbook.refs', 'context.settings.max_tokens']);
  });

  it('builds patch and clear maps for changed, new, removed, and unchanged keys', () => {
    const baseline = {
      'context.settings.max_tokens': 512,
      'toggles.instructions': { a: true },
      'image.style': 'ink',
      'promptbook.refs': ['p1'],
      'regex.disabled': ['r1'],
      'actions.toggles.db': true,
    };
    const draft: Record<string, unknown> = {
      'context.settings.max_tokens': '1024',
      'toggles.instructions': '{"a":false,"b":true}',
      'image.style': ' ink ',
      'promptbook.refs': [' p1 ', 'p3', 'p3'],
      'actions.toggles.db': true,
      // regex.disabled removed -> clear
    };
    expect(settingsDraftDiff(baseline, draft)).toEqual({
      patch: {
        'context.settings.max_tokens': 1024,
        'toggles.instructions': { a: false, b: true },
        'promptbook.refs': ['p1', 'p3'],
      },
      clear: ['regex.disabled'],
    });

    expect(settingsDraftDiff({}, { 'history.main_turns': '3', 'image.cfg': '7.5' })).toEqual({
      patch: { 'history.main_turns': 3, 'image.cfg': 7.5 },
      clear: [],
    });
    expect(settingsDraftDiff({ 'promptbook.refs': ['p1'] }, { 'promptbook.refs': [] })).toEqual({
      patch: { 'promptbook.refs': [] },
      clear: [],
    });
    expect(settingsDraftDiff({}, {})).toEqual({ patch: {}, clear: [] });
    expect(settingsDraftDiff({ 'history.main_turns': 3 }, { 'history.main_turns': 3 })).toEqual({
      patch: {},
      clear: [],
    });
  });

  it('ignores invalid and unknown draft keys in the patch', () => {
    const baseline = { 'history.main_turns': 3 };
    const diff = settingsDraftDiff(baseline, {
      'history.main_turns': '0',
      'context.settings.max_tokens': 'abc',
      'image.cfg': '-1',
      'toggles.promptbook': '{"a":1}',
      unknown_key: 'x',
    } as Record<string, unknown>);
    expect(diff).toEqual({ patch: {}, clear: [] });
  });
});

describe('validation', () => {
  it('validates integers and positive floats', () => {
    for (const bad of ['', '   ', 'abc', '1.5', 'NaN', NaN, 0, -1, '0']) {
      expect(validateSettingValue('context.settings.max_tokens', bad)).not.toBeNull();
    }
    expect(validateSettingValue('context.settings.max_tokens', '12')).toBeNull();
    expect(validateSettingValue('context.settings.max_tokens', 1)).toBeNull();
    expect(validateSettingValue('context.settings.rebuild_turns', 0)).toBeNull();
    expect(validateSettingValue('context.settings.rebuild_turns', '0')).toBeNull();
    expect(validateSettingValue('context.settings.rebuild_turns', -1)).not.toBeNull();
    const cfgError = validateSettingValue('image.cfg', 0);
    expect(cfgError).toContain('greater than 0');
    for (const bad of [0, '0', -2.5, '', 'abc', NaN, Infinity]) {
      expect(validateSettingValue('image.cfg', bad)).not.toBeNull();
    }
    expect(validateSettingValue('image.cfg', 0.5)).toBeNull();
    expect(validateSettingValue('image.cfg', '1.25')).toBeNull();
    expect(parseSettingDraftValue('image.cfg', ' 7.5 ')).toEqual({ ok: true, value: 7.5 });
  });

  it('validates booleans and bool-map objects/JSON strings', () => {
    expect(validateSettingValue('actions.toggles.db', true)).toBeNull();
    expect(validateSettingValue('actions.toggles.db', false)).toBeNull();
    for (const bad of ['true', 1, null, undefined, ['true']]) {
      expect(validateSettingValue('actions.toggles.db', bad)).not.toBeNull();
    }
    expect(validateSettingValue('toggles.instructions', { a: true, b: false })).toBeNull();
    expect(validateSettingValue('toggles.instructions', '{"a":true}')).toBeNull();
    for (const bad of [{ a: 1 }, [true], 'not json', '', null, true, '{"a":true} trailing']) {
      expect(validateSettingValue('toggles.instructions', bad)).not.toBeNull();
    }
    expect(parseSettingDraftValue('toggles.instructions', '{"a":true,"b":false}')).toEqual({
      ok: true,
      value: { a: true, b: false },
    });
  });

  it('validates and normalizes ref/string arrays and strings', () => {
    expect(normalizeRefArray([' a ', 'b', 'a', ''])).toEqual(['a', 'b']);
    expect(parseSettingDraftValue('promptbook.refs', [' p1 ', 'p2', 'p1', ''])).toEqual({
      ok: true,
      value: ['p1', 'p2'],
    });
    expect(validateSettingValue('promptbook.refs', ['p1', 2])).not.toBeNull();
    expect(validateSettingValue('promptbook.refs', 'p1')).not.toBeNull();
    expect(validateSettingValue('regex.disabled', ['r1', 'r1', ' '])).toBeNull();
    expect(validateSettingValue('regex.disabled', ['r1', null])).not.toBeNull();
    expect(parseSettingDraftValue('regex.disabled', ['r1', 'r1', ' '])).toEqual({
      ok: true,
      value: ['r1'],
    });
    expect(validateSettingValue('image.style', ' ink ')).toBeNull();
    expect(parseSettingDraftValue('image.style', ' ink ')).toEqual({ ok: true, value: 'ink' });
    expect(validateSettingValue('image.style', 5)).not.toBeNull();
    expect(validateSettingValue('unknown.key', 'x')).toContain('Unknown setting');
  });

  it('validates connection references only when connections are supplied', () => {
    expect(validateSettingValue('image.connection_id', 'any-id')).toBeNull();
    expect(
      validateSettingValue('image.connection_id', 'img-1', { connections: CONNECTIONS }),
    ).toBeNull();
    expect(
      validateSettingValue('image.connection_id', 'ghost', { connections: CONNECTIONS }),
    ).toContain('not available');
    expect(
      validateSettingValue('image.text_connection_id', 'chat-1', { connections: CONNECTIONS }),
    ).toBeNull();
    expect(
      validateSettingValue('image.text_connection_id', 'img-1', { connections: CONNECTIONS }),
    ).toContain('chat connection');
    expect(
      validateSettingValue('image.connection_id', '', { connections: CONNECTIONS }),
    ).toBeNull();
  });

  it('collects errors for invalid registered draft keys and ignores unknown keys', () => {
    const errors = validateSettingsDraft(
      {
        'history.main_turns': '0',
        'context.settings.max_tokens': '12',
        'image.cfg': '0',
        'image.connection_id': 'ghost',
        'toggles.promptbook': '{"a":1}',
        'regex.disabled': ['r1', 'r2'],
        unknown_key: 'ignored',
      } as Record<string, unknown>,
      { connections: CONNECTIONS },
    );
    expect(Object.keys(errors).sort()).toEqual(
      [
        'history.main_turns',
        'image.cfg',
        'image.connection_id',
        'toggles.promptbook',
      ].sort(),
    );
    expect(errors['history.main_turns']).toContain('at least 1');
  });

  it('validates and normalizes chat names', () => {
    expect(normalizeChatName('  New name  ')).toBe('New name');
    expect(validateChatName('   ')).toBe('Chat name is required');
    expect(validateChatName('')).toBe('Chat name is required');
    expect(validateChatName('  ok  ')).toBeNull();
    expect(validateChatName('x'.repeat(CHAT_NAME_MAX_LENGTH))).toBeNull();
    expect(validateChatName('x'.repeat(CHAT_NAME_MAX_LENGTH + 1))).toContain('200');
  });
});

describe('input coercion helpers and expected revision', () => {
  it('parses/format numbers and bool maps', () => {
    expect(parseNumberInput('')).toBeNull();
    expect(parseNumberInput('   ')).toBeNull();
    expect(parseNumberInput(NaN)).toBeNull();
    expect(parseNumberInput('NaN')).toBeNull();
    expect(parseNumberInput(Infinity)).toBeNull();
    expect(parseNumberInput('inf')).toBeNull();
    expect(parseNumberInput('12.5')).toBe(12.5);
    expect(parseNumberInput(3)).toBe(3);
    expect(parseIntegerInput('1.5')).toBeNull();
    expect(parseIntegerInput('1e2')).toBeNull();
    expect(parseIntegerInput(' 42 ')).toBe(42);
    expect(parseIntegerInput(-3)).toBe(-3);
    expect(parseBooleanMapInput('{"a":true}')).toEqual({ a: true });
    expect(parseBooleanMapInput({ a: true })).toEqual({ a: true });
    expect(parseBooleanMapInput('{"a":1}')).toBeNull();
    expect(parseBooleanMapInput('')).toBeNull();
    expect(parseBooleanMapInput('not json')).toBeNull();
    expect(formatNumberInput(5)).toBe('5');
    expect(formatNumberInput(' 7 ')).toBe(' 7 ');
    expect(formatNumberInput(undefined)).toBe('');
  });

  it('computes the next expected revision as the max valid revision', () => {
    expect(nextSettingsExpectedRevision()).toBe(0);
    expect(nextSettingsExpectedRevision(null, undefined, NaN)).toBe(0);
    expect(nextSettingsExpectedRevision(3, 7, 5)).toBe(7);
    expect(nextSettingsExpectedRevision(11, 2, -4)).toBe(11);
  });
});

describe('regex rule extraction and toggles', () => {
  it('extracts card rules before profile rules with request then response order', () => {
    const cardRegex = {
      request: [
        { id: 'c-req', name: 'Card request', find: 'foo', replace: '' },
        { id: 'legacy:old-card', name: 'Legacy card', find: 'x', replace: '' },
        { id: '   ', name: 'Blank card', find: 'x', replace: '' },
        null,
      ],
      response: [{ id: 'c-res', name: 'Card response', note: 'Card note', find: 'bar', replace: '' }],
    };
    const profileRules = {
      request: [
        { id: 'p-req', name: '', find: 'baz', replace: '' },
        { id: 'p-req', name: 'Duplicate', find: 'dup', replace: '' },
        { id: 'legacy:old-profile', name: 'Legacy profile', find: 'x', replace: '' },
        { name: 'No id', find: 'x', replace: '' },
        { id: 42, name: 'Number id', find: 'x', replace: '' },
      ],
      response: [
        { id: 'p-res', name: 'Profile response', find: 'a'.repeat(60), replace: '' },
      ],
    } as unknown as RuleSet;

    const rules = extractChatRegexRules(profileRules, cardRegex);
    expect(rules.map((rule) => [rule.id, rule.set])).toEqual([
      ['c-req', 'request'],
      ['c-res', 'response'],
      ['p-req', 'request'],
      ['p-res', 'response'],
    ]);
    expect(rules[0]).toEqual({
      id: 'c-req',
      name: 'Card request',
      set: 'request',
      summary: 'foo',
    });
    expect(rules[1]).toEqual({
      id: 'c-res',
      name: 'Card response',
      set: 'response',
      summary: 'Card note',
    });
    expect(rules[2]).toEqual({
      id: 'p-req',
      name: 'p-req',
      set: 'request',
      summary: 'baz',
    });
    expect(rules[3]?.summary).toBe(`${'a'.repeat(45)}...`);
  });

  it('defensively ignores malformed card/profile shapes', () => {
    expect(extractChatRegexRules(null, null)).toEqual([]);
    const rule = { id: 'mood', name: 'Mood', find: 'x', replace: '', enabled: true, targets: ['to_party_response'] };
    const members = ['a', 'b'].map((id) => ({ id, name: id.toUpperCase(), data: { regex: { response: [rule] } } as never }));
    expect(extractChatRegexRules(null, null, members).map((item) => [item.id, item.owner])).toEqual([['a/mood', 'A'], ['b/mood', 'B']]);
    expect(extractChatRegexRules(null, { response: [{ id: 'a', find: 'x', enabled: false }, { id: 'b', find: 'y' }] }).map((rule) => rule.off)).toEqual([true, undefined]);
    expect(extractChatRegexRules(undefined, 'bad')).toEqual([]);
    expect(extractChatRegexRules(undefined, ['not-an-object'])).toEqual([]);
    expect(extractChatRegexRules(undefined, { request: 'nope', response: [1, 'x'] })).toEqual([]);
    const rules = extractChatRegexRules(undefined, {
      request: [{ id: 'c1', name: 'Only card' }],
    });
    expect(rules).toEqual([{ id: 'c1', name: 'Only card', set: 'request' }]);
  });

  it('reads disabled ids and toggles rule ids deterministically', () => {
    expect(regexDisabledIds({ 'regex.disabled': [' r1 ', 'r2', 'r1', 5] })).toEqual(['r1', 'r2']);
    expect(regexDisabledIds({ 'regex.disabled': 'r1' })).toEqual([]);
    expect(regexDisabledIds(null)).toEqual([]);

    expect(toggleRegexRuleDisabled(undefined, 'r1', true)).toEqual(['r1']);
    expect(toggleRegexRuleDisabled(['r1'], 'r1', true)).toEqual(['r1']);
    expect(toggleRegexRuleDisabled(['r1', 'r2'], 'r1', false)).toEqual(['r2']);
    expect(toggleRegexRuleDisabled(['r1'], 'r2', false)).toEqual(['r1']);
    expect(toggleRegexRuleDisabled(['r1'], '', true)).toEqual(['r1']);
  });
});

describe('instruction set switches', () => {
  it('lists the optional sets once with what the card says', () => {
    expect(
      instructionToggles([
        { name: 'Weather', default_toggle: false },
        { name: 'Style', default_toggle: true, instructions: 'Short.' },
        // The server leaves out what is off.
        { name: 'Seasons' },
        { name: 'Rules', required: true },
        { name: 'Style', default_toggle: true, instructions: 'Short.' },
        { name: 'Table', scope: ['party', 'free-form'] },
        {},
      ], 'story'),
    ).toEqual([
      { name: 'Weather', initial: false },
      { name: 'Style', initial: true, text: 'Short.' },
      { name: 'Seasons', initial: false },
    ]);
  });

  it('keeps only what differs from the card', () => {
    expect(withToggle(null, 'Style', false, true)).toEqual({ Style: false });
    expect(withToggle({ Style: false, Weather: true }, 'Style', true, true)).toEqual({ Weather: true });
    expect(withToggle({ Style: false }, 'Style', true, true)).toBeNull();
    expect(withToggle('{"Weather": true}', 'Style', false, true)).toEqual({ Weather: true, Style: false });
  });
});
