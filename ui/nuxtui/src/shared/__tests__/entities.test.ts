import { describe, expect, it } from 'vitest';
import {
  IDENTITY_PREFIX_RE,
  creatorsNotes,
  entityDisplayName,
  entityRecordId,
  isForeignConflict,
} from '../entities';

describe('shared entity helpers', () => {
  it('matches the server date-code prefix pattern', () => {
    expect(IDENTITY_PREFIX_RE.test('7L7_Alpha')).toBe(true);
    expect(IDENTITY_PREFIX_RE.test('7L7@_Duplicate')).toBe(true);
    expect(IDENTITY_PREFIX_RE.test('20260101_Alpha')).toBe(false);
    expect(IDENTITY_PREFIX_RE.test('AB_TooShort')).toBe(false);
  });

  it('extracts display names without duplicating the server date-code prefix', () => {
    expect(entityDisplayName({ display_name: ' Alpha ', name: '7L7_Alpha' })).toBe('Alpha');
    expect(entityDisplayName({ name: '7L7_Alpha' })).toBe('Alpha');
    // Names longer than the server prefix pattern are plain display fallbacks.
    expect(entityDisplayName({ name: '20260101_Alpha' })).toBe('20260101_Alpha');
    expect(entityDisplayName({ name: '7L7@_Duplicate' })).toBe('Duplicate');
    expect(entityDisplayName({ name: '  Plain  ' })).toBe('Plain');
    expect(entityDisplayName({ display_name: '   ', name: '7L7_Fallback' })).toBe('Fallback');
    expect(entityDisplayName({})).toBe('');
    expect(entityDisplayName({ name: '   ', display_name: 42 })).toBe('');
  });

  it("reads the creator's notes of a card, a lorebook and a scenario alike", () => {
    expect(creatorsNotes({ data: { note: ' A warm refuge ' } })).toBe('A warm refuge');
    expect(creatorsNotes({ note: 'Harbor towns' })).toBe('Harbor towns');
    expect(creatorsNotes({ data: {} })).toBe('');
    expect(creatorsNotes({ data: { notes: { description: 'Reminders are lore' } } })).toBe('');
    expect(creatorsNotes(null)).toBe('');
  });

  it('resolves record identity from id, else the secret-style name key', () => {
    expect(entityRecordId({ id: 'record-1', name: 'ignored' })).toBe('record-1');
    expect(entityRecordId({ id: '', name: 'Fallback Name' })).toBe('Fallback Name');
    expect(entityRecordId({ name: 'Key' })).toBe('Key');
    expect(entityRecordId({ id: '', name: '' })).toBeNull();
    expect(entityRecordId({ id: 1, name: 2 })).toBeNull();
    expect(entityRecordId([])).toBeNull();
    expect(entityRecordId(null)).toBeNull();
    expect(entityRecordId(undefined)).toBeNull();
    expect(entityRecordId('record')).toBeNull();
  });

  it('classifies own, foreign, and missing conflict currents null-safely', () => {
    // Own current: same record identity (including secret-style name identity).
    expect(isForeignConflict({ id: 'pb1', kind: 'promptbook' }, 'pb1')).toBe(false);
    expect(isForeignConflict({ id: 'pb1', kind: 'other' }, 'pb1')).toBe(false);
    expect(isForeignConflict({ name: 'Key' }, 'Key')).toBe(false);
    // Foreign current: another record id/name, including a different entity kind.
    expect(isForeignConflict({ id: 'other', kind: 'promptbook' }, 'pb1')).toBe(true);
    expect(isForeignConflict({ id: 'other', name: 'Key' }, 'pb1')).toBe(true);
    expect(isForeignConflict({ name: 'Other' }, 'Key')).toBe(true);
    // Missing/invalid currents never classify as foreign.
    expect(isForeignConflict(null, 'pb1')).toBe(false);
    expect(isForeignConflict(undefined, 'pb1')).toBe(false);
    expect(isForeignConflict({}, 'pb1')).toBe(false);
    expect(isForeignConflict({ id: '' }, 'pb1')).toBe(false);
    expect(isForeignConflict({ references: ['chat:1'] }, 'pb1')).toBe(false);
    expect(isForeignConflict([], 'pb1')).toBe(false);
    expect(isForeignConflict('pb1', 'pb1')).toBe(false);
  });
});
