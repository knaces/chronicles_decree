// Browser-window openers and tracked instances (multi-monitor mechanism).
// Real browser windows are peers over the shared sync layer; this module only
// opens/focuses them, records instances in ui.windows, and builds popout URLs.
import { useUiStateStore } from '@/stores';
import type { JsonValue } from '../contracts/common';
import { canHostSurface, canMoveSurfaceToRail, getSurface } from './registry';
import {
  surfaceContextFromJson,
  surfaceContextToJson,
} from './context-json';
import type { SurfaceContext } from './types';
import {
  buildPageWindowUrl,
  buildPopoutUrl,
  windowNameForPage,
  windowNameForSurface,
} from './urls';
import type { QueryInput } from './urls';

/** Live browser windows tracked by target name so a re-open focuses them. */
const tracked = new Map<string, Window>();

function baseUrl(): string {
  return import.meta.env.BASE_URL;
}

function withSurfaceId(surfaceId: string, context?: SurfaceContext): SurfaceContext {
  return { ...(context ?? {}), surfaceId };
}

export interface WindowRecordInput {
  surface: string;
  instanceKey: string;
  host: 'window';
  context?: JsonValue;
}

/** Shared `ui.windows` record input for a window-hosted surface instance. */
export function buildWindowRecord(
  surfaceId: string,
  ctx: SurfaceContext,
  instanceKey: string,
): WindowRecordInput {
  const context = surfaceContextToJson(ctx);
  return {
    surface: surfaceId,
    instanceKey,
    host: 'window',
    ...(context !== undefined ? { context } : {}),
  };
}

/**
 * Open a surface in its own browser window (or focus the tracked instance).
 * Persists the open instance in ui.windows so rails show a popped-out slot and
 * restoreWindows() can reopen it from an explicit user action.
 */
export function openSurfaceWindow(surfaceId: string, context?: SurfaceContext): Window | null {
  const def = getSurface(surfaceId);
  if (!def) return null;
  // Declared-host enforcement: only surfaces whose registry hosts include
  // `window` (and that are not self-dialogs) may open in their own window.
  if (!canHostSurface(surfaceId, 'window')) return null;
  if (typeof window === 'undefined') return null;
  const ctx = withSurfaceId(surfaceId, context);
  const instanceKey = def.instanceKey(ctx);
  const name = windowNameForSurface(surfaceId, instanceKey);
  const ui = useUiStateStore();
  const record = buildWindowRecord(surfaceId, ctx, instanceKey);

  const existing = tracked.get(name);
  if (existing && !existing.closed) {
    try {
      existing.focus();
    } catch {
      // Focus can throw when the window is cross-origin or closing; ignore.
    }
    void ui.recordWindowOpen(record);
    return existing;
  }

  const url = buildPopoutUrl(surfaceId, ctx, baseUrl());
  const opened = window.open(url, name, 'popup=yes');
  if (!opened) return null;
  tracked.set(name, opened);
  void ui.recordWindowOpen(record);
  return opened;
}

/** Focus a tracked surface window by instance; false when it is gone/untracked. */
export function focusSurfaceWindow(surfaceId: string, instanceKey: string): boolean {
  const name = windowNameForSurface(surfaceId, instanceKey);
  const win = tracked.get(name);
  if (!win || win.closed) {
    tracked.delete(name);
    return false;
  }
  try {
    win.focus();
    return true;
  } catch {
    return false;
  }
}

/** Return a popped-out surface to its docked rail slot (keeps the OS window). */
export function dockSurfaceWindow(surfaceId: string, instanceKey: string): Promise<boolean> {
  const ui = useUiStateStore();
  return ui.markWindowOpen(surfaceId, instanceKey, false);
}

/**
 * Move/activate a declared rail-hostable surface in the target rail side.
 * Refuses surfaces whose registry hosts do not declare that rail (window
 * chrome only offers declared transfers). Returns false when not declared.
 */
export function moveSurfaceToRail(surfaceId: string, targetSide: 'left' | 'right'): boolean {
  if (!canMoveSurfaceToRail(surfaceId, targetSide)) return false;
  const ui = useUiStateStore();
  const sourceSide: 'left' | 'right' = targetSide === 'left' ? 'right' : 'left';
  const sourceActive =
    sourceSide === 'left' ? ui.layout.leftRailSurface : ui.layout.rightRailSurface;
  void ui.setRailSurface(targetSide, surfaceId);
  void ui.setRailOpen(targetSide, true);
  if (sourceActive === surfaceId) void ui.setRailSurface(sourceSide, null);
  return true;
}

/** Open a page route (chat/library/settings/landing) in a new browser window. */
export function openPageWindow(
  path: string,
  query?: QueryInput | string | null,
): Window | null {
  if (typeof window === 'undefined') return null;
  const url = buildPageWindowUrl(path, query, baseUrl());
  const name = windowNameForPage(url);
  const existing = tracked.get(name);
  if (existing && !existing.closed) {
    try {
      existing.focus();
      return existing;
    } catch {
      // fall through and open a fresh window
    }
  }
  const opened = window.open(url, name, 'popup=yes');
  if (!opened) return null;
  tracked.set(name, opened);
  return opened;
}

/**
 * Reopen every persisted open surface window. Must be invoked from an explicit
 * user action (browser popup rules). Returns the number of windows opened.
 */
export function restoreWindows(): number {
  if (typeof window === 'undefined') return 0;
  const ui = useUiStateStore();
  const records = ui.openWindows.filter(
    (record) => record.host === 'window' && getSurface(record.surface) !== undefined,
  );
  let opened = 0;
  for (const record of records) {
    const parsed = surfaceContextFromJson(record.context);
    const win = openSurfaceWindow(record.surface, {
      ...(parsed ?? {}),
      surfaceId: record.surface,
    });
    if (win) opened++;
  }
  return opened;
}

/** Count of persisted open window instances (menu label hint). */
export function openWindowCount(): number {
  const ui = useUiStateStore();
  return ui.openWindows.filter(
    (record) => record.host === 'window' && getSurface(record.surface) !== undefined,
  ).length;
}
