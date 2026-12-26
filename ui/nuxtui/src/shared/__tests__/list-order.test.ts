import { describe, expect, it } from 'vitest';
import { mergeOrder } from '../list-order';

describe('mergeOrder', () => {
  it('puts a new id behind the one it follows by default and keeps missing ones', () => {
    expect(mergeOrder([], ['a', 'b'])).toEqual(['a', 'b']);
    expect(mergeOrder(['c', 'gone', 'a'], ['a', 'b', 'c'])).toEqual(['c', 'gone', 'a', 'b']);
    expect(mergeOrder(['b'], ['a', 'b', 'c', 'd'])).toEqual(['a', 'b', 'c', 'd']);
    expect(mergeOrder(['b', 'b'], ['b'])).toEqual(['b']);
  });
});
