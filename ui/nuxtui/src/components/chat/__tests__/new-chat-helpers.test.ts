import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CHAT_NAME,
  buildGreetingOptions,
  buildNewChatPayload,
  clampGreetingIndex,
  preselectConnection,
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

  it('extracts scenario greetings and builds labeled options', () => {
    expect(scenarioGreetings({ greetings: ['Hello there', 2, 'Welcome'] })).toEqual([
      'Hello there',
      '',
      'Welcome',
    ]);
    expect(scenarioGreetings(null)).toEqual([]);
    expect(scenarioGreetings({})).toEqual([]);
    expect(scenarioGreetings('nope')).toEqual([]);

    const options = buildGreetingOptions(['Hello there', '', 'A'.repeat(80)]);
    expect(options[0]).toEqual({ label: 'Greeting 1: Hello there', value: 0 });
    expect(options[1]).toEqual({ label: 'Greeting 2', value: 1 });
    expect(options[2]?.label.startsWith('Greeting 3: ')).toBe(true);
    expect(options[2]?.label.endsWith('...')).toBe(true);
    expect(options[2]?.label.length).toBeLessThanOrEqual('Greeting 3: '.length + 48);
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

describe('new chat connection preselection', () => {
  it('preselects only a valid loaded chat profile default and never falls back', () => {
    const many = [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }];
    expect(preselectConnection({ connections: many, profileDefaultId: 'c2' })).toBe('c2');
    expect(preselectConnection({ connections: many, profileDefaultId: '  c3  ' })).toBe('c3');
    expect(preselectConnection({ connections: many, profileDefaultId: 'missing' })).toBe('');
    expect(preselectConnection({ connections: many, profileDefaultId: null })).toBe('');
    expect(preselectConnection({ connections: many, profileDefaultId: '   ' })).toBe('');
    expect(preselectConnection({ connections: many })).toBe('');
    expect(preselectConnection({ connections: [{ id: 'only' }] })).toBe('');
    expect(
      preselectConnection({ connections: [{ id: 'only' }], profileDefaultId: 'only' }),
    ).toBe('only');
    expect(
      preselectConnection({ connections: [{ id: 'only' }], profileDefaultId: 'other' }),
    ).toBe('');
    expect(preselectConnection({ connections: [], profileDefaultId: 'c1' })).toBe('');
    expect(preselectConnection({ connections: [] })).toBe('');
  });

  it('rejects a profile default that names a non-chat connection', () => {
    const connections = [
      { id: 'chat-1', type: 'chat' },
      { id: 'image-1', type: 'image' },
    ];
    expect(preselectConnection({ connections, profileDefaultId: 'image-1' })).toBe('');
    expect(preselectConnection({ connections, profileDefaultId: 'chat-1' })).toBe('chat-1');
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
