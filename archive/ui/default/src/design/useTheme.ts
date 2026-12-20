/**
 * Light/dark theme composable (design layer, self-contained).
 *
 * Owns the `.app-dark` class on `document.documentElement`. The reactive `mode`
 * is module-wide so every consumer sees the same value. Initial mode resolves
 * from an explicit value passed to `useTheme(stored)` -> `prefers-color-scheme`
 * -> `light` (the system preference is only an initial default, never a live
 * listener). The synced `ui.prefs.theme` row is the single persisted owner:
 * App.vue watches the prefs row and calls `setMode`, while writes go through
 * `useAppTheme` -> `uiState.setPref('theme', ...)`.
 */
import { computed, ref, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'

export type ThemeMode = 'light' | 'dark'

export interface UseTheme {
  /** Current theme mode (writable ref; updates apply the class). */
  mode: Ref<ThemeMode>
  /** Convenience flag: `mode === 'dark'`. */
  isDark: ComputedRef<boolean>
  /** Set an explicit mode; invalid values are ignored. */
  setMode: (mode: ThemeMode) => void
  /** Flip between light and dark. */
  toggle: () => void
}

export const DARK_CLASS = 'app-dark'

function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark'
}

function readSystemMode(): ThemeMode {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'light'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function applyModeClass(mode: ThemeMode): void {
  if (typeof document === 'undefined') return
  document.documentElement.classList.toggle(DARK_CLASS, mode === 'dark')
}

function resolveInitialMode(stored?: ThemeMode | null): ThemeMode {
  return (isThemeMode(stored) ? stored : null) ?? readSystemMode()
}

const mode = ref<ThemeMode>(resolveInitialMode())

applyModeClass(mode.value)

watch(
  mode,
  (value) => {
    applyModeClass(value)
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
