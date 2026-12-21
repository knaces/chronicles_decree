import { describe, expect, it } from 'vitest';
import { initials } from '../initials';

describe('shared initials owner', () => {
  it('falls back to "?" for blank input', () => {
    expect(initials('')).toBe('?');
    expect(initials('   ')).toBe('?');
    expect(initials(null)).toBe('?');
    expect(initials(undefined)).toBe('?');
  });

  it('takes the first letter of each of the first two words', () => {
    expect(initials('Ada Lovelace')).toBe('AL');
    expect(initials('mira prime')).toBe('MP');
    expect(initials('  The   Great   Mira ')).toBe('TG');
  });

  it('takes the first two letters of a single word (chat-row behavior)', () => {
    expect(initials('Narrator')).toBe('NA');
    expect(initials('Mira')).toBe('MI');
  });

  it('collapses whitespace-only words and uppercase the result', () => {
    expect(initials('ada \t\n lovelace')).toBe('AL');
  });

  it('never splits surrogate pairs (astral first characters stay whole)', () => {
    const emojiName = '🙂 Mira';
    expect(Array.from(initials(emojiName))).toEqual(['🙂', 'M']);
    const singleWord = '🙂Mira';
    expect(Array.from(initials(singleWord))).toEqual(['🙂', 'M']);
    const astralLead = '𝔸da Lovelace';
    expect(Array.from(initials(astralLead))).toEqual(['𝔸', 'L']);
  });

  it('uppercases per code point so astral characters keep their case mapping', () => {
    // lowercase mathematical double-struck small a has no single-codepoint
    // uppercase; uppercasing a surrogate-safe string must still not corrupt it.
    const value = initials('𝕒da');
    expect(Array.from(value)).toEqual(['𝕒', 'D']);
  });
});
