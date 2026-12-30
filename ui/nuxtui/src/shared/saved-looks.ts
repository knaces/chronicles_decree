// A saved look: everything about how the app looks under one name, so it can be
// switched, kept as a file and given to someone else. Kept as the preference
// `savedLooks`, an object by id, so two windows saving at once keep both.
import { CUSTOM_CSS_MAX, DEFAULT_APPEARANCE, parseAppearance } from './appearance';
import type { Appearance } from './appearance';
import { isRecord, sameJson } from './json';
import { DEFAULT_LOOK, isLook } from './theme';
import type { LookPreference, ThemePreference } from './theme';

export interface LookValues {
  theme: ThemePreference;
  /** Color set. */
  look: LookPreference;
  appearance: Appearance;
  customCss: string;
}

export interface SavedLook extends LookValues {
  name: string;
}

export type SavedLooks = Record<string, SavedLook>;

export const LOOK_NAME_MAX = 60;
/** All of them share one stored value of at most 1 MB. */
export const SAVED_LOOKS_MAX = 40;

/** The app as it comes. */
export const ORIGINAL_LOOK: Readonly<LookValues> = {
  theme: 'system',
  look: DEFAULT_LOOK,
  appearance: { ...DEFAULT_APPEARANCE },
  customCss: '',
};

/** Unknown or missing parts get the value the app comes with; null without a name. */
export function parseSavedLook(raw: unknown): SavedLook | null {
  if (!isRecord(raw) || typeof raw.name !== 'string') return null;
  const name = raw.name.trim().slice(0, LOOK_NAME_MAX);
  if (!name) return null;
  return {
    name,
    theme: raw.theme === 'light' || raw.theme === 'dark' ? raw.theme : 'system',
    look: isLook(raw.look) ? raw.look : DEFAULT_LOOK,
    appearance: parseAppearance(raw.appearance),
    customCss: typeof raw.customCss === 'string' ? raw.customCss.slice(0, CUSTOM_CSS_MAX) : '',
  };
}

export function parseSavedLooks(raw: unknown): SavedLooks {
  const out: SavedLooks = {};
  for (const [id, value] of Object.entries(isRecord(raw) ? raw : {})) {
    const look = parseSavedLook(value);
    if (look) out[id] = look;
  }
  return out;
}

export function sameLook(a: LookValues, b: LookValues): boolean {
  return (
    a.theme === b.theme && a.look === b.look && a.customCss === b.customCss && sameJson(a.appearance, b.appearance)
  );
}

/** Addresses outside the app that style rules load something from, such as a font. */
export function cssLoads(css: string): string[] {
  const hosts = [...css.matchAll(/(?:https?:)?\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi)].map((match) => match[1]!);
  return [...new Set(hosts)];
}
