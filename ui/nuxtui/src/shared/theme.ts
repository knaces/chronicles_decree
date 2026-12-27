// Synced theme and look preferences shared by UI-state defaults and their bridges.

/** Synced theme preference; `system` maps to @vueuse auto color mode. */
export type ThemePreference = 'light' | 'dark' | 'system';

/** The color sets, in menu order. `plain` is theme.css alone; the others are blocks in design/looks.css. */
export const LOOKS = [
  { value: 'paper', label: 'Paper' },
  { value: 'candlelight', label: 'Candlelight' },
  { value: 'peach', label: 'Peach' },
  { value: 'dusk', label: 'Dusk' },
  { value: 'lagoon', label: 'Lagoon' },
  { value: 'velvet', label: 'Velvet' },
  { value: 'plain', label: 'Plain' },
  { value: 'contrast', label: 'High contrast' },
] as const;

export type LookPreference = (typeof LOOKS)[number]['value'];

export const DEFAULT_LOOK: LookPreference = 'paper';

export function isLook(value: unknown): value is LookPreference {
  return LOOKS.some((look) => look.value === value);
}
