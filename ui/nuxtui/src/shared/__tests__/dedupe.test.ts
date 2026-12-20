import { describe, expect, it } from 'vitest';
import { DEDUPE_CAP, markBounded, pruneAbsent } from '../dedupe';

describe('bounded dedupe sets', () => {
  it('keeps recent ids and evicts the oldest past the cap', () => {
    const set = new Set<string>();
    markBounded(set, 'a', 3);
    markBounded(set, 'b', 3);
    markBounded(set, 'c', 3);
    expect([...set]).toEqual(['a', 'b', 'c']);

    // Refreshing an existing id moves it to most-recent.
    markBounded(set, 'a', 3);
    expect([...set]).toEqual(['b', 'c', 'a']);

    markBounded(set, 'd', 3);
    expect([...set]).toEqual(['c', 'a', 'd']);

    const capped = new Set<string>();
    for (let index = 0; index < DEDUPE_CAP + 5; index += 1) {
      markBounded(capped, `job-${index}`);
    }
    expect(capped.size).toBe(DEDUPE_CAP);
    expect(capped.has('job-0')).toBe(false);
    expect(capped.has(`job-${DEDUPE_CAP + 4}`)).toBe(true);
  });

  it('prunes ids missing from the keep set', () => {
    const set = new Set(['a', 'b', 'c']);
    pruneAbsent(set, new Set(['b', 'd']));
    expect([...set]).toEqual(['b']);
  });
});
