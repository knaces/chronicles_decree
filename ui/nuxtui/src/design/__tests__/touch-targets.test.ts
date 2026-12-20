import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const themeCss = readFileSync(
  fileURLToPath(new URL('../theme.css', import.meta.url)),
  'utf8',
);
const scopeQuery = '@media (max-width: 767px), (pointer: coarse)';

describe('touch-target recipe', () => {
  it('scopes 44px touch-target/touch-square sizing to narrow (<md) and coarse pointers', () => {
    const scopeIndex = themeCss.indexOf(scopeQuery);
    expect(scopeIndex).toBeGreaterThan(-1);
    const scoped = themeCss.slice(scopeIndex);
    expect(themeCss).toMatch(/\.touch-target\s*\{\s*min-height:\s*1\.5rem;\s*\}/);
    expect(scoped).toMatch(/\.touch-target\s*\{\s*min-height:\s*2\.75rem;\s*\}/);
    expect(themeCss).toMatch(/\.touch-square\s*\{\s*min-width:\s*1\.5rem;\s*\}/);
    expect(scoped).toMatch(/\.touch-square\s*\{\s*min-width:\s*2\.75rem;\s*\}/);
  });

  it('keeps the desktop hit area >=24px and expands hit-target invisibly without layout shift', () => {
    expect(themeCss).toMatch(/^\.hit-target\s*\{\s*position:\s*relative;\s*\}/m);
    expect(themeCss).toMatch(
      /\.hit-target::before\s*\{[^}]*content:\s*"";\s*position:\s*absolute;[^}]*transform:\s*translate\(-50%,\s*-50%\);/s,
    );
    expect(themeCss).toContain('width: max(100%, 1.5rem);');
    expect(themeCss).toContain('height: max(100%, 1.5rem);');
    const scoped = themeCss.slice(themeCss.indexOf(scopeQuery));
    expect(scoped).toMatch(
      /\.hit-target::before\s*\{\s*width:\s*max\(100%,\s*2\.75rem\);\s*height:\s*max\(100%,\s*2\.75rem\);\s*\}/,
    );
  });

  it('aligns separator hit-slop with narrow/coarse widening and leaves visual thickness to the consumer', () => {
    expect(themeCss).toMatch(
      /\.hit-slop-separator::before\s*\{\s*content:\s*"";\s*position:\s*absolute;\s*inset-block:\s*0;\s*inset-inline:\s*-0\.75rem;\s*\}/,
    );
    expect(themeCss).toMatch(
      /\.hit-slop-separator\[aria-orientation="horizontal"\]::before\s*\{\s*inset-block:\s*-0\.75rem;\s*inset-inline:\s*0;\s*\}/,
    );
    const scoped = themeCss.slice(themeCss.indexOf(scopeQuery));
    expect(scoped).toMatch(
      /\.hit-slop-separator::before\s*\{\s*inset-inline:\s*-1\.25rem;\s*\}/,
    );
    expect(scoped).toMatch(
      /\.hit-slop-separator\[aria-orientation="horizontal"\]::before\s*\{\s*inset-block:\s*-1\.25rem;\s*inset-inline:\s*0;\s*\}/,
    );
    const separatorRule = themeCss.match(/\.hit-slop-separator::before\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(separatorRule).not.toMatch(/\b(?:width|height|border)\b/);
  });
});
