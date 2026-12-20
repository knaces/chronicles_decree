// @vitest-environment happy-dom
import { nextTick } from 'vue';
import { beforeEach, describe, expect, it } from 'vitest';
import { COLOR_MODE_STORAGE_KEY, applyColorMode, toColorModeSetting } from '@/app/color-mode';

beforeEach(() => {
  document.documentElement.className = '';
  localStorage.clear();
});

describe('color-mode bridge', () => {
  it('maps ui.prefs theme values to @vueuse color-mode preferences', () => {
    expect(toColorModeSetting('light')).toBe('light');
    expect(toColorModeSetting('dark')).toBe('dark');
    expect(toColorModeSetting('system')).toBe('auto');
  });

  it('applies the dark class and stores the synced preference in vueuse-color-scheme', async () => {
    expect(applyColorMode('dark')).toBe('dark');
    await nextTick();
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(localStorage.getItem(COLOR_MODE_STORAGE_KEY)).toBe('dark');

    expect(applyColorMode('light')).toBe('light');
    await nextTick();
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(localStorage.getItem(COLOR_MODE_STORAGE_KEY)).toBe('light');

    expect(applyColorMode('system')).toBe('auto');
    await nextTick();
    expect(localStorage.getItem(COLOR_MODE_STORAGE_KEY)).toBe('auto');
  });
});
