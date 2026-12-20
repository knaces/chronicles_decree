import { describe, expect, it } from 'vitest';
import type {
  Card,
  PromptbookEntry,
  QuickReply,
  Sheet,
} from '@/contracts/wire.generated';
import { entityDisplayName, isForeignConflict } from '@/shared/entities';
import {
  RESERVED_COMMAND_SHORTCUTS,
  adoptPromptbookEntry,
  adoptQuickReply,
  adoptUniverseCard,
  buildCharacterUpdateBody,
  buildPromptbookUpdateBody,
  buildQuickReplyUpdateBody,
  buildUniverseUpdateBody,
  canonicalPromptScope,
  characterDraftValueFromSheet,
  formatTagsText,
  moveArrayItem,
  normalizeQuickReplyShortcut,
  parseTagsText,
  promptbookDraftValueFromEntry,
  promptbookFieldErrors,
  quickReplyDraftValueFromEntry,
  quickReplyFieldErrors,
  uniqueName,
  universeDraftValueFromCard,
  validateCharacterDraftJson,
  validateQuickReplyShortcut,
  validateUniverseDraftJson,
} from '../editor-helpers';

function card(overrides: Partial<Card> = {}): Card {
  return {
    id: 'u1',
    name: '20260101_Alpha World',
    display_name: 'Alpha World',
    created_date: '2026-01-01',
    created_by: 'admin',
    version: '1.0',
    tags: ['tavern', 'city'],
    data: { note: 'note', future_key: { nested: true } } as Card['data'],
    fingerprint: 'fp',
    created_at: 1,
    updated_at: 1,
    revision: 3,
    ...overrides,
  };
}

function sheet(overrides: Partial<Sheet> = {}): Sheet {
  return {
    id: 'ch1',
    name: '20260101_Mara Vell',
    display_name: 'Mara Vell',
    created_date: '2026-01-01',
    created_by: 'admin',
    version: '1.0',
    tags: ['hero'],
    persona: true,
    data: {
      description: { description: 'Mara desc' },
      notes: { description: 'Mara notes' },
      entries: [{ key: 'E', position: 0, spec: { description: 'extra' } }],
      future_key: 'keep',
    } as Sheet['data'],
    fingerprint: 'fp',
    created_at: 1,
    updated_at: 1,
    revision: 2,
    ...overrides,
  };
}

function promptbook(overrides: Partial<PromptbookEntry> = {}): PromptbookEntry {
  return {
    id: 'pb1',
    name: 'director',
    display_name: 'Director',
    placement: 'instruction',
    text: 'Direct the scene.',
    scope: ['user', 'party'],
    created_by: 'admin',
    version: '1.0',
    tags: ['core'],
    fingerprint: 'fp',
    created_at: 1,
    updated_at: 1,
    revision: 2,
    ...overrides,
  };
}

function quickReply(overrides: Partial<QuickReply> = {}): QuickReply {
  return {
    id: 'q1',
    name: 'greet',
    display_name: 'Greet',
    shortcut: '/greet',
    text: 'Hello there',
    category: 'social',
    position: 0,
    created_by: 'admin',
    version: '1.0',
    tags: ['intro'],
    created_at: 1,
    updated_at: 1,
    revision: 2,
    ...overrides,
  };
}

describe('editor display / tag / list helpers', () => {
  it('extracts display names without duplicating the server date-code prefix', () => {
    expect(entityDisplayName({ display_name: ' Alpha ', name: '7L7_Alpha' })).toBe('Alpha');
    expect(entityDisplayName({ name: '7L7_Alpha' })).toBe('Alpha');
    // Names longer than the server prefix pattern are plain display fallbacks.
    expect(entityDisplayName({ name: '20260101_Alpha' })).toBe('20260101_Alpha');
    expect(entityDisplayName({ name: '7L7@_Duplicate' })).toBe('Duplicate');
    expect(entityDisplayName({ name: 'Plain' })).toBe('Plain');
    expect(entityDisplayName({})).toBe('');
  });

  it('parses tags text trimming/deduping and formats back', () => {
    expect(parseTagsText('a, b\nc\r\na , , b')).toEqual(['a', 'b', 'c']);
    expect(parseTagsText('')).toEqual([]);
    expect(parseTagsText(null)).toEqual([]);
    expect(formatTagsText(['a', 'b'])).toBe('a, b');
    expect(formatTagsText(['a', '  '])).toBe('a');
    expect(parseTagsText('a, b\na, b')).toEqual(['a', 'b']);
  });

  it('moves list items and allocates unique names', () => {
    expect(moveArrayItem(['a', 'b', 'c'], 1, 'up')).toEqual(['b', 'a', 'c']);
    expect(moveArrayItem(['a', 'b', 'c'], 1, 'down')).toEqual(['a', 'c', 'b']);
    expect(moveArrayItem(['a', 'b'], 0, 'up')).toBeNull();
    expect(moveArrayItem(['a', 'b'], 1, 'down')).toBeNull();
    expect(moveArrayItem(['a'], 9, 'up')).toBeNull();

    expect(uniqueName('Entry', [])).toBe('Entry');
    expect(uniqueName('Entry', ['entry'])).toBe('Entry 2');
    expect(uniqueName('Entry', ['Entry', 'Entry 2'])).toBe('Entry 3');
    expect(uniqueName('  ', [])).toBe('Item');
  });
});

describe('draft value mapping + strict update bodies', () => {
  it('maps Card -> UniverseDraftValue using display name and preserves unknown data keys', () => {
    const value = universeDraftValueFromCard(card());
    expect(value).toEqual({
      name: 'Alpha World',
      created_by: 'admin',
      created_date: '2026-01-01',
      version: '1.0',
      tags: ['tavern', 'city'],
      data: { note: 'note', future_key: { nested: true } },
    });
    const body = buildUniverseUpdateBody({ ...value, name: '  New Display  ' }, 7);
    expect(body).toEqual({
      expected_revision: 7,
      name: 'New Display',
      created_by: 'admin',
      created_date: '2026-01-01',
      version: '1.0',
      tags: ['tavern', 'city'],
      data: { note: 'note', future_key: { nested: true } },
    });
    expect(body).not.toHaveProperty('display_name');
    expect(body).not.toHaveProperty('id');
    expect(body).not.toHaveProperty('revision');
    // Cloned, not aliased to the draft value data.
    expect(body.data).not.toBe(value.data);
  });

  it('maps Sheet -> CharacterDraftValue and strict body with persona fixed shape', () => {
    const value = characterDraftValueFromSheet(sheet());
    expect(value.name).toBe('Mara Vell');
    expect(value.persona).toBe(true);
    expect(value.data).toMatchObject({
      description: { description: 'Mara desc' },
      notes: { description: 'Mara notes' },
      future_key: 'keep',
    });
    const body = buildCharacterUpdateBody({ ...value, name: ' Updated ' }, 5);
    expect(body).toEqual({
      expected_revision: 5,
      name: 'Updated',
      persona: true,
      created_by: 'admin',
      created_date: '2026-01-01',
      version: '1.0',
      tags: ['hero'],
      data: value.data,
    });
    expect(body).not.toHaveProperty('display_name');
    expect(body).not.toHaveProperty('revision');
  });

  it('builds promptbook and quick reply strict bodies with canonical scope/shortcut', () => {
    const pb = promptbookDraftValueFromEntry(promptbook());
    expect(pb).toEqual({
      name: 'director',
      placement: 'instruction',
      text: 'Direct the scene.',
      scope: ['user', 'party'],
      tags: ['core'],
      created_by: 'admin',
      version: '1.0',
    });
    expect(
      buildPromptbookUpdateBody(
        { ...pb, name: ' Director ', placement: 'post', text: '  New text  ', scope: ['universe', 'user', 'bogus'] },
        4,
      ),
    ).toEqual({
      expected_revision: 4,
      name: 'Director',
      placement: 'post',
      text: 'New text',
      scope: ['user', 'universe'],
      created_by: 'admin',
      version: '1.0',
      tags: ['core'],
    });
    expect(canonicalPromptScope(['universe', 'party', 'user', 'user'])).toEqual([
      'user',
      'party',
      'universe',
    ]);

    const qr = quickReplyDraftValueFromEntry(quickReply());
    expect(qr).toEqual({
      name: 'greet',
      shortcut: '/greet',
      text: 'Hello there',
      category: 'social',
      created_by: 'admin',
      version: '1.0',
      tags: ['intro'],
    });
    expect(
      buildQuickReplyUpdateBody(
        { ...qr, name: ' Greet ', shortcut: 'Hi_There', text: '  Hello  ', category: ' social ', tags: ['a', 'b'] },
        6,
      ),
    ).toEqual({
      expected_revision: 6,
      name: 'Greet',
      shortcut: '/hi_there',
      text: 'Hello',
      category: 'social',
      created_by: 'admin',
      version: '1.0',
      tags: ['a', 'b'],
    });
  });

  it('adopts server conflict current entities and detects foreign duplicate conflicts', () => {
    expect(adoptUniverseCard(card())).toMatchObject({
      revision: 3,
      value: { name: 'Alpha World' },
    });
    expect(adoptUniverseCard({})).toBeNull();
    expect(adoptPromptbookEntry(promptbook())).toMatchObject({
      revision: 2,
      value: { name: 'director' },
    });
    expect(adoptQuickReply(quickReply())).toMatchObject({
      revision: 2,
      value: { name: 'greet', shortcut: '/greet' },
    });
    expect(isForeignConflict(promptbook({ id: 'other' }), 'pb1')).toBe(true);
    expect(isForeignConflict(promptbook({ id: 'pb1' }), 'pb1')).toBe(false);
    expect(isForeignConflict({ references: ['chat:1'] }, 'pb1')).toBe(false);
    expect(isForeignConflict(null, 'pb1')).toBe(false);
  });
});

describe('promptbook + quick reply validation', () => {
  it('validates promptbook fields including duplicate names', () => {
    const value = promptbookDraftValueFromEntry(promptbook());
    const others = [promptbook({ id: 'pb2', name: 'other' })];
    expect(promptbookFieldErrors(value, others, 'pb1')).toEqual({});
    expect(
      promptbookFieldErrors({ ...value, name: ' other ' }, others, 'pb1'),
    ).toEqual({ name: 'Another promptbook entry already uses this name' });
    // Same entity comparison is excluded from duplicates.
    expect(
      promptbookFieldErrors({ ...value, name: 'director' }, [promptbook({ id: 'pb1', name: 'director' })], 'pb1'),
    ).toEqual({});
    expect(promptbookFieldErrors({ ...value, name: '  ', placement: 'post', text: '' }, others, 'pb1')).toEqual({
      name: 'Name is required',
      text: 'Text is required',
    });
  });

  it('normalizes and validates quick-reply shortcuts against reserved command names', () => {
    expect(normalizeQuickReplyShortcut('')).toBe('');
    expect(normalizeQuickReplyShortcut('  Hi_There ')).toBe('/hi_there');
    expect(normalizeQuickReplyShortcut('/Foo-Bar')).toBe('/foo-bar');
    expect(validateQuickReplyShortcut('')).toBeNull();
    expect(validateQuickReplyShortcut('/hello_1')).toBeNull();
    expect(validateQuickReplyShortcut('/bad name')).toBe(
      'Shortcut may contain only letters, digits, _ and -',
    );
    expect(validateQuickReplyShortcut('/a.b')).toBe(
      'Shortcut may contain only letters, digits, _ and -',
    );
    expect(validateQuickReplyShortcut('/')).toBe(
      'Shortcut may contain only letters, digits, _ and -',
    );
    for (const reserved of RESERVED_COMMAND_SHORTCUTS) {
      expect(validateQuickReplyShortcut(`/${reserved.toUpperCase()}`)).toBe(
        'Shortcut is a reserved command name',
      );
    }
  });

  it('validates quick-reply fields including case-insensitive duplicate shortcuts', () => {
    const value = quickReplyDraftValueFromEntry(quickReply());
    const others = [quickReply({ id: 'q2', name: 'other', shortcut: '/Other' })];
    expect(quickReplyFieldErrors(value, others, 'q1')).toEqual({});
    expect(
      quickReplyFieldErrors({ ...value, name: ' other ' }, others, 'q1'),
    ).toEqual({ name: 'Another quick reply already uses this name' });
    expect(
      quickReplyFieldErrors({ ...value, shortcut: 'OTHER' }, others, 'q1'),
    ).toEqual({ shortcut: 'Another quick reply already uses this shortcut' });
    expect(
      quickReplyFieldErrors({ ...value, shortcut: '/db' }, others, 'q1'),
    ).toEqual({ shortcut: 'Shortcut is a reserved command name' });
    expect(
      quickReplyFieldErrors({ ...value, name: '', text: '  ' }, others, 'q1'),
    ).toEqual({ name: 'Name is required', text: 'Text is required' });
    // Same entity shortcut/name is not a duplicate.
    expect(
      quickReplyFieldErrors(
        { ...value, shortcut: '/greet' },
        [quickReply({ id: 'q1', name: 'greet', shortcut: '/Greet' })],
        'q1',
      ),
    ).toEqual({});
  });
});

describe('Advanced draft JSON validation', () => {
  it('validates universe draft value shape and errors inline', () => {
    const value = universeDraftValueFromCard(card());
    expect(validateUniverseDraftJson(value)).toEqual({ ok: true, value });
    const bad = validateUniverseDraftJson({
      name: '  ',
      created_by: 'admin',
      created_date: '2026-01-01',
      version: '1.0',
      tags: 'not-array',
      data: [],
      extra: true,
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors.join('; ')).toContain('Unknown field "extra"');
      expect(bad.errors.join('; ')).toContain('name: Name is required');
      expect(bad.errors.join('; ')).toContain('tags: Tags must be an array');
      expect(bad.errors.join('; ')).toContain('data: Data must be a JSON object');
    }
    expect(validateUniverseDraftJson('nope').ok).toBe(false);
  });

  it('validates character draft value shape including persona', () => {
    const value = characterDraftValueFromSheet(sheet());
    expect(validateCharacterDraftJson(value)).toEqual({ ok: true, value });
    const bad = validateCharacterDraftJson({ ...value, persona: 'yes', display_name: 'x' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors).toContain('Unknown field "display_name"');
      expect(bad.errors).toContain('persona: Persona must be true or false');
    }
  });
});
