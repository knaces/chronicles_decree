/**
 * Color-mode bridge between the synced `ui.prefs.theme` value and Nuxt UI's
 * @vueuse color mode. `ui.prefs.theme` is the single persisted owner
 * ('light' | 'dark' | 'system'); @vueuse stores the applied preference in
 * `COLOR_MODE_STORAGE_KEY` and toggles `dark` on `<html>`. Nuxt UI's own binding
 * is off (design/theme.ts), since its key is one for all interfaces of the
 * server. This module is the only code that touches the storage key (through
 * @vueuse, never bare localStorage).
 * The `stores/uiState.ts` watcher owns applying the synced row to
 * `applyColorMode`; writes go through `uiState.setPref('theme', ...)`.
 */
import { useColorMode, useDark, useStorage } from '@vueuse/core';
import { DEFAULT_LOOK, isLook } from '@/shared/theme';
import type { LookPreference, ThemePreference } from '@/shared/theme';
import { ownKey } from '@/shared/ui-id';

export type ColorModeSetting = 'light' | 'dark' | 'auto';

export const COLOR_MODE_STORAGE_KEY = ownKey('vueuse-color-scheme');

/** Map the synced `ui.prefs.theme` value to the @vueuse color-mode preference. */
export function toColorModeSetting(preference: ThemePreference): ColorModeSetting {
  return preference === 'system' ? 'auto' : preference;
}

interface ColorModeBridge {
  /** Boolean projection installed by @vueuse `useDark` (owns the `dark` class). */
  isDark: ReturnType<typeof useDark>;
  /** Raw preference ref including 'auto' (system), persisted to the storage key. */
  mode: ReturnType<typeof useColorMode>;
}

let bridge: ColorModeBridge | undefined;

function colorModeBridge(): ColorModeBridge {
  if (!bridge) {
    bridge = {
      isDark: useDark({ storageKey: COLOR_MODE_STORAGE_KEY }),
      mode: useColorMode({
        storageKey: COLOR_MODE_STORAGE_KEY,
        modes: { auto: '', light: '', dark: 'dark' },
      }),
    };
  }
  return bridge;
}

/** Light or dark as last used in this browser, before the synced value arrives. */
export function startColorMode(): void {
  colorModeBridge();
}

/**
 * Apply a `ui.prefs.theme` value to @vueuse's color mode (`dark` class on
 * `<html>`). `system` maps to `auto` so
 * @vueuse follows the live OS preference; explicit light/dark stay stable when
 * the OS preference later changes.
 */
export function applyColorMode(preference: ThemePreference): ColorModeSetting {
  const setting = toColorModeSetting(preference);
  const { mode } = colorModeBridge();
  mode.value = setting;
  return setting;
}

/** Keeps this device's last look, so a window opens in it before the synced value arrives. */
export const LOOK_STORAGE_KEY = ownKey('nuxtui-look');

/**
 * Set the look as `data-look` on `<html>`, where design/looks.css picks it up.
 * `ui.prefs.look` is the persisted owner; without a value the last one is used.
 */
export function applyLook(look?: LookPreference): void {
  if (typeof document === 'undefined') return;
  const stored = useStorage<string>(LOOK_STORAGE_KEY, DEFAULT_LOOK);
  if (look) stored.value = look;
  document.documentElement.dataset.look = isLook(stored.value) ? stored.value : DEFAULT_LOOK;
}
