import { describe, expect, it } from 'vitest';
import {
  NO_SCENARIO_VALUE,
  buildScenarioOptions,
  DEFAULT_CHAT_NAME,
  buildNewChatPayload,
  clampGreetingIndex,
  defaultPersonaId,
  scenarioGreetings,
  scenarioSwitchEffect,
  uniqueScenarioNames,
} from '../new-chat-helpers';

describe('new chat scenario/greeting helpers', () => {
  it('predicts what a scenario switch does to the rows', () => {
    const opener = { id: 'a', position: 1, origin: 'greeting' };
    const reply = { id: 'b', position: 2, origin: 'model' };
    expect(scenarioSwitchEffect([opener, reply], false)).toBe('none');
    expect(scenarioSwitchEffect([], true)).toBe('open');
    expect(scenarioSwitchEffect([opener], true)).toBe('replace');
    expect(scenarioSwitchEffect([reply, opener], true)).toBe('append');
    expect(scenarioSwitchEffect([{ ...opener, position: 3 }, reply], true)).toBe('replace');
  });

  it('starts with the profile persona, else the last one, and passes over one that is gone', () => {
    const sheets = [{ id: 'a' }, { id: 'b' }];
    expect(defaultPersonaId('a', 'b', sheets)).toBe('a');
    expect(defaultPersonaId('gone', 'b', sheets)).toBe('b');
    expect(defaultPersonaId(undefined, 'gone', sheets)).toBe('');
  });

  it('reads the greeting texts of a scenario', () => {
    expect(scenarioGreetings({ greetings: ['Hello there', 2, 'Welcome'] })).toEqual([
      'Hello there',
      '',
      'Welcome',
    ]);
    expect(scenarioGreetings(null)).toEqual([]);
    expect(scenarioGreetings({})).toEqual([]);
    expect(scenarioGreetings('nope')).toEqual([]);

  });

  it('dedupes and filters scenario names while preserving card order', () => {
    const scenarios = [
      { name: 'night', greetings: ['one'] },
      { name: 'night', greetings: ['duplicate dropped'] },
      { name: '  ' },
      { greeting: 'missing name' },
      null,
      'raw',
      { name: 'dawn' },
    ];
    expect(uniqueScenarioNames(scenarios)).toEqual(['night', 'dawn']);
    expect(uniqueScenarioNames(null)).toEqual([]);
    expect(uniqueScenarioNames('nope')).toEqual([]);
    expect(uniqueScenarioNames(undefined)).toEqual([]);
  });

  it('clamps greeting selection into the available range', () => {
    expect(clampGreetingIndex(undefined, 3)).toBe(0);
    expect(clampGreetingIndex(null, 3)).toBe(0);
    expect(clampGreetingIndex(2, 3)).toBe(2);
    expect(clampGreetingIndex(3, 3)).toBe(2);
    expect(clampGreetingIndex(99, 3)).toBe(2);
    expect(clampGreetingIndex(-1, 3)).toBe(0);
    expect(clampGreetingIndex(1.5, 3)).toBe(0);
    expect(clampGreetingIndex(1, 0)).toBe(0);
    expect(clampGreetingIndex(0, 1)).toBe(0);
  });
});

describe('new chat payload builder', () => {
  const base = {
    name: 'Chat',
    universeId: 'u1',
    scenario: 'night',
    connectionId: 'c1',
    promptbookRefs: ['pb'],
  };

  it('falls back to the client default name when blank or whitespace', () => {
    expect(buildNewChatPayload({ ...base, name: '' }).name).toBe(DEFAULT_CHAT_NAME);
    expect(buildNewChatPayload({ ...base, name: '   ' }).name).toBe('Untitled chat');
    expect(buildNewChatPayload({ ...base, name: '  My chat  ' }).name).toBe('My chat');
  });

  it('sends greeting_index only when a scenario has greetings and clamps it', () => {
    const greetings = ['A', 'B', 'C'];
    expect(buildNewChatPayload({ ...base, greetings, greetingIndex: 0 })).toEqual({
      name: 'Chat',
      universe_id: 'u1',
      scenario: 'night',
      connection_id: 'c1',
      promptbook_refs: ['pb'],
      universe_characters: [],
      universe_lorebook: true,
      greeting_index: 0,
    });
    expect(
      buildNewChatPayload({ ...base, greetings, greetingIndex: 2 }),
    ).toMatchObject({ greeting_index: 2 });
    expect(
      buildNewChatPayload({ ...base, greetings, greetingIndex: 99 }),
    ).toMatchObject({ greeting_index: 2 });
    expect(
      buildNewChatPayload({ ...base, greetings, greetingIndex: -4 }),
    ).toMatchObject({ greeting_index: 0 });
    expect(
      buildNewChatPayload({ ...base, greetings, greetingIndex: undefined }),
    ).toMatchObject({ greeting_index: 0 });
    expect(
      buildNewChatPayload({ ...base, scenario: '', greetings, greetingIndex: 2 }),
    ).not.toHaveProperty('greeting_index');
    expect(
      buildNewChatPayload({ ...base, scenario: null, greetings, greetingIndex: 2 }),
    ).not.toHaveProperty('greeting_index');
    expect(
      buildNewChatPayload({ ...base, greetings: [], greetingIndex: 2 }),
    ).not.toHaveProperty('greeting_index');
    expect(
      buildNewChatPayload({ ...base, greetings: undefined, greetingIndex: 1 }),
    ).not.toHaveProperty('greeting_index');
    expect(buildNewChatPayload({ ...base, scenario: '', greetings: [] })).toEqual({
      name: 'Chat',
      universe_id: 'u1',
      scenario: '',
      connection_id: 'c1',
      promptbook_refs: ['pb'],
      universe_characters: [],
      universe_lorebook: true,
    });
  });

  it('sends the party and universe choices', () => {
    expect(
      buildNewChatPayload({
        ...base,
        characterIds: ['ch1'],
        universeCharacters: ['mara'],
        universeLorebook: false,
      }),
    ).toMatchObject({
      party_character_ids: ['ch1'],
      universe_characters: ['mara'],
      universe_lorebook: false,
    });
  });

  it('sends lorebook_refs only when selected and copies ref arrays', () => {
    const promptbook = ['pb'];
    const lorebooks = ['lb1', 'lb2'];
    const payload = buildNewChatPayload({
      ...base,
      scenario: '',
      promptbookRefs: promptbook,
      lorebookRefs: lorebooks,
    });
    expect(payload).toEqual({
      name: 'Chat',
      universe_id: 'u1',
      scenario: '',
      connection_id: 'c1',
      promptbook_refs: ['pb'],
      lorebook_refs: ['lb1', 'lb2'],
      universe_characters: [],
      universe_lorebook: true,
    });
    expect(payload.promptbook_refs).not.toBe(promptbook);
    expect(payload.lorebook_refs).not.toBe(lorebooks);

    expect(
      buildNewChatPayload({
        ...base,
        scenario: '',
        promptbookRefs: [],
        lorebookRefs: [],
      }),
    ).not.toHaveProperty('lorebook_refs');
    expect(
      buildNewChatPayload({ ...base, scenario: '', promptbookRefs: [] }),
    ).not.toHaveProperty('lorebook_refs');
  });
});

it('a scenario of any name is told apart from no scenario', () => {
  const options = buildScenarioOptions([{ name: '__no_scenario__' }, { name: 'Dawn' }]);
  expect(options.filter((option) => option.value === NO_SCENARIO_VALUE)).toHaveLength(1);
});
