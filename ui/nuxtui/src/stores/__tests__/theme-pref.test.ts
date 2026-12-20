// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import type { UiStateDoc } from '@/sync';

const mocks = vi.hoisted(() => ({
  docs$: undefined as any,
  writeUiStateValue: vi.fn(),
}));

vi.mock('@/sync', async () => {
  const { BOOTING_SYNC_STATUS } = await import('@/sync/worker-rpc');
  const { BehaviorSubject, of } = await import('rxjs');
  const status = {
    state: 'authenticated',
    capabilities: null,
    authStatus: null,
    account: null,
    authMode: 'single',
    hasAccounts: true,
    setupAllowed: false,
    needsSetup: false,
    error: null,
    online: true,
    updatedAt: 1,
  };
  const docs$ = new BehaviorSubject<UiStateDoc[]>([]);
  mocks.docs$ = docs$;
  const applyMergePatch = (target: unknown, patch: Record<string, unknown>): unknown => {
    const base =
      target && typeof target === 'object' && !Array.isArray(target)
        ? { ...(target as Record<string, unknown>) }
        : {};
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete base[key];
      else if (value && typeof value === 'object' && !Array.isArray(value)) {
        base[key] = applyMergePatch(base[key], value as Record<string, unknown>);
      } else if (value !== undefined) {
        base[key] = value;
      }
    }
    return base;
  };
  const sync = {
    status$: of(status),
    observeUiState: () => docs$.asObservable(),
    observeOutbox: () => of([]),
    observeUiStateHydrated: () => of(false),
    writeUiStateValue: mocks.writeUiStateValue,
  };
  return { BOOTING_SYNC_STATUS, applyMergePatch, sync };
});

import { COLOR_MODE_STORAGE_KEY } from '@/app/color-mode';
import { useUiStateStore } from '../uiState';

function themeDoc(value: string): UiStateDoc {
  return {
    ui: 'nuxtui',
    namespace: 'ui.prefs',
    key: 'theme',
    scope: 'ui',
    value,
    revision: 1,
    schemaVersion: 1,
    updatedAt: 1,
    pending: false,
    localUpdatedAt: 1,
  };
}

async function flushUi(): Promise<void> {
  for (let i = 0; i < 3; i++) await nextTick();
}

function storedKeys(): string[] {
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key !== null) keys.push(key);
  }
  return keys.sort();
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  document.documentElement.className = '';
  localStorage.clear();
  mocks.docs$.next([]);
});

describe('theme preference owner', () => {
  it('does not touch color-mode storage until a ui.prefs.theme row exists', async () => {
    const ui = useUiStateStore();
    ui.init();
    await flushUi();
    expect(ui.prefs.theme).toBe('system');
    expect(localStorage.length).toBe(0);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('applies the dark class from the synced ui.prefs theme row', async () => {
    const ui = useUiStateStore();
    ui.init();

    mocks.docs$.next([themeDoc('dark')]);
    await flushUi();
    expect(ui.prefs.theme).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(localStorage.getItem(COLOR_MODE_STORAGE_KEY)).toBe('dark');
    expect(storedKeys()).toEqual([COLOR_MODE_STORAGE_KEY]);

    mocks.docs$.next([themeDoc('light')]);
    await flushUi();
    expect(ui.prefs.theme).toBe('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(localStorage.getItem(COLOR_MODE_STORAGE_KEY)).toBe('light');
    expect(storedKeys()).toEqual([COLOR_MODE_STORAGE_KEY]);
  });

  it('maps the system theme preference to the auto color-mode setting', async () => {
    const ui = useUiStateStore();
    mocks.docs$.next([themeDoc('system')]);
    await flushUi();
    expect(ui.prefs.theme).toBe('system');
    expect(localStorage.getItem(COLOR_MODE_STORAGE_KEY)).toBe('auto');
    expect(storedKeys()).toEqual([COLOR_MODE_STORAGE_KEY]);
  });

  it('writes the theme preference through the uiState store', async () => {
    mocks.writeUiStateValue.mockResolvedValueOnce({ row: {}, outbox: {} });
    const ui = useUiStateStore();
    await expect(ui.setPref('theme', 'dark')).resolves.toBe(true);
    expect(mocks.writeUiStateValue).toHaveBeenCalledWith(
      { namespace: 'ui.prefs', key: 'theme', scope: 'ui' },
      'dark',
    );
  });
});
