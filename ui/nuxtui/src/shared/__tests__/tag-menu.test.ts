import { describe, expect, it } from 'vitest';
import { DEFAULT_TAG_MENU, isNewTag, offerTags, parseTagMenu, setHideNew, tagOffered } from '../tag-menu';

describe('tag menu', () => {
  it('offers everything until told otherwise, upper and lower case alike', () => {
    expect(tagOffered(DEFAULT_TAG_MENU, 'Elf')).toBe(true);
    const menu = offerTags(DEFAULT_TAG_MENU, ['Elf'], false);
    expect(tagOffered(menu, 'elf')).toBe(false);
    expect(tagOffered(offerTags(menu, ['ELF'], true), 'elf')).toBe(true);
  });

  it('hides only what comes later when new tags stay hidden', () => {
    const start = offerTags(DEFAULT_TAG_MENU, ['elf'], false);
    const menu = setHideNew(start, true, ['elf', 'city']);
    expect(['elf', 'city', 'late'].map((tag) => tagOffered(menu, tag))).toEqual([false, true, false]);
    expect(isNewTag(menu, 'late')).toBe(true);
    // Back again: what was waiting stays hidden, what comes next shows.
    const back = setHideNew(menu, false, ['elf', 'city', 'late']);
    expect(['elf', 'city', 'late', 'next'].map((tag) => tagOffered(back, tag))).toEqual([false, true, false, true]);
  });

  it('reads damaged settings as the default', () => {
    expect(parseTagMenu('x')).toEqual(DEFAULT_TAG_MENU);
    expect(parseTagMenu({ shown: [1, ' Elf '], hideNew: 'yes' })).toEqual({ shown: ['elf'], hidden: [], hideNew: false });
  });
});
