import { describe, expect, it } from 'vitest';
import { mergeEdits } from '../merge-edits';

const item = (key: string, name = key, extra: object = {}) => ({ key, name, ...extra });

describe('mergeEdits', () => {
  it('keeps what was edited here and follows the rest', () => {
    const base = { order: 'a', name: 'x', tags: ['one'], gone: 1 as number | undefined };
    const mine = { ...base, name: 'mine', gone: undefined };
    const theirs = { ...base, name: 'theirs', order: 'b', tags: ['one', 'two'] };
    expect(mergeEdits(base, mine, theirs)).toEqual({ name: 'mine', order: 'b', tags: ['one', 'two'] });
  });

  it('keeps the spaces of a text the server trimmed', () => {
    expect(mergeEdits({ text: 'Be ' }, { text: 'Be ' }, { text: 'Be' })).toEqual({ text: 'Be ' });
    expect(mergeEdits(['a '], ['a '], ['a'])).toEqual(['a ']);
  });

  it('merges lists by key: added, removed, moved and edited on both sides', () => {
    const base = [item('a'), item('b'), item('c')];
    const mine = [item('b', 'mine'), item('a'), item('new')];
    const theirs = [item('a', 'theirs'), item('b'), item('c'), item('d')];
    expect(mergeEdits(base, mine, theirs)).toEqual([item('b', 'mine'), item('d'), item('a', 'theirs'), item('new')]);
    // One removed there does not come back; one put back here stands where it was.
    expect(mergeEdits(base, base, [item('a'), item('c')])).toEqual([item('a'), item('c')]);
    expect(mergeEdits([item('a'), item('c')], base, [item('a'), item('c'), item('d')])).toEqual([...base, item('d')]);
  });
});
