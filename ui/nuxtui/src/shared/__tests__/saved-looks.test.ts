import { describe, expect, it } from 'vitest';
import { DEFAULT_APPEARANCE } from '../appearance';
import { ORIGINAL_LOOK, cssLoads, parseSavedLook, parseSavedLooks, sameLook } from '../saved-looks';

describe('saved looks', () => {
  it('gives unknown parts the value the app comes with', () => {
    expect(parseSavedLook({ name: ' Night ', theme: 'dark', look: 'gone', appearance: { chatSize: 20, density: 9 } })).toEqual({
      name: 'Night',
      theme: 'dark',
      look: ORIGINAL_LOOK.look,
      appearance: { ...DEFAULT_APPEARANCE, chatSize: 20 },
      customCss: '',
    });
    expect(parseSavedLook({ name: ' ' })).toBeNull();
    expect(Object.keys(parseSavedLooks({ a: { name: 'A' }, b: 3 }))).toEqual(['a']);
  });

  it('tells two looks apart by what they set, not by their name', () => {
    const look = parseSavedLook({ name: 'A' })!;
    expect(sameLook(look, ORIGINAL_LOOK)).toBe(true);
    expect(sameLook({ ...look, customCss: 'a{}' }, ORIGINAL_LOOK)).toBe(false);
  });

  it('names what style rules load from outside', () => {
    expect(cssLoads('@import "https://fonts.example.com/a.css"; a { background: url(//img.example.org/x.png) }')).toEqual([
      'fonts.example.com',
      'img.example.org',
    ]);
    expect(cssLoads('a { color: red } /* // note */')).toEqual([]);
  });
});
