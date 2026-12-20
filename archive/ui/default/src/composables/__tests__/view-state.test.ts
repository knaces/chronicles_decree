import { describe, expect, it, vi } from 'vitest';
import {
  mergeViewState,
  persistedSelection,
  persistedTab,
  readViewState,
  writeViewState,
} from '../view-state';
import type { ViewStateStoreLike } from '../view-state';

function makeStore(initial: Record<string, unknown> = {}) {
  const rows = new Map<string, unknown>(
    Object.entries(initial).map(([key, value]) => [key, value]),
  );
  const setSurfaceState = vi.fn(
    async (surfaceId: string, scope: string, value: unknown) => {
      rows.set(`surface|${surfaceId}|${scope}`, value);
      return true;
    },
  );
  const recordEditorState = vi.fn(
    async (surfaceId: string, value: unknown, scope = 'ui') => {
      rows.set(`editor|${surfaceId}|${scope}`, value);
      return true;
    },
  );
  const store: ViewStateStoreLike = {
    getSurfaceState<T>(surfaceId: string, scope = 'ui', fallback?: T): T | undefined {
      const value = rows.get(`surface|${surfaceId}|${scope}`) as T | undefined;
      return value === undefined ? fallback : value;
    },
    getEditorState<T>(surfaceId: string, scope = 'ui', fallback?: T): T | undefined {
      const value = rows.get(`editor|${surfaceId}|${scope}`) as T | undefined;
      return value === undefined ? fallback : value;
    },
    setSurfaceState,
    recordEditorState,
  };
  return { store, rows, setSurfaceState, recordEditorState };
}

describe('view-state persistence helpers', () => {
  it('reads defaults without creating rows when absent', () => {
    const { store, rows, setSurfaceState, recordEditorState } = makeStore();
    expect(readViewState(store, 'surface', 'settings', 'ui', { scroll: {} })).toEqual({ scroll: {} });
    expect(readViewState(store, 'editor', 'chat-settings', 'chat:c1', { tab: 'general' })).toEqual({
      tab: 'general',
    });
    expect(rows.size).toBe(0);
    expect(setSurfaceState).not.toHaveBeenCalled();
    expect(recordEditorState).not.toHaveBeenCalled();
  });

  it('merges persisted objects over defaults and ignores malformed values', () => {
    expect(mergeViewState({ tab: 'lore' }, { tab: 'general', scroll: 0 })).toEqual({
      tab: 'lore',
      scroll: 0,
    });
    expect(mergeViewState('bad', { tab: 'general' })).toEqual({ tab: 'general' });
    expect(mergeViewState(42, 'general')).toBe('general');
    expect(mergeViewState('scroll', 'general')).toBe('scroll');
    expect(mergeViewState(undefined, { tab: 'general' })).toEqual({ tab: 'general' });
  });

  it('reads and writes surface vs editor rows under the right scope', async () => {
    const { store, rows } = makeStore();
    await writeViewState(store, 'surface', 'settings', 'ui', { scroll: { profile: 120 } });
    await writeViewState(store, 'editor', 'chat-settings', 'chat:c1', { tab: 'party' });
    expect(rows.get('surface|settings|ui')).toEqual({ scroll: { profile: 120 } });
    expect(rows.get('editor|chat-settings|chat:c1')).toEqual({ tab: 'party' });
    expect(readViewState(store, 'surface', 'settings', 'ui', { scroll: {} })).toEqual({
      scroll: { profile: 120 },
    });
    expect(readViewState(store, 'editor', 'chat-settings', 'chat:c1', { tab: 'general' })).toEqual({
      tab: 'party',
    });
    // Different chat scope stays isolated.
    expect(readViewState(store, 'editor', 'chat-settings', 'chat:c2', { tab: 'general' })).toEqual({
      tab: 'general',
    });
  });

  it('validates persisted tabs and selections against current options', () => {
    const tabs = ['general', 'party', 'images'] as const;
    expect(persistedTab('party', tabs, 'general')).toBe('party');
    expect(persistedTab('removed', tabs, 'general')).toBe('general');
    expect(persistedTab(7, tabs, 'general')).toBe('general');
    expect(persistedSelection('c2', ['c1', 'c2'])).toBe('c2');
    expect(persistedSelection('gone', ['c1', 'c2'])).toBeNull();
    expect(persistedSelection('gone', ['c1'], 'c1')).toBe('c1');
    expect(persistedSelection(null, ['c1'])).toBeNull();
  });
});
