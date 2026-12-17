/**
 * Light/dark theme composable (design layer, self-contained).
 *
 * Owns the `.app-dark` class on `document.documentElement`. The reactive `mode`
 * is module-wide so every consumer sees the same value. Initial mode resolves
 * in order: explicit stored value passed to `useTheme(stored)` -> `localStorage`
 * key `chronicles.theme` -> `prefers-color-scheme` -> `light`. The system
 * preference is only an initial default, never a live listener. Later the
 * uiState prefs store is expected to call `setMode` with the synced preference.
 */
import { computed, ref, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'

export type ThemeMode = 'light' | 'dark'

export interface UseTheme {
  /** Current theme mode (writable ref; updates apply the class and persist). */
  mode: Ref<ThemeMode>
  /** Convenience flag: `mode === 'dark'`. */
  isDark: ComputedRef<boolean>
  /** Set an explicit mode; invalid values are ignored. */
  setMode: (mode: ThemeMode) => void
  /** Flip between light and dark. */
  toggle: () => void
}

export const THEME_STORAGE_KEY = 'chronicles.theme'
export const DARK_CLASS = 'app-dark'

function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark'
}

function readStoredMode(): ThemeMode | null {
  if (typeof localStorage === 'undefined') return null
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY)
    return isThemeMode(raw) ? raw : null
  } catch {
    // Storage can throw when blocked (privacy modes); fall through to system default.
    return null
  }
}

function readSystemMode(): ThemeMode {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'light'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function applyModeClass(mode: ThemeMode): void {
  if (typeof document === 'undefined') return
  document.documentElement.classList.toggle(DARK_CLASS, mode === 'dark')
}

function persistMode(mode: ThemeMode): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(THEME_STORAGE_KEY, mode)
  } catch {
    // Storage can throw when blocked or full; the in-memory mode still applies.
  }
}

function resolveInitialMode(stored?: ThemeMode | null): ThemeMode {
  return (isThemeMode(stored) ? stored : null) ?? readStoredMode() ?? readSystemMode()
}

const mode = ref<ThemeMode>(resolveInitialMode())

applyModeClass(mode.value)

watch(
  mode,
  (value) => {
    applyModeClass(value)
    persistMode(value)
  },
  { flush: 'sync' },
)

const isDark = computed(() => mode.value === 'dark')

function setMode(next: ThemeMode): void {
  if (!isThemeMode(next)) return
  mode.value = next
}

function toggle(): void {
  setMode(mode.value === 'dark' ? 'light' : 'dark')
}

export function useTheme(stored?: ThemeMode | null): UseTheme {
  if (isThemeMode(stored) && stored !== mode.value) setMode(stored)
  return { mode, isDark, setMode, toggle }
}
