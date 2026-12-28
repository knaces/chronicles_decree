/// <reference types="node" />
// Design-layer contrast contract (docs/design-system.md): reads the single
// owners (theme.css tokens, theme.ts palette mapping, Tailwind's palette
// values) and validates every semantic surface/text pair in light and dark.
// Color parsing, sRGB alpha compositing, and WCAG relative luminance/contrast
// come from ../contrast (one implementation shared with the browser-smoke
// rendered usage check), so translucent layers and text are composited for
// real instead of blending luminance.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import {
  WHITE_CANVAS,
  compositeOver,
  contrastRatio,
  flattenBackground,
  parseCssColor,
  relativeLuminance,
  type Rgba,
} from '../contrast';
import { BEHIND_TEXT } from '@/shared/chat-background';
import { LOOKS } from '@/shared/theme';
import { appConfigUi } from '../theme';

const require = createRequire(import.meta.url);
const themeCss = readFileSync(new URL('../theme.css', import.meta.url), 'utf8');
const looksCss = readFileSync(new URL('../looks.css', import.meta.url), 'utf8');
const tailwindThemeCss = readFileSync(require.resolve('tailwindcss/theme.css'), 'utf8');

type TokenMap = Map<string, string>;

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function parsePalette(css: string): Record<string, Record<string, string>> {
  const palette: Record<string, Record<string, string>> = {};
  for (const match of css.matchAll(/--color-([a-z]+)-(\d+):\s*([^;]+);/g)) {
    const [, name, shade, value] = match;
    if (!name || !shade || !value) continue;
    (palette[name] ??= {})[shade] = value.trim();
  }
  for (const match of css.matchAll(/--color-(black|white):\s*([^;]+);/g)) {
    const [, name, value] = match;
    if (!name || !value) continue;
    (palette[name] ??= {})['500'] = value.trim();
  }
  return palette;
}

function parseDeclarations(block: string | undefined, label: string): TokenMap {
  if (!block) throw new Error(`Missing theme.css block: ${label}`);
  const tokens: TokenMap = new Map();
  for (const match of block.matchAll(/--ui-([a-z-]+):\s*([^;]+);/g)) {
    const [, name, value] = match;
    if (!name || !value) continue;
    tokens.set(`--ui-${name}`, value.trim());
  }
  return tokens;
}

function parseThemeTokens(css: string): { light: TokenMap; dark: TokenMap } {
  const clean = stripCssComments(css);
  const light = /:root,\s*:host,\s*\.light\s*\{([^}]*)\}/.exec(clean)?.[1];
  const dark = /(?:^|\n)\.dark\s*\{([^}]*)\}/.exec(clean)?.[1];
  return {
    light: parseDeclarations(light, ':root, :host, .light'),
    dark: parseDeclarations(dark, '.dark'),
  };
}

const palette = parsePalette(tailwindThemeCss);
const tokens = parseThemeTokens(themeCss);
const colorMap = appConfigUi.colors as Record<string, string>;

/** Resolve a raw token literal (direct CSS color or `var(--ui-color-<key>-<shade>)`). */
function rawColor(value: string): Rgba {
  const direct = /^var\(--color-([a-z]+)-(\d+)\)$/.exec(value.trim());
  if (direct) return parseCssColor(palette[direct[1]!]![direct[2]!]!);
  const alias = /^var\(--ui-color-([a-z]+)-(\d+)\)$/.exec(value.trim());
  if (!alias) return parseCssColor(value);
  const [, key, shade] = alias;
  if (!key || !shade) throw new Error(`Malformed alias: ${value}`);
  const paletteName = colorMap[key];
  if (!paletteName) throw new Error(`No palette mapping for ${key}`);
  const resolved = palette[paletteName]?.[shade];
  if (!resolved) throw new Error(`Palette ${paletteName}-${shade} not found`);
  return parseCssColor(resolved);
}

function tokenColor(mode: TokenMap, name: string): Rgba {
  const value = mode.get(name);
  if (!value) throw new Error(`Missing token ${name}`);
  return rawColor(value);
}

/** Resolve a surface token to its effective opaque color over the page canvas. */
function surfaceColor(mode: TokenMap, name: string): Rgba {
  return flattenBackground([tokenColor(mode, name)], WHITE_CANVAS);
}

/**
 * A look's block over the tokens it leaves to theme.css. The `:root` block of a
 * look also reaches dark, where it wins over `.dark` of theme.css.
 */
function lookModes(look: string): (readonly [string, TokenMap])[] {
  const block = (selector: string): TokenMap => {
    const at = stripCssComments(looksCss).split(`${selector} {`)[1]?.split('}')[0];
    return parseDeclarations(at, selector);
  };
  const day = block(`:root[data-look='${look}']`);
  return [
    [`${look} light`, new Map([...tokens.light, ...day])],
    [`${look} dark`, new Map([...tokens.dark, ...day, ...block(`.dark[data-look='${look}']`)])],
    [`${look} bar`, new Map([...tokens.dark, ...block(`[data-look='${look}'] [data-app-top-bar]`)])],
  ];
}

const MODES: (readonly [string, TokenMap])[] = [
  ['light', tokens.light],
  ['dark', tokens.dark],
  ...LOOKS.filter((look) => look.value !== 'plain').flatMap((look) => lookModes(look.value)),
];

const NEUTRAL_TEXT_TOKENS = [
  '--ui-text-dimmed',
  '--ui-text-muted',
  '--ui-text-toned',
  '--ui-text',
  '--ui-text-highlighted',
] as const;

const SEMANTIC_TOKENS = [
  '--ui-primary',
  '--ui-secondary',
  '--ui-success',
  '--ui-info',
  '--ui-warning',
  '--ui-error',
] as const;

// Solid surfaces pair with neutral text and semantic text; accented is a
// hover/selected solid surface. Valid semantic subtle pairs paint the 10% tint
// over default/muted/elevated content surfaces (UAlert/UBadge subtle); accented
// is not a content backdrop for subtle alerts/badges. bg-inverted pairs only
// with text-inverted (solid neutral badges/buttons); other text tokens on it
// are intentionally invalid.
const SOLID_SURFACES = [
  { token: '--ui-bg', utility: 'bg-default' },
  { token: '--ui-bg-muted', utility: 'bg-muted' },
  { token: '--ui-bg-elevated', utility: 'bg-elevated' },
  { token: '--ui-bg-accented', utility: 'bg-accented' },
] as const;
const SUBTLE_SURFACES = ['--ui-bg', '--ui-bg-muted', '--ui-bg-elevated'] as const;
const INVERTED_SURFACE = '--ui-bg-inverted';
const INVERTED_TEXT = '--ui-text-inverted';
const CONTROL_TOKENS = ['--ui-border-accented', '--ui-primary'] as const;
const SUBTLE_ALPHA = 0.1;
const TEXT_MIN = 4.5;
const CONTROL_MIN = 3;

function expectColor(actual: Rgba, expected: Rgba, digits = 6): void {
  expect(actual.r).toBeCloseTo(expected.r, digits);
  expect(actual.g).toBeCloseTo(expected.g, digits);
  expect(actual.b).toBeCloseTo(expected.b, digits);
  expect(actual.a).toBeCloseTo(expected.a, digits);
}

describe('design token contrast contract', () => {
  it('declares and resolves every semantic surface token, including accented and inverted, in both modes', () => {
    const expectedSurfaces = new Set<string>([
      ...SOLID_SURFACES.map((surface) => surface.token),
      INVERTED_SURFACE,
    ]);
    for (const [modeName, mode] of MODES) {
      const declared = [...mode.keys()].filter((name) => name.startsWith('--ui-bg'));
      expect(new Set(declared), `${modeName} semantic bg tokens`).toEqual(expectedSurfaces);
      for (const surface of expectedSurfaces) {
        const flattened = surfaceColor(mode, surface);
        expect(Number.isFinite(flattened.r), `${modeName} ${surface} r`).toBe(true);
        expect(flattened.a, `${modeName} ${surface} flattened opaque`).toBeCloseTo(1, 6);
      }
    }
    // Accented and inverted are distinct surfaces per mode, and inverted flips
    // polarity between light and dark (dark ink on paper vs light ink in dark).
    for (const [modeName, mode] of MODES) {
      const base = surfaceColor(mode, '--ui-bg');
      const accented = surfaceColor(mode, '--ui-bg-accented');
      const inverted = surfaceColor(mode, INVERTED_SURFACE);
      expect(accented, `${modeName} accented differs from bg-default`).not.toEqual(base);
      expect(inverted, `${modeName} inverted differs from bg-default`).not.toEqual(base);
    }
    const lightInverted = surfaceColor(tokens.light, INVERTED_SURFACE);
    const darkInverted = surfaceColor(tokens.dark, INVERTED_SURFACE);
    expect(lightInverted.r).toBeLessThan(darkInverted.r);
  });

  it('keeps every neutral text token at least 4.5:1 on default, muted, elevated, and accented surfaces in light and dark', () => {
    const failures: string[] = [];
    let checked = 0;
    for (const [modeName, mode] of MODES) {
      for (const surface of SOLID_SURFACES) {
        const background = surfaceColor(mode, surface.token);
        for (const text of NEUTRAL_TEXT_TOKENS) {
          const ratio = contrastRatio(tokenColor(mode, text), background);
          checked += 1;
          if (ratio < TEXT_MIN) {
            failures.push(
              `${modeName} ${text} on ${surface.utility} (${surface.token}): ${ratio.toFixed(2)}:1`,
            );
          }
        }
      }
    }
    expect(failures).toEqual([]);
    expect(checked).toBe(MODES.length * SOLID_SURFACES.length * NEUTRAL_TEXT_TOKENS.length);
  });

  it('keeps semantic text at least 4.5:1 on default, muted, elevated, and accented solid surfaces in light and dark', () => {
    const failures: string[] = [];
    let checked = 0;
    for (const [modeName, mode] of MODES) {
      for (const surface of SOLID_SURFACES) {
        const background = surfaceColor(mode, surface.token);
        for (const semantic of SEMANTIC_TOKENS) {
          const ratio = contrastRatio(tokenColor(mode, semantic), background);
          checked += 1;
          if (ratio < TEXT_MIN) {
            failures.push(
              `${modeName} ${semantic} on ${surface.utility} (${surface.token}): ${ratio.toFixed(2)}:1`,
            );
          }
        }
      }
    }
    expect(failures).toEqual([]);
    expect(checked).toBe(MODES.length * SOLID_SURFACES.length * SEMANTIC_TOKENS.length);
  });

  it('keeps the text of a neutral button readable while the mouse is on it', () => {
    for (const [name, mode] of MODES) {
      const button = compositeOver({ ...tokenColor(mode, '--ui-bg-inverted'), a: 0.1 }, surfaceColor(mode, '--ui-bg-accented'));
      expect(contrastRatio(tokenColor(mode, '--ui-text'), button), name).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps semantic text at least 4.5:1 on 10% subtle surfaces composited over default, muted, and elevated in light and dark', () => {
    const failures: string[] = [];
    let checked = 0;
    for (const [modeName, mode] of MODES) {
      for (const surface of SUBTLE_SURFACES) {
        const base = surfaceColor(mode, surface);
        for (const semantic of SEMANTIC_TOKENS) {
          const color = tokenColor(mode, semantic);
          const subtle = compositeOver({ ...color, a: color.a * SUBTLE_ALPHA }, base);
          expect(subtle.a, `${modeName} ${surface} + 10% ${semantic} opaque`).toBeCloseTo(1, 6);
          const ratio = contrastRatio(color, subtle);
          checked += 1;
          if (ratio < TEXT_MIN) {
            failures.push(
              `${modeName} ${semantic} on ${surface} 10% subtle: ${ratio.toFixed(2)}:1`,
            );
          }
        }
      }
    }
    expect(failures).toEqual([]);
    expect(checked).toBe(MODES.length * SUBTLE_SURFACES.length * SEMANTIC_TOKENS.length);
  });

  it('keeps text-inverted at least 4.5:1 on bg-inverted and on semantic solid backgrounds in light and dark', () => {
    const failures: string[] = [];
    let checked = 0;
    for (const [modeName, mode] of MODES) {
      const invertedText = tokenColor(mode, INVERTED_TEXT);
      const invertedSurface = contrastRatio(invertedText, surfaceColor(mode, INVERTED_SURFACE));
      checked += 1;
      if (invertedSurface < TEXT_MIN) {
        failures.push(`${modeName} ${INVERTED_TEXT} on ${INVERTED_SURFACE}: ${invertedSurface.toFixed(2)}:1`);
      }
      for (const semantic of SEMANTIC_TOKENS) {
        const solid = flattenBackground([tokenColor(mode, semantic)], WHITE_CANVAS);
        const ratio = contrastRatio(invertedText, solid);
        checked += 1;
        if (ratio < TEXT_MIN) {
          failures.push(`${modeName} ${INVERTED_TEXT} on ${semantic} solid: ${ratio.toFixed(2)}:1`);
        }
      }
    }
    expect(failures).toEqual([]);
    expect(checked).toBe(MODES.length * (1 + SEMANTIC_TOKENS.length));
  });

  it('keeps control borders and focus rings at least 3:1 on default, muted, elevated, and accented surfaces in light and dark', () => {
    const failures: string[] = [];
    let checked = 0;
    for (const [modeName, mode] of MODES) {
      for (const control of CONTROL_TOKENS) {
        for (const surface of SOLID_SURFACES) {
          const ratio = contrastRatio(
            tokenColor(mode, control),
            surfaceColor(mode, surface.token),
          );
          checked += 1;
          if (ratio < CONTROL_MIN) {
            failures.push(
              `${modeName} ${control} on ${surface.utility} (${surface.token}): ${ratio.toFixed(2)}:1`,
            );
          }
        }
      }
    }
    expect(failures).toEqual([]);
    expect(checked).toBe(MODES.length * CONTROL_TOKENS.length * SOLID_SURFACES.length);
  });
});

describe('text over a background picture', () => {
  it('is at least 4.5:1 over the brightest and the darkest picture', () => {
    const failures: string[] = [];
    // The quieter tokens read as toned there (theme.css, data-veil).
    const texts = ['--ui-text-toned', '--ui-text', '--ui-text-highlighted', ...SEMANTIC_TOKENS];
    for (const [modeName, mode] of MODES.filter(([name]) => !name.endsWith(' bar'))) {
      for (const shade of [0, 1]) {
        const picture = { r: shade, g: shade, b: shade, a: BEHIND_TEXT / 100 };
        const background = compositeOver(picture, surfaceColor(mode, '--ui-bg'));
        for (const text of texts) {
          const ratio = contrastRatio(tokenColor(mode, text), background);
          if (Number(ratio.toFixed(2)) < TEXT_MIN) failures.push(`${modeName} ${text} on ${shade ? 'white' : 'black'}: ${ratio.toFixed(2)}:1`);
        }
      }
    }
    expect(failures).toEqual([]);
  });
});

/** Distance as the eye sees it (OKLab). */
const oklab = ({ r, g, b }: Rgba): number[] => {
  const [x, y, z] = [r, g, b].map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * x + 0.5363325363 * y + 0.0514459929 * z);
  const m = Math.cbrt(0.2119034982 * x + 0.6806995451 * y + 0.1073969566 * z);
  const s = Math.cbrt(0.0883024619 * x + 0.2817188376 * y + 0.6299787005 * z);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
};
const distance = (a: Rgba, b: Rgba): number => {
  const other = oklab(b);
  return Math.hypot(...oklab(a).map((value, index) => value - other[index]!));
};

describe('prompt part colors', () => {
  const parts = (block = ''): [string, Rgba][] =>
    [...block.matchAll(/--part-([a-z]+):\s*([^;]+);/g)].map((match) => [match[1]!, parseCssColor(match[2]!)]);
  const theme = stripCssComments(themeCss);
  const shipped = {
    light: parts(/:root,\s*:host,\s*\.light\s*\{([^}]*)\}/.exec(theme)?.[1]),
    dark: parts(/(?:^|\n)\.dark\s*\{([^}]*)\}/.exec(theme)?.[1]),
  };
  const own = (selector: string): [string, Rgba][] =>
    parts(stripCssComments(looksCss).split(`${selector} {`)[1]?.split('}')[0]);
  /** The colors of a mode; a look may change some. */
  const partsOf = (name: string): Map<string, Rgba> => {
    const [look, kind] = name.split(' ');
    if (!kind) return new Map(name === 'light' ? shipped.light : shipped.dark);
    if (kind === 'bar') return new Map(own(`[data-look='${look}'] [data-app-top-bar]`));
    const day = own(`:root[data-look='${look}']`);
    return kind === 'light'
      ? new Map([...shipped.light, ...day])
      : new Map([...shipped.dark, ...day, ...own(`.dark[data-look='${look}']`)]);
  };

  it.each(MODES)('are far apart from each other and the warning, and visible (%s)', (name, mode) => {
    const colors = [...partsOf(name), ['warning', tokenColor(mode, '--ui-warning')] as [string, Rgba]];
    expect(colors).toHaveLength(6);
    const problems: string[] = [];
    colors.forEach(([part, color], index) => {
      const ratio = contrastRatio(color, surfaceColor(mode, '--ui-bg'));
      if (ratio < CONTROL_MIN) problems.push(`${part}: ${ratio.toFixed(2)}:1`);
      for (const [other, against] of colors.slice(index + 1)) {
        const gap = distance(color, against);
        if (gap < 0.12) problems.push(`${part} ~ ${other}: ${gap.toFixed(3)}`);
      }
    });
    expect(problems).toEqual([]);
  });
});

describe('color parsing and alpha compositing', () => {
  it('parses hex, rgb/rgba, hsl, oklab/oklch, and color() literals into sRGB + alpha', () => {
    const white: Rgba = { r: 1, g: 1, b: 1, a: 1 };
    expectColor(parseCssColor('#fff'), white);
    expectColor(parseCssColor('#ffffff'), white);
    expectColor(parseCssColor('#ffffffff'), white);
    expectColor(parseCssColor('#ffffff80'), { r: 1, g: 1, b: 1, a: 128 / 255 });
    expectColor(parseCssColor('rgb(255, 255, 255)'), white);
    expectColor(parseCssColor('rgba(0, 0, 0, 0.5)'), { r: 0, g: 0, b: 0, a: 0.5 });
    expectColor(parseCssColor('rgb(255 255 255 / 50%)'), { r: 1, g: 1, b: 1, a: 0.5 });
    expectColor(parseCssColor('hsl(0 0% 100%)'), white);
    expectColor(parseCssColor('hsla(0, 0%, 100%, 0.25)'), { r: 1, g: 1, b: 1, a: 0.25 });
    expectColor(parseCssColor('hsl(120 100% 25%)'), { r: 0, g: 0.5, b: 0, a: 1 });
    expectColor(parseCssColor('oklch(100% 0 0)'), white);
    expectColor(parseCssColor('oklab(100% 0 0)'), white);
    expectColor(parseCssColor('oklab(0 0 0)'), { r: 0, g: 0, b: 0, a: 1 });
    expectColor(parseCssColor('oklch(50% 0 0 / 25%)'), { r: 0.38857, g: 0.38857, b: 0.38857, a: 0.25 }, 4);
    expectColor(parseCssColor('color(srgb 1 0.5 0 / 0.5)'), { r: 1, g: 0.5, b: 0, a: 0.5 });
    expectColor(parseCssColor('color(srgb 100% 0% 0%)'), { r: 1, g: 0, b: 0, a: 1 });
    expectColor(parseCssColor('color(srgb-linear 1 1 1)'), white);
    expectColor(parseCssColor('transparent'), { r: 0, g: 0, b: 0, a: 0 });
    expect(() => parseCssColor('rgb(1 2)')).toThrow();
    expect(() => parseCssColor('not-a-color')).toThrow();
  });

  it('composites translucent background layers over the canvas in sRGB, not by blending luminance', () => {
    const halfBlack: Rgba = { r: 0, g: 0, b: 0, a: 0.5 };
    const overWhite = flattenBackground([halfBlack], WHITE_CANVAS);
    expectColor(overWhite, { r: 0.5, g: 0.5, b: 0.5, a: 1 }, 10);
    // WCAG luminance of sRGB 0.5 is ~0.214 (not linear 0.5): black on it is ~5.28:1.
    expect(relativeLuminance(overWhite)).toBeCloseTo(0.21404, 4);
    const ratio = contrastRatio({ r: 0, g: 0, b: 0, a: 1 }, overWhite);
    expect(ratio).toBeCloseTo(5.28, 2);
    expect(ratio).toBeLessThan(6);

    // Two 50% black layers over white leave sRGB 0.25, not 0.
    const twice = flattenBackground([halfBlack, halfBlack], WHITE_CANVAS);
    expectColor(twice, { r: 0.25, g: 0.25, b: 0.25, a: 1 }, 10);
    expect(contrastRatio(WHITE_CANVAS, twice)).toBeCloseTo(10.41, 1);

    // Transparent layers and an opaque lower layer leave the backdrop intact.
    expectColor(
      flattenBackground([transparentLayer(), { r: 1, g: 1, b: 1, a: 0.5 }], WHITE_CANVAS),
      { r: 1, g: 1, b: 1, a: 1 },
      10,
    );
    expectColor(
      flattenBackground([{ r: 1, g: 1, b: 1, a: 1 }, { r: 0, g: 0, b: 0, a: 0.5 }]),
      { r: 0.5, g: 0.5, b: 0.5, a: 1 },
      10,
    );
    expect(() => contrastRatio(halfBlack, halfBlack)).toThrow();
  });

  it('composites translucent text over the effective background before measuring contrast', () => {
    const translucentBlack: Rgba = { r: 0, g: 0, b: 0, a: 0.5 };
    // 50% black text on white resolves to sRGB 0.5 grey: ~3.98:1, below AA 4.5.
    const translucentRatio = contrastRatio(translucentBlack, WHITE_CANVAS);
    expect(translucentRatio).toBeCloseTo(3.98, 2);
    expect(translucentRatio).toBeLessThan(4.5);
    expect(contrastRatio({ r: 0, g: 0, b: 0, a: 1 }, WHITE_CANVAS)).toBeCloseTo(21, 5);

    // Translucent text also composites over a stacked translucent background.
    const stackedBackground = flattenBackground([
      { r: 0, g: 0, b: 0, a: 0.5 },
      { r: 1, g: 1, b: 1, a: 0.5 },
    ]);
    expectColor(stackedBackground, { r: 0.75, g: 0.75, b: 0.75, a: 1 }, 10);
    const effectiveText = compositeOver(translucentBlack, stackedBackground);
    expect(contrastRatio(translucentBlack, stackedBackground)).toBeCloseTo(
      contrastRatio(effectiveText, stackedBackground),
      10,
    );
    expect(contrastRatio(translucentBlack, stackedBackground)).toBeLessThan(
      contrastRatio({ r: 0, g: 0, b: 0, a: 1 }, stackedBackground),
    );
  });

  it('composites 10% semantic tints in sRGB and differs from naive luminance blending', () => {
    for (const [modeName, mode] of MODES) {
      const semantic = tokenColor(mode, '--ui-primary');
      const base = surfaceColor(mode, '--ui-bg');
      const subtle = compositeOver({ ...semantic, a: semantic.a * SUBTLE_ALPHA }, base);
      // sRGB channel composite: tint * alpha + surface * (1 - alpha).
      expect(subtle.r).toBeCloseTo(semantic.r * SUBTLE_ALPHA + base.r * (1 - SUBTLE_ALPHA), 10);
      expect(subtle.g).toBeCloseTo(semantic.g * SUBTLE_ALPHA + base.g * (1 - SUBTLE_ALPHA), 10);
      expect(subtle.b).toBeCloseTo(semantic.b * SUBTLE_ALPHA + base.b * (1 - SUBTLE_ALPHA), 10);
      expect(subtle.a).toBeCloseTo(1, 10);

      const realRatio = contrastRatio(semantic, subtle);
      const semanticLuminance = relativeLuminance(semantic);
      const naiveLuminance =
        semanticLuminance * SUBTLE_ALPHA + relativeLuminance(base) * (1 - SUBTLE_ALPHA);
      const naiveRatio =
        (Math.max(semanticLuminance, naiveLuminance) + 0.05) /
        (Math.min(semanticLuminance, naiveLuminance) + 0.05);
      expect(
        Math.abs(realRatio - naiveRatio),
        `${modeName} composited subtle ratio differs from luminance blend`,
      ).toBeGreaterThan(0.1);
    }
  });

  it('covers accented and inverted surfaces with their valid text pairs in both modes', () => {
    for (const [modeName, mode] of MODES) {
      const accented = surfaceColor(mode, '--ui-bg-accented');
      for (const text of NEUTRAL_TEXT_TOKENS) {
        expect(
          contrastRatio(tokenColor(mode, text), accented),
          `${modeName} ${text} on accented`,
        ).toBeGreaterThanOrEqual(TEXT_MIN);
      }
      for (const semantic of SEMANTIC_TOKENS) {
        expect(
          contrastRatio(tokenColor(mode, semantic), accented),
          `${modeName} ${semantic} on accented`,
        ).toBeGreaterThanOrEqual(TEXT_MIN);
      }
      const inverted = surfaceColor(mode, INVERTED_SURFACE);
      expect(
        contrastRatio(tokenColor(mode, INVERTED_TEXT), inverted),
        `${modeName} ${INVERTED_TEXT} on inverted`,
      ).toBeGreaterThanOrEqual(TEXT_MIN);
    }
  });
});

function transparentLayer(): Rgba {
  return { r: 0, g: 0, b: 0, a: 0 };
}

describe('looks', () => {
  it('keeps the primary color apart from every state color', () => {
    const close: string[] = [];
    for (const [modeName, mode] of MODES) {
      for (const state of ['--ui-success', '--ui-info', '--ui-warning', '--ui-error']) {
        const gap = distance(tokenColor(mode, '--ui-primary'), tokenColor(mode, state));
        if (gap < 0.07) close.push(`${modeName} ${state}: ${gap.toFixed(3)}`);
      }
    }
    expect(close).toEqual([]);
  });
});
