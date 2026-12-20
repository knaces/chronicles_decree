/**
 * Design-layer color and contrast math (docs/design-system.md). Parses CSS
 * color literals produced by the token owners (theme.css, Tailwind palette) or
 * by `getComputedStyle` (rgb/rgba/hsl/oklch/oklab/color(srgb)/hex) into sRGB
 * channels, alpha-composites translucent layers in sRGB paint order over an
 * opaque canvas, and computes WCAG 2.x relative luminance and contrast ratios
 * from those composited colors. Never blends luminance directly.
 *
 * Single implementation shared by the unit contrast contract
 * (src/design/__tests__/contrast.test.ts) and the browser-smoke rendered usage
 * check (tests/smoke-helpers.ts).
 */

export interface Rgba {
  /** sRGB red channel, 0..1 (gamma encoded). */
  r: number;
  /** sRGB green channel, 0..1 (gamma encoded). */
  g: number;
  /** sRGB blue channel, 0..1 (gamma encoded). */
  b: number;
  /** Alpha, 0..1. */
  a: number;
}

/** Browser default page canvas (opaque white); pages must stack over a canvas. */
export const WHITE_CANVAS: Rgba = { r: 1, g: 1, b: 1, a: 1 };

const OPAQUE_EPSILON = 1e-6;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function srgbToLinear(channel: number): number {
  const c = clamp01(channel);
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(channel: number): number {
  const c = clamp01(channel);
  return c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
}

function oklabToSrgb(lightness: number, a: number, b: number): { r: number; g: number; b: number } {
  const l = lightness + 0.3963377774 * a + 0.2158037573 * b;
  const m = lightness - 0.1055613458 * a - 0.0638541728 * b;
  const s = lightness - 0.0894841775 * a - 1.291485548 * b;
  const L = l ** 3;
  const M = m ** 3;
  const S = s ** 3;
  return {
    r: linearToSrgb(4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S),
    g: linearToSrgb(-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S),
    b: linearToSrgb(-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S),
  };
}

function parseFinite(value: string, label: string): number {
  const trimmed = value.trim();
  if (trimmed.toLowerCase() === 'none') return 0;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) throw new Error(`Invalid ${label} component: "${value}"`);
  return parsed;
}

/** Parse an alpha token (number 0..1 or percentage); `none` means opaque. */
function parseAlpha(value: string): number {
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new Error('Empty alpha component');
  if (trimmed.toLowerCase() === 'none') return 1;
  if (trimmed.endsWith('%')) return clamp01(parseFinite(trimmed.slice(0, -1), 'alpha') / 100);
  return clamp01(parseFinite(trimmed, 'alpha'));
}

/** Parse a CSS angle (bare degrees, deg, rad, grad, turn); `none` means 0. */
function parseAngle(value: string): number {
  const trimmed = value.trim().toLowerCase();
  if (trimmed === 'none') return 0;
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(deg|rad|grad|turn)?$/.exec(trimmed);
  if (!match) throw new Error(`Invalid angle: "${value}"`);
  const magnitude = Number(match[1]);
  const unit = match[2] ?? 'deg';
  const degrees =
    unit === 'deg'
      ? magnitude
      : unit === 'rad'
        ? magnitude * (180 / Math.PI)
        : unit === 'grad'
          ? magnitude * 0.9
          : magnitude * 360;
  return ((degrees % 360) + 360) % 360;
}

/** Parse a number or percentage scaled so 100% equals `percentScale`. */
function parseNumberOrPercent(value: string, percentScale: number, label: string): number {
  const trimmed = value.trim();
  if (trimmed.toLowerCase() === 'none') return 0;
  if (trimmed.endsWith('%')) return (parseFinite(trimmed.slice(0, -1), label) / 100) * percentScale;
  return parseFinite(trimmed, label);
}

/** Parse a required percentage component (hsl saturation/lightness). */
function parsePercentComponent(value: string, label: string): number {
  const trimmed = value.trim();
  if (trimmed.toLowerCase() === 'none') return 0;
  if (!trimmed.endsWith('%')) throw new Error(`Expected percentage ${label}: "${value}"`);
  return clamp01(parseFinite(trimmed.slice(0, -1), label) / 100);
}

function parseHex(hex: string): Rgba {
  const digits = hex.slice(1);
  if (!/^(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(digits)) {
    throw new Error(`Invalid hex color: "${hex}"`);
  }
  const expanded =
    digits.length === 3 || digits.length === 4
      ? digits.replace(/./g, '$&$&')
      : digits;
  const channel = (offset: number) => parseInt(expanded.slice(offset, offset + 2), 16) / 255;
  return {
    r: channel(0),
    g: channel(2),
    b: channel(4),
    a: expanded.length === 8 ? channel(6) : 1,
  };
}

function splitAlpha(body: string): { components: string; alpha: string | null } {
  const slash = body.indexOf('/');
  if (slash === -1) return { components: body, alpha: null };
  if (body.indexOf('/', slash + 1) !== -1) throw new Error(`Malformed alpha separator: "${body}"`);
  return { components: body.slice(0, slash), alpha: body.slice(slash + 1) };
}

function splitComponents(components: string): string[] {
  return components.trim().split(/[\s,]+/).filter((part) => part.length > 0);
}

function parseRgbChannel(value: string, label: string): number {
  const trimmed = value.trim();
  if (trimmed.toLowerCase() === 'none') return 0;
  if (trimmed.endsWith('%')) return clamp01(parseFinite(trimmed.slice(0, -1), label) / 100);
  return clamp01(parseFinite(trimmed, label) / 255);
}

function parseRgbFunction(body: string): Rgba {
  const { components, alpha } = splitAlpha(body);
  const parts = splitComponents(components);
  let alphaValue = alpha !== null ? parseAlpha(alpha) : 1;
  if (alpha === null && parts.length === 4) {
    const last = parts.pop();
    if (last === undefined) throw new Error(`Malformed rgb color: "${body}"`);
    alphaValue = parseAlpha(last);
  }
  if (parts.length !== 3) throw new Error(`Expected 3 RGB channels: "${body}"`);
  return {
    r: parseRgbChannel(parts[0]!, 'red'),
    g: parseRgbChannel(parts[1]!, 'green'),
    b: parseRgbChannel(parts[2]!, 'blue'),
    a: alphaValue,
  };
}

function parseHslFunction(body: string): Rgba {
  const { components, alpha } = splitAlpha(body);
  const parts = splitComponents(components);
  let alphaValue = alpha !== null ? parseAlpha(alpha) : 1;
  if (alpha === null && parts.length === 4) {
    const last = parts.pop();
    if (last === undefined) throw new Error(`Malformed hsl color: "${body}"`);
    alphaValue = parseAlpha(last);
  }
  if (parts.length !== 3) throw new Error(`Expected 3 HSL channels: "${body}"`);
  const hue = parseAngle(parts[0]!);
  const saturation = parsePercentComponent(parts[1]!, 'saturation');
  const lightness = parsePercentComponent(parts[2]!, 'lightness');
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const sector = hue / 60;
  const x = chroma * (1 - Math.abs((sector % 2) - 1));
  let rPrime = 0;
  let gPrime = 0;
  let bPrime = 0;
  if (sector < 1) [rPrime, gPrime, bPrime] = [chroma, x, 0];
  else if (sector < 2) [rPrime, gPrime, bPrime] = [x, chroma, 0];
  else if (sector < 3) [rPrime, gPrime, bPrime] = [0, chroma, x];
  else if (sector < 4) [rPrime, gPrime, bPrime] = [0, x, chroma];
  else if (sector < 5) [rPrime, gPrime, bPrime] = [x, 0, chroma];
  else [rPrime, gPrime, bPrime] = [chroma, 0, x];
  const m = lightness - chroma / 2;
  return {
    r: clamp01(rPrime + m),
    g: clamp01(gPrime + m),
    b: clamp01(bPrime + m),
    a: alphaValue,
  };
}

function parseOklabChannels(body: string, scaleLabel: string): { l: number; a: number; b: number; alpha: number } {
  const { components, alpha } = splitAlpha(body);
  const parts = splitComponents(components);
  if (parts.length !== 3) throw new Error(`Expected 3 ${scaleLabel} channels: "${body}"`);
  return {
    l: parseNumberOrPercent(parts[0]!, 1, `${scaleLabel} lightness`),
    a: parseNumberOrPercent(parts[1]!, 0.4, `${scaleLabel} a`),
    b: parseNumberOrPercent(parts[2]!, 0.4, `${scaleLabel} b`),
    alpha: alpha !== null ? parseAlpha(alpha) : 1,
  };
}

function parseOklabFunction(body: string): Rgba {
  const { l, a, b, alpha } = parseOklabChannels(body, 'oklab');
  return { ...oklabToSrgb(l, a, b), a: alpha };
}

function parseOklchFunction(body: string): Rgba {
  const { components, alpha } = splitAlpha(body);
  const parts = splitComponents(components);
  if (parts.length !== 3) throw new Error(`Expected 3 oklch channels: "${body}"`);
  const lightness = parseNumberOrPercent(parts[0]!, 1, 'oklch lightness');
  const chroma = parseNumberOrPercent(parts[1]!, 0.4, 'oklch chroma');
  const hue = parseAngle(parts[2]!);
  const radians = (hue * Math.PI) / 180;
  const alphaValue = alpha !== null ? parseAlpha(alpha) : 1;
  return {
    ...oklabToSrgb(lightness, chroma * Math.cos(radians), chroma * Math.sin(radians)),
    a: alphaValue,
  };
}

function parseColorFunction(body: string): Rgba {
  const { components, alpha } = splitAlpha(body);
  const parts = splitComponents(components);
  if (parts.length !== 4) throw new Error(`Expected color(<space> r g b): "${body}"`);
  const space = parts[0]!.toLowerCase();
  const channels = parts.slice(1).map((part) => clamp01(parseNumberOrPercent(part, 1, 'color channel')));
  const a = alpha !== null ? parseAlpha(alpha) : 1;
  const [r, g, b] = channels as [number, number, number];
  if (space === 'srgb') return { r, g, b, a };
  if (space === 'srgb-linear') {
    return { r: linearToSrgb(r), g: linearToSrgb(g), b: linearToSrgb(b), a };
  }
  throw new Error(`Unsupported color() space "${space}": "${body}"`);
}

/** Parse a CSS color literal or computed color serialization into sRGB + alpha. */
export function parseCssColor(input: string): Rgba {
  const value = input.trim();
  if (value.length === 0) throw new Error('Empty CSS color');
  if (value.startsWith('#')) return parseHex(value);
  const lower = value.toLowerCase();
  if (lower === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  if (lower === 'white') return { r: 1, g: 1, b: 1, a: 1 };
  if (lower === 'black') return { r: 0, g: 0, b: 0, a: 1 };
  const fn = /^([a-z][a-z0-9-]*)\(([\s\S]*)\)$/i.exec(value);
  if (!fn) throw new Error(`Unsupported CSS color: "${input}"`);
  const name = fn[1]!.toLowerCase();
  const body = fn[2]!;
  switch (name) {
    case 'rgb':
    case 'rgba':
      return parseRgbFunction(body);
    case 'hsl':
    case 'hsla':
      return parseHslFunction(body);
    case 'oklab':
      return parseOklabFunction(body);
    case 'oklch':
      return parseOklchFunction(body);
    case 'color':
      return parseColorFunction(body);
    default:
      throw new Error(`Unsupported CSS color function "${name}": "${input}"`);
  }
}

/**
 * Alpha-composite `top` over `base` in sRGB (paint-order compositing, premultiplied).
 * When `base` is opaque the result is opaque.
 */
export function compositeOver(top: Rgba, base: Rgba): Rgba {
  const topAlpha = clamp01(top.a);
  const baseAlpha = clamp01(base.a);
  const outAlpha = topAlpha + baseAlpha * (1 - topAlpha);
  if (outAlpha <= OPAQUE_EPSILON) return { r: 0, g: 0, b: 0, a: 0 };
  const mix = (topChannel: number, baseChannel: number): number =>
    (topChannel * topAlpha + baseChannel * baseAlpha * (1 - topAlpha)) / outAlpha;
  return {
    r: mix(top.r, base.r),
    g: mix(top.g, base.g),
    b: mix(top.b, base.b),
    a: outAlpha,
  };
}

/**
 * Composite background layers in paint order (bottom/outermost first, top/innermost
 * last) over an opaque canvas. Transparent layers (`a = 0`) leave the result unchanged.
 */
export function flattenBackground(
  layersBottomUp: readonly Rgba[],
  canvas: Rgba = WHITE_CANVAS,
): Rgba {
  if (canvas.a < 1 - OPAQUE_EPSILON) {
    throw new Error('flattenBackground requires an opaque canvas');
  }
  let result: Rgba = { ...canvas, a: 1 };
  for (const layer of layersBottomUp) result = compositeOver(layer, result);
  return result;
}

/** WCAG relative luminance of an opaque sRGB color. */
export function relativeLuminance(color: Rgba): number {
  if (color.a < 1 - OPAQUE_EPSILON) {
    throw new Error('relativeLuminance requires an opaque color; composite it over its backdrop first');
  }
  return (
    0.2126 * srgbToLinear(color.r) +
    0.7152 * srgbToLinear(color.g) +
    0.0722 * srgbToLinear(color.b)
  );
}

/**
 * WCAG contrast ratio between a foreground and an opaque flattened background.
 * A translucent foreground is composited over the background in sRGB first.
 */
export function contrastRatio(foreground: Rgba, background: Rgba): number {
  if (background.a < 1 - OPAQUE_EPSILON) {
    throw new Error('contrastRatio requires an opaque flattened background; composite layers over a canvas first');
  }
  const effective = compositeOver(foreground, background);
  const lighter = Math.max(relativeLuminance(effective), relativeLuminance(background));
  const darker = Math.min(relativeLuminance(effective), relativeLuminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}
