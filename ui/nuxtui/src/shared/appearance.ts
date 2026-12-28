// Text sizes, fonts, spacing and corners the user sets for the whole app, kept
// as `ui.prefs.appearance`. Every value turns into a design token of theme.css;
// a value at its default sets nothing, so the shipped token applies.

import { isRecord } from './json';

export interface SizeRange {
  min: number;
  max: number;
}

/** Pixels, as shown to the user. */
export const CHAT_SIZE: SizeRange = { min: 12, max: 28 };
export const APP_SIZE: SizeRange = { min: 11, max: 20 };
/** Percent. */
export const BACKGROUND_OPACITY: SizeRange = { min: 5, max: 100 };

export const LINE_HEIGHTS = [
  { value: 1.3, label: 'Tight' },
  { value: 1.5, label: 'Default' },
  { value: 1.7, label: 'Relaxed' },
  { value: 2, label: 'Double' },
] as const;

/** Space between paragraphs, in chat text heights. */
export const PARAGRAPH_GAPS = [
  { value: 0.4, label: 'Small' },
  { value: 0.75, label: 'Default' },
  { value: 1.1, label: 'Large' },
  { value: 1.5, label: 'Very large' },
] as const;

export const DENSITIES = [
  { value: 0.85, label: 'Compact' },
  { value: 1, label: 'Default' },
  { value: 1.15, label: 'Roomy' },
] as const;

/** Corner radius in rem. */
export const CORNERS = [
  { value: 0, label: 'Square' },
  { value: 0.375, label: 'Default' },
  { value: 0.625, label: 'Round' },
] as const;

/** Fonts every system has; `other` is one installed on the device, by name. */
export const FONTS = [
  { value: 'system', label: 'System' },
  { value: 'serif', label: 'Serif' },
  { value: 'mono', label: 'Monospace' },
  { value: 'other', label: 'Installed font' },
] as const;
export type FontChoice = (typeof FONTS)[number]['value'];

/** Text colors that stay readable in every look, light and dark. */
export const TEXT_COLORS = [
  { value: 'plain', label: 'Like the text', css: '' },
  { value: 'gold', label: 'Gold', css: 'var(--ui-warning)' },
  { value: 'main', label: 'Main color', css: 'var(--ui-primary)' },
  { value: 'second', label: 'Second color', css: 'var(--ui-secondary)' },
  { value: 'blue', label: 'Blue', css: 'var(--ui-info)' },
  { value: 'green', label: 'Green', css: 'var(--ui-success)' },
  { value: 'muted', label: 'Muted', css: 'var(--ui-text-muted)' },
] as const;
export type TextColor = (typeof TEXT_COLORS)[number]['value'];

/** Where the pictures of a turn stand; beside the text only while it stays wide enough. */
export const PICTURE_SIDES = [
  { value: 'under', label: 'Under the text' },
  { value: 'left', label: 'Left' },
  { value: 'right', label: 'Right' },
] as const;
export type PictureSide = (typeof PICTURE_SIDES)[number]['value'];

/** The most a picture in a turn takes in either direction, in rem. */
export const PICTURE_SIZES = [
  { value: 12, label: 'Small' },
  { value: 24, label: 'Medium' },
  { value: 40, label: 'Large' },
  { value: 0, label: 'My own' },
] as const;
/** Each side of the user's own box, in pixels; the controls need the least. */
export const PICTURE_SIDE_LENGTH: SizeRange = { min: 160, max: 4000 };

export interface Appearance {
  chatSize: number;
  appSize: number;
  chatLine: number;
  chatGap: number;
  chatFont: FontChoice;
  /** Name of the installed font while `chatFont` is `other`. */
  chatFontName: string;
  appFont: FontChoice;
  appFontName: string;
  /** Color of "quoted speech" in messages. */
  speech: TextColor;
  /** Color of *emphasized text* in messages. */
  action: TextColor;
  /** Who wrote a message shows as a picture beside the name. */
  chatAvatars: boolean;
  pictureSide: PictureSide;
  pictureSize: number;
  /** The box while `pictureSize` is 0. */
  pictureWidth: number;
  pictureHeight: number;
  /** Pictures that a story puts behind the messages are shown. */
  backgrounds: boolean;
  /** Percent, for a background that names none; and the most any gets. */
  backgroundOpacity: number;
  backgroundMax: number;
  density: number;
  corners: number;
}

export const DEFAULT_APPEARANCE: Readonly<Appearance> = {
  chatSize: 16,
  appSize: 14,
  chatLine: 1.5,
  chatGap: 0.75,
  chatFont: 'system',
  chatFontName: '',
  appFont: 'system',
  appFontName: '',
  speech: 'gold',
  action: 'muted',
  chatAvatars: true,
  pictureSide: 'under',
  pictureSize: 24,
  pictureWidth: 480,
  pictureHeight: 480,
  backgrounds: false,
  backgroundOpacity: 40,
  backgroundMax: 100,
  density: 1,
  corners: 0.375,
};

export const CUSTOM_CSS_MAX = 20_000;
const FONT_NAME_MAX = 80;

function sizeIn(value: unknown, range: SizeRange, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(range.max, Math.max(range.min, Math.round(value)));
}

function oneOf<T>(options: readonly { value: T }[], value: unknown, fallback: T): T {
  return options.find((option) => option.value === value)?.value ?? fallback;
}

function fontName(value: unknown): string {
  return typeof value === 'string' ? value.slice(0, FONT_NAME_MAX) : '';
}

/** A stored value with everything unknown or out of range at its default. */
export function parseAppearance(value: unknown): Appearance {
  const raw = isRecord(value) ? value : {};
  const base = DEFAULT_APPEARANCE;
  return {
    chatSize: sizeIn(raw.chatSize, CHAT_SIZE, base.chatSize),
    appSize: sizeIn(raw.appSize, APP_SIZE, base.appSize),
    chatLine: oneOf<number>(LINE_HEIGHTS, raw.chatLine, base.chatLine),
    chatGap: oneOf<number>(PARAGRAPH_GAPS, raw.chatGap, base.chatGap),
    chatFont: oneOf<FontChoice>(FONTS, raw.chatFont, base.chatFont),
    chatFontName: fontName(raw.chatFontName),
    appFont: oneOf<FontChoice>(FONTS, raw.appFont, base.appFont),
    appFontName: fontName(raw.appFontName),
    speech: oneOf<TextColor>(TEXT_COLORS, raw.speech, base.speech),
    action: oneOf<TextColor>(TEXT_COLORS, raw.action, base.action),
    chatAvatars: typeof raw.chatAvatars === 'boolean' ? raw.chatAvatars : base.chatAvatars,
    pictureSide: oneOf<PictureSide>(PICTURE_SIDES, raw.pictureSide, base.pictureSide),
    pictureSize: oneOf<number>(PICTURE_SIZES, raw.pictureSize, base.pictureSize),
    pictureWidth: sizeIn(raw.pictureWidth, PICTURE_SIDE_LENGTH, base.pictureWidth),
    pictureHeight: sizeIn(raw.pictureHeight, PICTURE_SIDE_LENGTH, base.pictureHeight),
    backgrounds: typeof raw.backgrounds === 'boolean' ? raw.backgrounds : base.backgrounds,
    backgroundOpacity: sizeIn(raw.backgroundOpacity, BACKGROUND_OPACITY, base.backgroundOpacity),
    backgroundMax: sizeIn(raw.backgroundMax, BACKGROUND_OPACITY, base.backgroundMax),
    density: oneOf<number>(DENSITIES, raw.density, base.density),
    corners: oneOf<number>(CORNERS, raw.corners, base.corners),
  };
}

/** The most a picture in a turn takes, as CSS lengths. */
export function pictureBox(
  look: Pick<Appearance, 'pictureSize' | 'pictureWidth' | 'pictureHeight'>,
): { width: string; height: string } {
  if (look.pictureSize === 0) return { width: `${look.pictureWidth}px`, height: `${look.pictureHeight}px` };
  const longest = `min(${look.pictureSize}rem, 70svh)`;
  return { width: longest, height: longest };
}

const SERIF = 'ui-serif, Georgia, Cambria, "Times New Roman", serif';

function fontCss(choice: FontChoice, name: string): string {
  if (choice === 'serif') return SERIF;
  if (choice === 'mono') return 'var(--font-mono)';
  // Quotes and backslashes could end the string; no font name has them.
  const clean = name.replace(/["\\\n\r]/g, '').trim();
  return choice === 'other' && clean ? `"${clean}", ui-sans-serif, system-ui, sans-serif` : '';
}

const colorCss = (color: TextColor): string =>
  TEXT_COLORS.find((option) => option.value === color)?.css ?? '';

const rounded = (value: number): number => Math.round(value * 10_000) / 10_000;

/**
 * Root styles for an appearance; '' leaves the shipped value. The app size is
 * the root font size, which every rem follows. The chat size is written in rem
 * with that scale taken out again, so each size changes only its own text and
 * both still follow the browser's own default size.
 */
export function appearanceStyles(look: Appearance): Record<string, string> {
  const base = DEFAULT_APPEARANCE;
  const scale = look.appSize / base.appSize;
  const chatRem = rounded(look.chatSize / 16 / scale);
  return {
    'font-size': scale === 1 ? '' : `${rounded(scale * 100)}%`,
    '--text-chat': chatRem === 1 ? '' : `${chatRem}rem`,
    '--text-chat--line-height': look.chatLine === base.chatLine ? '' : String(look.chatLine),
    '--chat-gap': look.chatGap === base.chatGap ? '' : `${look.chatGap}em`,
    '--font-chat': fontCss(look.chatFont, look.chatFontName),
    '--font-sans': fontCss(look.appFont, look.appFontName),
    '--chat-speech': colorCss(look.speech),
    '--chat-action': colorCss(look.action),
    '--spacing': look.density === base.density ? '' : `${rounded(look.density * 0.25)}rem`,
    '--ui-radius': look.corners === base.corners ? '' : `${look.corners}rem`,
  };
}
