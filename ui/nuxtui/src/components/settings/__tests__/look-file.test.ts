import { describe, expect, it } from 'vitest';
import { CUSTOM_CSS_MAX } from '@/shared/appearance';
import { parseSavedLook } from '@/shared/saved-looks';
import { lookFile, parseLookFile } from '../look-file';

const look = parseSavedLook({ name: 'Night', theme: 'dark', look: 'dusk', customCss: 'a { color: red }' })!;

describe('look file', () => {
  it('comes back as it was written', () => {
    expect(parseLookFile(JSON.stringify(lookFile(look)))).toEqual({ look, error: null });
  });

  it('refuses other files and rules it would have to cut', () => {
    expect(parseLookFile('{').error).toContain('not valid JSON');
    expect(parseLookFile(JSON.stringify({ format: 'chronicles-decree', version: 1, kind: 'regex', items: [] })).error).toContain('no look');
    const long = lookFile({ ...look, customCss: 'x'.repeat(CUSTOM_CSS_MAX + 1) });
    expect(parseLookFile(JSON.stringify(long)).error).toContain('longer');
  });
});
