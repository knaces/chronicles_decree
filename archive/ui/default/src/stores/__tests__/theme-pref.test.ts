// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { DARK_CLASS, useTheme } from '@/design/useTheme';

beforeEach(() => {
  document.documentElement.classList.remove(DARK_CLASS);
  localStorage.clear();
});

describe('theme preference owner', () => {
  it('applies the dark class from synced prefs without touching localStorage', () => {
    const theme = useTheme();
    theme.setMode('dark');
    expect(theme.mode.value).toBe('dark');
    expect(theme.isDark.value).toBe(true);
    expect(document.documentElement.classList.contains(DARK_CLASS)).toBe(true);
    theme.toggle();
    expect(theme.mode.value).toBe('light');
    expect(document.documentElement.classList.contains(DARK_CLASS)).toBe(false);
    expect(localStorage.length).toBe(0);
  });
});
