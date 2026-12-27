import { describe, expect, it } from 'vitest';
import { autoPictureSummary } from '../auto-pictures';

const say = (values: Record<string, unknown>): string => autoPictureSummary((key) => values[key.replace('image.auto_', '')]);

describe('autoPictureSummary', () => {
  it('says what the settings come to', () => {
    expect(say({ every: 0, max: 0, turns: 5, rest: 0 })).toBe('A picture only when a reply asks for one. No limit.');
    expect(say({ every: 1, max: 2, turns: 5, rest: 3 })).toBe(
      'A picture after every reply, and when a reply asks for one. At most 2 every 5 turns, 3 turns of rest after each. One without room waits until there is some, unless a newer one replaces it.',
    );
    expect(say({ every: 4, rest: 1, per_speaker: true })).toContain(' 1 turn of rest after each, for each speaker.');
  });
});
