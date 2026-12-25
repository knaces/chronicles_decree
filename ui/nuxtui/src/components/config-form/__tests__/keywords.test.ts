import { describe, expect, it } from 'vitest';
import { formatKeywords, parseKeywords } from '../config-form-helpers';

describe('expression keyword lines', () => {
  it('round trips and names the line that is wrong', () => {
    const { value } = parseKeywords('joy: smile*, rolls her eyes\n\nfear: afraid');
    expect(value).toEqual([
      { name: 'joy', words: ['smile*', 'rolls her eyes'] },
      { name: 'fear', words: ['afraid'] },
    ]);
    expect(formatKeywords(value)).toBe('joy: smile*, rolls her eyes\nfear: afraid');
    expect(parseKeywords('joy: a\noops').error).toContain('Line 2');
    expect(parseKeywords('  ')).toEqual({ value: undefined, error: null });
  });
});
