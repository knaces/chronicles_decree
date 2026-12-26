/**
 * Color-mode bridge between the synced `ui.prefs.theme` value and Nuxt UI's
 * @vueuse color mode. `ui.prefs.theme` is the single persisted owner
 * ('light' | 'dark' | 'system'); @vueuse stores the applied preference in
 * `vueuse-color-scheme` and toggles `dark` on `<html>` (Nuxt UI's vue plugin
 * installs the same @vueuse `useDark` binding). This module is the only code
 * that touches that storage key (through @vueuse, never bare localStorage).
 * The `stores/uiState.ts` watcher owns applying the synced row to
 * `applyColorMode`; writes go through `uiState.setPref('theme', ...)`.
 */
import { useColorMode, useDark, useStorage } from '@vueuse/core';
import { DEFAULT_LOOK, isLook } from '@/shared/theme';
import type { LookPreference, ThemePreference } from '@/shared/theme';

export type ColorModeSetting = 'light' | 'dark' | 'auto';

/** Storage key shared with @nuxt/ui's plugin-installed @vueuse `useDark`. */
export const COLOR_MODE_STORAGE_KEY = 'vueuse-color-scheme';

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

/**
 * Apply a `ui.prefs.theme` value to @vueuse's color mode (`dark` class on
 * `<html>`, storage key `vueuse-color-scheme`). `system` maps to `auto` so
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
export const LOOK_STORAGE_KEY = 'nuxtui-look';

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
