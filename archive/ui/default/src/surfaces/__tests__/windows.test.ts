// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WindowRecord } from '../../stores/uistate-core';

const h = vi.hoisted(() => ({
  ui: null as any,
}));

vi.mock('@/stores', () => ({
  useUiStateStore: () => h.ui,
}));

import {
  buildWindowRecord,
  focusSurfaceWindow,
  openSurfaceWindow,
  restoreWindows,
} from '../windows';

const opened: WindowRecord[] = [];

beforeEach(() => {
  opened.length = 0;
  h.ui = {
    recordWindowOpen: vi.fn(async (record: WindowRecord) => {
      opened.push(record);
      return true;
    }),
    markWindowOpen: vi.fn(async () => true),
    openWindows: [] as WindowRecord[],
  };
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('window record builder', () => {
  it('builds the shared ui.windows record input with serialized context', () => {
    expect(
      buildWindowRecord(
        'party',
        { surfaceId: 'party', chatId: 'c1', tab: 'roster', extra: { mode: 'grid' } },
        'chat:c1',
      ),
    ).toEqual({
      surface: 'party',
      instanceKey: 'chat:c1',
      host: 'window',
      context: { chat: 'c1', tab: 'roster', extra: { mode: 'grid' } },
    });

    expect(buildWindowRecord('notifications', { surfaceId: 'notifications' }, 'profile')).toEqual({
      surface: 'notifications',
      instanceKey: 'profile',
      host: 'window',
    });
  });

  it('reuses the builder payload when opening a surface window', () => {
    const win = {} as Window;
    vi.spyOn(window, 'open').mockReturnValue(win);
    const result = openSurfaceWindow('party', { surfaceId: 'party', chatId: 'c1' });
    expect(result).toBe(win);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      surface: 'party',
      host: 'window',
    });
    expect(opened[0]?.context).toBeDefined();
  });
});

describe('window restore helpers', () => {
  it('lists only window-hosted known surfaces on the explicit restore action', () => {
    h.ui.openWindows = [
      { surface: 'party', instanceKey: 'chat:c1', host: 'window', open: true },
      { surface: 'party', instanceKey: 'chat:c1', host: 'rail', open: true },
      { surface: 'ghost', instanceKey: 'x', host: 'window', open: true },
    ];
    const open = vi.spyOn(window, 'open').mockReturnValue({} as Window);
    expect(restoreWindows()).toBe(1);
    expect(open).toHaveBeenCalledTimes(1);
    expect(focusSurfaceWindow('party', 'chat:c1')).toBe(false);
  });
});
