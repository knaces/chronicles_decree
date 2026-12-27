import { describe, expect, it } from 'vitest';
import {
  audienceItems, scopeAudience, scopeFitsStyle, scopeOf, scopeStyle, scopeSummary,
} from '../instruction-scope';

describe('instruction scope', () => {
  it('reads who and which style from one list and writes it back', () => {
    for (const none of [undefined, null, [], ['user', 'party', 'universe'], ['narrative', 'free-form']]) {
      expect([scopeAudience(none), scopeStyle(none), scopeSummary(none)]).toEqual(['everyone', 'any', '']);
    }
    const scope = ['universe', 'User', 'narrative'];
    expect(scopeSummary(scope)).toBe('The narrator, Narrative only');
    expect(scopeOf(scopeAudience(scope), scopeStyle(scope))).toEqual(['user', 'universe', 'narrative']);
    expect(scopeOf('everyone', 'any')).toEqual([]);
  });

  it('keeps a rare choice in the list only where it is set', () => {
    expect(audienceItems(['party', 'user']).at(-1)?.value).toBe('user,party');
    expect(audienceItems(['party']).some((item) => item.value === 'user,party')).toBe(false);
  });

  it('knows which chats an instruction is meant for', () => {
    expect(scopeFitsStyle(['user'], 'party')).toBe(true);
    expect(scopeFitsStyle(['user', 'narrative'], 'party')).toBe(false);
    expect(scopeFitsStyle(['free-form'], 'party')).toBe(true);
  });
});
