import { DEFAULT_APPEARANCE } from '@/shared/appearance';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PREFS,
  PREF_KEYS,
  UI_KEY_RE,
  isValidUiKey,
  isValidUiNamespace,
  isValidUiScope,
  makeUiKey,
  mergePrefs,
  normalizeScope,
  parseWindowRecord,
  sanitizeKeyPart,
  uiAddressKey,
  windowRecordKey,
} from '../uistate-core';
import { UI_DEFAULT_SCOPE } from '../../contracts/ui-state-grammar';

describe('UI-state defaults', () => {
  it('prefs defaults match the blueprint', () => {
    expect(DEFAULT_PREFS).toEqual({
      theme: 'system',
      look: 'paper',
      appearance: DEFAULT_APPEARANCE,
      customCss: '',
      savedLooks: {},
      confirmStop: true,
      readReplies: false,
      rebuildHint: true,
      historyFilters: {},
      quickReplySend: 'send',
      lastChatId: null,
      lastPersonaId: null,
      pinnedChatIds: [],
      failuresSeenAt: 0,
      tourSeen: false,
      starterSkipped: [],
      galleryTagSets: [],
      galleryLargeTurns: 0,
      connectionOrder: [],
      quickListHidden: [],
      tagMenu: { shown: [], hidden: [], hideNew: false, groups: [] },
      connectionCacheGroups: true,
    });
    expect(PREF_KEYS).toContain('tourSeen');
    expect(PREF_KEYS as readonly string[]).not.toContain('lastConnectionId');
  });

  it('mergePrefs reads overrides over defaults without mutating defaults', () => {
    const empty = mergePrefs({});
    expect(empty).toEqual(DEFAULT_PREFS);
    expect(empty).not.toBe(DEFAULT_PREFS);
    expect(empty.historyFilters).not.toBe(DEFAULT_PREFS.historyFilters);

    const merged = mergePrefs({
      theme: 'dark',
      confirmStop: false,
      quickReplySend: 'insert',
      historyFilters: { role: 'user', origin: 'party', bogus: 'x' },
      lastChatId: 'chat:1',
      lastPersonaId: '',
      tourSeen: true,
      rebuildHint: false,
    });
    expect(merged.theme).toBe('dark');
    expect(merged.confirmStop).toBe(false);
    expect(merged.quickReplySend).toBe('insert');
    expect(merged.historyFilters).toEqual({ role: 'user', origin: 'party' });
    expect(merged.lastChatId).toBe('chat:1');
    expect(merged.lastPersonaId).toBe('');
    expect(merged.tourSeen).toBe(true);
    expect(merged.rebuildHint).toBe(false);
  });

  it('accepts the system theme preference', () => {
    expect(mergePrefs({ theme: 'system' }).theme).toBe('system');
    expect(mergePrefs({ theme: 'light' }).theme).toBe('light');
  });

  it('ignores a persisted row with an unknown key', () => {
    const merged = mergePrefs({ lastConnectionId: 'conn:legacy', theme: 'dark' });
    expect(merged.theme).toBe('dark');
    expect('lastConnectionId' in merged).toBe(false);
    expect(merged).toEqual({ ...DEFAULT_PREFS, theme: 'dark' });
  });

  it('mergePrefs falls back to defaults for invalid row values', () => {
    const merged = mergePrefs({
      theme: 'neon',
      confirmStop: 'yes' as never,
      quickReplySend: 'paste' as never,
      historyFilters: 'nope' as never,
      lastChatId: 42 as never,
      tourSeen: 'yes' as never,
    });
    expect(merged).toEqual(DEFAULT_PREFS);
    expect(merged.tourSeen).toBe(false);
  });
});

describe('key + scope generation', () => {
  it('sanitizes parts and builds regex-safe keys', () => {
    expect(sanitizeKeyPart('chat:abc/def')).toBe('chat-abc-def');
    expect(sanitizeKeyPart('')).toBe('x');
    expect(sanitizeKeyPart('...foo')).toBe('foo');

    const keys = [
      makeUiKey('window', 'history-search', 'chat:abc 123'),
      windowRecordKey('party', 'entity:character:long-id'),
    ];
    for (const key of keys) {
      expect(key.length).toBeLessThanOrEqual(64);
      expect(UI_KEY_RE.test(key)).toBe(true);
      expect(isValidUiKey(key)).toBe(true);
    }
    expect(isValidUiKey('bad key')).toBe(false);
    expect(windowRecordKey('party', 'chat:1')).toBe(windowRecordKey('party', 'chat:1'));
    expect(windowRecordKey('party', 'chat:1')).not.toBe(windowRecordKey('party', 'chat:2'));
  });

  it('truncates long keys deterministically with a hash suffix', () => {
    const longInstance = `chat:${'x'.repeat(120)}`;
    const a = makeUiKey('window', 'history-search', longInstance);
    const b = makeUiKey('window', 'history-search', longInstance);
    const c = makeUiKey('window', 'history-search', `${longInstance}y`);
    expect(a).toBe(b);
    expect(a.length).toBeLessThanOrEqual(64);
    expect(UI_KEY_RE.test(a)).toBe(true);
    expect(c).not.toBe(a);
    expect(c.length).toBeLessThanOrEqual(64);
  });

  it('matches the server scope grammar and rejects former loose client patterns', () => {
    expect(isValidUiNamespace('ui.prefs')).toBe(true);
    expect(isValidUiNamespace('ns_one')).toBe(true);
    expect(isValidUiNamespace('ns-one')).toBe(true);
    expect(isValidUiNamespace('Bad Namespace')).toBe(false);
    expect(isValidUiNamespace('ns:one')).toBe(false);
    expect(isValidUiScope(UI_DEFAULT_SCOPE)).toBe(true);
    expect(isValidUiScope('chat:abc')).toBe(true);
    expect(isValidUiScope('chat:bad id')).toBe(false);
    // Divergence from the deleted looser client regex: server allows one
    // colon, a lowercase alphanumeric kind, and no slash/uppercase.
    expect(isValidUiScope('entity:character:1')).toBe(false);
    expect(isValidUiScope('entity:universe:u1')).toBe(false);
    expect(isValidUiScope('chat:bad/id')).toBe(false);
    expect(isValidUiScope('Chat:7')).toBe(false);
    expect(isValidUiScope('chat:')).toBe(false);
    expect(isValidUiScope('chat_x:1')).toBe(false);
    expect(normalizeScope('chat:abc')).toBe('chat:abc');
    expect(isValidUiScope(normalizeScope('chat:abc'))).toBe(true);
    expect(normalizeScope(null)).toBe('ui');
    expect(normalizeScope(undefined)).toBe('ui');
    expect(normalizeScope('')).toBe('ui');
    expect(uiAddressKey('ui.prefs', 'theme', 'ui')).toBe('ui.prefs|theme|ui');
  });

  it('validates and preserves closeIntent tombstones and clones context', () => {
    const context = { chat: '1', extra: { image: 'i1' } };
    const parsed = parseWindowRecord({
      surface: 'media.lightbox',
      instanceKey: 'chat:1:image:i1',
      host: 'window',
      open: false,
      context,
      closeIntent: 'dock',
    });
    expect(parsed).toEqual({
      surface: 'media.lightbox',
      instanceKey: 'chat:1:image:i1',
      host: 'window',
      open: false,
      context: { chat: '1', extra: { image: 'i1' } },
      closeIntent: 'dock',
    });
    context.extra.image = 'mutated';
    expect(parsed?.context).toEqual({ chat: '1', extra: { image: 'i1' } });

    expect(
      parseWindowRecord({
        surface: 'party',
        instanceKey: 'profile',
        host: 'window',
        open: false,
        closeIntent: 'close',
      })?.closeIntent,
    ).toBe('close');
    expect(
      parseWindowRecord({
        surface: 'party',
        instanceKey: 'profile',
        host: 'window',
        open: false,
      })?.closeIntent,
    ).toBeUndefined();
    const invalid = parseWindowRecord({
      surface: 'party',
      instanceKey: 'profile',
      host: 'window',
      open: false,
      closeIntent: 'other',
    });
    expect(invalid).toEqual({
      surface: 'party',
      instanceKey: 'profile',
      host: 'window',
      open: false,
    });
    expect('closeIntent' in (invalid ?? {})).toBe(false);
  });

  it('parseWindowRecord validates persisted window rows', () => {
    expect(
      parseWindowRecord({
        surface: 'party',
        instanceKey: 'chat:1',
        host: 'window',
        open: true,
        context: { chat: '1' },
        openedAt: 123,
      }),
    ).toEqual({
      surface: 'party',
      instanceKey: 'chat:1',
      host: 'window',
      open: true,
      context: { chat: '1' },
      openedAt: 123,
    });
    expect(parseWindowRecord({ surface: 'party' })).toBeNull();
    expect(parseWindowRecord('nope')).toBeNull();
    expect(parseWindowRecord({ surface: 'party', instanceKey: 'ui', host: 'rail-right' })).toEqual({
      surface: 'party',
      instanceKey: 'ui',
      host: 'rail-right',
      open: true,
    });
  });
});
