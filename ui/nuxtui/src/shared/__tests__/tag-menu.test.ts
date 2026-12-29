import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TAG_MENU, isNewTag, menuTag, offerTags, parseTagMenu, setHideNew, setTagGroup, tagOffered, ungroupTags,
} from '../tag-menu';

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

  it('shows grouped tags under one name until they are ungrouped', () => {
    const start = offerTags(DEFAULT_TAG_MENU, ['Ship'], false);
    const menu = setTagGroup(start, null, { name: ' Sea ', tags: ['Ship', 'harbor'] });
    expect(['SHIP', 'sea', 'elf'].map((tag) => menuTag(menu, tag))).toEqual(['Sea', 'Sea', 'elf']);
    expect(tagOffered(menu, 'Sea')).toBe(true);
    const hidden = offerTags(menu, ['Sea'], false);
    const renamed = setTagGroup(hidden, 'Sea', { name: 'Coast', tags: ['ship'] });
    expect(renamed.groups).toEqual([{ name: 'Coast', tags: ['ship'] }]);
    expect(tagOffered(renamed, 'Coast')).toBe(false);
    const back = ungroupTags(renamed, 'Coast');
    expect(menuTag(back, 'Ship')).toBe('Ship');
    expect(tagOffered(back, 'Ship')).toBe(false);
  });

  it('reads damaged settings as the default', () => {
    expect(parseTagMenu('x')).toEqual(DEFAULT_TAG_MENU);
    expect(parseTagMenu({ shown: [1, ' Elf '], hideNew: 'yes' })).toEqual({ shown: ['elf'], hidden: [], hideNew: false, groups: [] });
    expect(parseTagMenu({ groups: [{ name: ' ' }, 3, { name: 'Sea', tags: ['Ship', 1] }] }).groups).toEqual([{ name: 'Sea', tags: ['ship'] }]);
  });
});
