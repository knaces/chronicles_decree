import { describe, expect, it } from 'vitest';
import {
  buildChatCreatePayload,
  buildGreetingOptions,
  clampGreetingIndex,
  preselectLandingConnection,
  scenarioGreetings,
} from '../landing-helpers';

describe('landing greeting helpers', () => {
  it('extracts scenario greetings and builds labeled options', () => {
    expect(scenarioGreetings({ greetings: ['Hello there', 2, 'Welcome'] })).toEqual([
      'Hello there',
      '',
      'Welcome',
    ]);
    expect(scenarioGreetings(null)).toEqual([]);
    expect(scenarioGreetings({})).toEqual([]);
    const options = buildGreetingOptions(['Hello there', '', 'A'.repeat(80)]);
    expect(options[0]).toEqual({ label: 'Greeting 1: Hello there', value: 0 });
    expect(options[1]).toEqual({ label: 'Greeting 2', value: 1 });
    expect(options[2]?.label.startsWith('Greeting 3: ')).toBe(true);
    expect(options[2]?.label.endsWith('...')).toBe(true);
  });

  it('clamps greeting selection against the available greetings', () => {
    expect(clampGreetingIndex(undefined, 3)).toBe(0);
    expect(clampGreetingIndex(2, 3)).toBe(2);
    expect(clampGreetingIndex(3, 3)).toBe(0);
    expect(clampGreetingIndex(-1, 3)).toBe(0);
    expect(clampGreetingIndex(1.5, 3)).toBe(0);
    expect(clampGreetingIndex(1, 0)).toBe(0);
  });

  it('preselects only a valid profile default and never falls back', () => {
    const many = [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }];
    expect(preselectLandingConnection({ connections: many, profileDefaultId: 'c2' })).toBe('c2');
    expect(preselectLandingConnection({ connections: many, profileDefaultId: '  c3  ' })).toBe(
      'c3',
    );
    expect(preselectLandingConnection({ connections: many, profileDefaultId: 'missing' })).toBe('');
    expect(preselectLandingConnection({ connections: many, profileDefaultId: null })).toBe('');
    expect(preselectLandingConnection({ connections: many, profileDefaultId: '   ' })).toBe('');
    expect(preselectLandingConnection({ connections: many })).toBe('');
    expect(preselectLandingConnection({ connections: [{ id: 'only' }] })).toBe('');
    expect(preselectLandingConnection({ connections: [{ id: 'only' }], profileDefaultId: 'only' })).toBe(
      'only',
    );
    expect(preselectLandingConnection({ connections: [{ id: 'only' }], profileDefaultId: 'other' })).toBe(
      '',
    );
    expect(preselectLandingConnection({ connections: [], profileDefaultId: 'c1' })).toBe('');
    expect(preselectLandingConnection({ connections: [] })).toBe('');
  });

  it('sends greeting_index only when a scenario is selected and index is valid', () => {
    const base = {
      name: 'Chat',
      universeId: 'u1',
      scenario: 'night',
      connectionId: 'c1',
      promptbookRefs: ['pb'],
    };
    expect(buildChatCreatePayload({ ...base, greetingIndex: 0 })).toEqual({
      name: 'Chat',
      universe_id: 'u1',
      scenario: 'night',
      connection_id: 'c1',
      promptbook_refs: ['pb'],
      greeting_index: 0,
    });
    expect(buildChatCreatePayload({ ...base, greetingIndex: 2 })).toMatchObject({
      greeting_index: 2,
    });
    expect(buildChatCreatePayload({ ...base, scenario: '', greetingIndex: 2 })).toEqual({
      name: 'Chat',
      universe_id: 'u1',
      scenario: '',
      connection_id: 'c1',
      promptbook_refs: ['pb'],
    });
    expect(buildChatCreatePayload({ ...base, greetingIndex: null })).not.toHaveProperty(
      'greeting_index',
    );
    expect(buildChatCreatePayload({ ...base, greetingIndex: -1 })).not.toHaveProperty(
      'greeting_index',
    );
    expect(buildChatCreatePayload({ ...base, greetingIndex: 1.5 })).not.toHaveProperty(
      'greeting_index',
    );
  });

  it('sends lorebook_refs when lorebooks are selected', () => {
    const payload = buildChatCreatePayload({
      name: 'Chat',
      universeId: 'u1',
      scenario: '',
      connectionId: 'c1',
      promptbookRefs: ['pb'],
      lorebookRefs: ['lb1', 'lb2'],
    });
    expect(payload).toEqual({
      name: 'Chat',
      universe_id: 'u1',
      scenario: '',
      connection_id: 'c1',
      promptbook_refs: ['pb'],
      lorebook_refs: ['lb1', 'lb2'],
    });
    expect(
      buildChatCreatePayload({
        name: 'Chat',
        universeId: 'u1',
        scenario: '',
        connectionId: 'c1',
        promptbookRefs: [],
        lorebookRefs: [],
      }),
    ).not.toHaveProperty('lorebook_refs');
  });
});
