// Theme toggle bound to the synced ui.prefs theme preference. The pref row is
// the single owner; App.vue watches prefs.theme and calls useTheme().setMode.
import type { ComputedRef, Ref } from 'vue';
import { useTheme } from '@/design';
import type { ThemeMode } from '@/design';
import { useUiStateStore } from '@/stores';

export interface UseAppTheme {
  mode: Ref<ThemeMode>;
  isDark: ComputedRef<boolean>;
  toggle: () => void;
  setMode: (mode: ThemeMode) => void;
}

export function useAppTheme(): UseAppTheme {
  const theme = useTheme();
  const ui = useUiStateStore();

  function setMode(mode: ThemeMode): void {
    void ui.setPref('theme', mode);
  }

  function toggle(): void {
    setMode(theme.mode.value === 'dark' ? 'light' : 'dark');
  }

  return { mode: theme.mode, isDark: theme.isDark, toggle, setMode };
}
