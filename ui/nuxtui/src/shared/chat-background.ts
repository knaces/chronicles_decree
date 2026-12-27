// How a background picture shows: a card or command proposes, the user's own
// settings decide, and the text on it stays readable.
import type { Appearance } from './appearance';

export type BackgroundFit = 'fill' | 'fit' | 'stretch';

export interface BackgroundLook {
  /** Percent. */
  opacity: number;
  fit: BackgroundFit;
  /** How much of the page color lies over the picture under text, in percent. */
  veil: number;
}

export interface ShownBackground extends BackgroundLook {
  src: string;
}

/** Percent of the picture that may show through under text: the most at which
    text stays readable in every look (design/__tests__/contrast.test.ts). */
export const BEHIND_TEXT = 10;

export function shownBackground(
  asked: { opacity?: number; fit?: string },
  own: Pick<Appearance, 'backgrounds' | 'backgroundOpacity' | 'backgroundMax'>,
): BackgroundLook | null {
  if (!own.backgrounds) return null;
  const opacity = Math.min(asked.opacity || own.backgroundOpacity, own.backgroundMax);
  return {
    opacity,
    fit: asked.fit === 'fit' || asked.fit === 'stretch' ? asked.fit : 'fill',
    veil: Math.max(0, Math.ceil(100 - (100 * BEHIND_TEXT) / opacity)),
  };
}
