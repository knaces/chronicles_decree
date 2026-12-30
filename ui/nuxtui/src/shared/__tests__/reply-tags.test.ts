import { describe, expect, it } from 'vitest';
import { askedTags, readTags } from '../reply-tags';

describe('tags that connect instructions and rules', () => {
  it('finds the blocks a text shows, and not a tag it only mentions', () => {
    expect(askedTags('Write <image>a cat</image>, then <choices>\none\n</choices>. No <b> here, and 1 < 2.')).toEqual(['image', 'choices']);
    expect(askedTags('<Image size="big">x</IMAGE> and <image>y</image>')).toEqual(['image']);
    expect(askedTags('plain text')).toEqual([]);
  });

  it('finds the tag in the patterns of a rule', () => {
    expect(
      readTags({ boundary_begin: '<image', find: '<image(?:\\s[^<>\\n]*>|>|\\s)([\\s\\S]*?)<?\\s*/image>' }),
    ).toEqual(['image']);
    expect(readTags({ find: '<(?:hp|mp)>(\\d+)' })).toEqual([]);
    expect(readTags({ find: '\\[\\+(\\d+)\\]' })).toEqual([]);
  });
});
