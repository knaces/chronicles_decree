import { describe, expect, it } from 'vitest';
import { fixedChatStyle, recommendedFirst, styleTagsFirst, taggedStyles, withStyleTags } from '../chat-style';

describe('chat style tags', () => {
  it('reads the styles a universe is tagged for in the order of its tags, in any case', () => {
    expect(taggedStyles({ tags: [' FREE-FORM party', 'calm'] })).toEqual(['party']);
    expect(taggedStyles({ tags: ['free-form party', 'sea', 'narrative', 'Narrative'] })).toEqual(['party', 'story']);
    expect(taggedStyles({ tags: null })).toEqual([]);
    expect(taggedStyles(null)).toEqual([]);
  });

  it('takes a fixed style only from the profile values that name one', () => {
    expect(['auto', 'story', 'party', undefined].map(fixedChatStyle)).toEqual([undefined, 'story', 'party', undefined]);
  });

  it('puts recommended universes and style tags first', () => {
    const cards = [{ id: 'a' }, { id: 'b', tags: ['Free-form party'] }];
    expect(recommendedFirst(cards, 'party').map(({ id }) => id)).toEqual(['b', 'a']);
    expect(styleTagsFirst(['dark', 'narrative', 'city'])).toEqual(['narrative', 'dark', 'city']);
  });

  it('offers both style tags once, spelled as they are in use', () => {
    expect(withStyleTags(['dark', 'narrative'])).toEqual(['Free-form party', 'narrative', 'dark']);
  });
});
