import { describe, expect, it } from 'vitest';
import {
  CANONICAL_DISPLAY_PREFIX_ERROR,
  canonicalCodeOf,
  canonicalDisplayError,
  dateCodeForIsoDate,
  dateCodeToIsoDate,
  hasCanonicalPrefix,
  isoDateFromCanonicalName,
  isoDateFromDate,
  isValidIsoDate,
  localDateFromIsoDate,
  normalizeCanonicalDraftValue,
  stripCanonicalPrefix,
  todayIsoDate,
} from '../canonical-name';

describe('canonical date code parsing and formatting', () => {
  it('encodes and decodes YYYY-MM-DD dates with the server day-code algorithm', () => {
    expect(dateCodeForIsoDate('2026-11-15')).toBe('7L7');
    expect(dateCodeToIsoDate('7L7')).toBe('2026-11-15');
    expect(dateCodeToIsoDate('7L7A')).toBe('2026-11-15');
    expect(dateCodeForIsoDate('2000-01-01')).toBe('001');
    expect(dateCodeToIsoDate('001')).toBe('2000-01-01');
    for (const iso of ['2024-02-29', '2026-12-18', '2099-12-31', '2001-03-01']) {
      const code = dateCodeForIsoDate(iso);
      expect(code).not.toBeNull();
      expect(dateCodeToIsoDate(code as string)).toBe(iso);
      expect(isValidIsoDate(iso)).toBe(true);
    }
  });

  it('rejects malformed, out-of-range, and unrepresentable dates', () => {
    expect(isValidIsoDate('2026-02-30')).toBe(false);
    expect(isValidIsoDate('2025-02-29')).toBe(false);
    expect(isValidIsoDate('1999-12-31')).toBe(false);
    expect(isValidIsoDate('2100-01-01')).toBe(false);
    expect(isValidIsoDate('2026-1-5')).toBe(false);
    expect(dateCodeForIsoDate('not-a-date')).toBeNull();
    expect(dateCodeToIsoDate('')).toBeNull();
    expect(dateCodeToIsoDate('000')).toBeNull();
    expect(dateCodeToIsoDate('ZZZZ')).toBeNull();
  });

  it('derives created_date from canonical names and defaults today in UTC', () => {
    expect(isoDateFromCanonicalName('7L7_Tavern')).toBe('2026-11-15');
    expect(isoDateFromCanonicalName('7L7A_Tavern')).toBe('2026-11-15');
    expect(isoDateFromCanonicalName('Tavern')).toBe('');
    expect(todayIsoDate(new Date('2026-12-18T23:30:00Z'))).toBe('2026-12-18');
  });

  it('round-trips local DatePicker dates without UTC day shifts', () => {
    const local = localDateFromIsoDate('2026-11-15');
    expect(local).not.toBeNull();
    expect(local?.getFullYear()).toBe(2026);
    expect(local?.getMonth()).toBe(10);
    expect(local?.getDate()).toBe(15);
    expect(isoDateFromDate(local)).toBe('2026-11-15');
    expect(localDateFromIsoDate('bad')).toBeNull();
    expect(isoDateFromDate(null)).toBe('');
  });
});

describe('canonical display names', () => {
  it('strips reserved prefixes and flags date-code-like display names', () => {
    expect(hasCanonicalPrefix('7L7_Tavern')).toBe(true);
    expect(hasCanonicalPrefix('7L7A_Tavern')).toBe(true);
    expect(hasCanonicalPrefix('Tavern')).toBe(false);
    expect(canonicalCodeOf('7L7A_Tavern')).toBe('7L7A');
    expect(canonicalCodeOf('Tavern')).toBe('');
    expect(stripCanonicalPrefix('7L7_Tavern')).toBe('Tavern');
    expect(stripCanonicalPrefix('Tavern')).toBe('Tavern');
    expect(canonicalDisplayError('7L7_Tavern')).toBe(CANONICAL_DISPLAY_PREFIX_ERROR);
    expect(canonicalDisplayError('Tavern')).toBeNull();
    expect(canonicalDisplayError(null)).toBeNull();
  });

  it('normalizes draft entities for canonical kinds and leaves others alone', () => {
    const card = normalizeCanonicalDraftValue('universes', {
      id: 'u1',
      name: '7L7_Tavern',
      display_name: 'Tavern',
      created_date: '2026-11-15',
      revision: 2,
    });
    expect(card.name).toBe('Tavern');
    expect(card.display_name).toBe('Tavern');
    expect(card.created_date).toBe('2026-11-15');
    expect(card.revision).toBe(2);

    const derived = normalizeCanonicalDraftValue('characters', {
      id: 'c1',
      name: '7L7_Mira',
      display_name: 'Mira',
    } as Record<string, unknown>);
    expect(derived.name).toBe('Mira');
    expect(derived.created_date).toBe('2026-11-15');

    const book = normalizeCanonicalDraftValue('lorebooks', {
      id: 'b1',
      name: '7L7_Lore',
      display_name: 'Lore',
      created_date: '2026-11-15',
    });
    expect(book.name).toBe('Lore');
    expect(book.display_name).toBe('Lore');

    const fresh = normalizeCanonicalDraftValue(
      'universes',
      { name: '', tags: [] } as Record<string, unknown>,
      { isNew: true },
    );
    expect(fresh.name).toBe('');
    expect(fresh.created_date).toBe(todayIsoDate());

    const promptbook = { id: 'p1', name: '7L7_Keep', display_name: 'Keep' };
    expect(normalizeCanonicalDraftValue('promptbook', promptbook)).toEqual(promptbook);
  });
});
