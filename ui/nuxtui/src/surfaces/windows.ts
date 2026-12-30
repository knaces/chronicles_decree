// Browser-window openers and tracked instances (multi-monitor mechanism).
// Real browser windows are peers over the shared sync layer; this module only
// opens/focuses them, records instances in ui.windows, and builds popout URLs.
import { useUiStateStore } from '@/stores';
import type { WindowRecord } from '@/stores';
import type { JsonValue } from '@/contracts/common';
import { canHostSurface, getSurface } from './registry';
import { surfaceContextFromJson, surfaceContextToJson } from './context-json';
import type { SurfaceContext } from './types';
import { buildPopoutUrl, windowNameForSurface } from './urls';
import { noteOpenedAt, windowSpot, windowSpotKey } from './window-spots';
import type { WindowSpot } from './window-spots';

/** Live browser windows tracked by target name so a re-open focuses them. */
const tracked = new Map<string, Window>();

const CLOSED_CHECK_MS = 500;

/**
 * Record the close of a window its user shut with the browser's own button. That
 * page is gone before its write lands, and no event tells the opener.
 */
function watchClosed(name: string, win: Window, surfaceId: string, instanceKey: string): void {
  const timer = window.setInterval(() => {
    if (tracked.get(name) !== win) {
      window.clearInterval(timer);
      return;
    }
    if (!win.closed) return;
    window.clearInterval(timer);
    tracked.delete(name);
    void useUiStateStore().recordWindowClosed(surfaceId, instanceKey, 'close');
  }, CLOSED_CHECK_MS);
}

/** Shift between two windows that would open on top of each other. */
const CASCADE_PX = 32;

/** Where a surface window opens: as last left, beside any other window there. */
function spotFor(surfaceId: string, ctx: SurfaceContext): WindowSpot {
  const spot = { ...getSurface(surfaceId)?.windowSize, ...windowSpot(windowSpotKey(surfaceId, ctx)) };
  const live = [...tracked.values()].filter((win) => !win.closed);
  while (
    spot.left !== undefined &&
    spot.top !== undefined &&
    live.some((win) => win.screenX === spot.left && win.screenY === spot.top)
  ) {
    spot.left += CASCADE_PX;
    spot.top += CASCADE_PX;
  }
  return spot;
}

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

export type OpenSurfaceWindowFailureReason =
  | 'unknown-surface'
  | 'not-hostable'
  | 'unavailable'
  | 'invalid-instance-key'
  | 'blocked';

export type OpenSurfaceWindowFailure = {
  ok: false;
  reason: OpenSurfaceWindowFailureReason;
};

/** Discriminated open/focus outcome: callers never silently ignore failures. */
export type OpenSurfaceWindowResult =
  | { ok: true; window: Window }
  | OpenSurfaceWindowFailure;

export interface WindowOpenNotice {
  title: string;
  description: string;
  color: 'warning' | 'error';
}

/** User-visible notice for a failed window open (blocked popup or invalid target). */
export function windowOpenFailureNotice(
  failure: OpenSurfaceWindowFailure,
  label?: string,
): WindowOpenNotice {
  const subject = label && label.length > 0 ? label : 'This window';
  switch (failure.reason) {
    case 'blocked':
      return {
        title: 'Popup blocked',
        description: `Allow pop-ups for this site to open ${subject}, then try again.`,
        color: 'warning',
      };
    case 'invalid-instance-key':
      return {
        title: 'Window unavailable',
        description: `The saved window record for ${subject} is stale and cannot be reopened.`,
        color: 'error',
      };
    default:
      return {
        title: 'Window unavailable',
        description: `${subject} cannot be opened in its own browser window.`,
        color: 'error',
      };
  }
}

/** Notice when Restore all skips popup-blocked records (records stay listed). */
export function restoreBlockedNotice(blocked: number): WindowOpenNotice {
  return {
    title: 'Some windows were blocked',
    description: `${blocked} window${blocked === 1 ? '' : 's'} stayed closed because pop-ups are blocked. Allow pop-ups for this site and try again.`,
    color: 'warning',
  };
}

/**
 * Parse a persisted record context: undefined context means "no pinned
 * context"; any present malformed value is invalid (null).
 */
function recordContext(record: Pick<WindowRecord, 'context'>): Partial<SurfaceContext> | null {
  if (record.context === undefined) return {};
  return surfaceContextFromJson(record.context) ?? null;
}

/**
 * Shared window-host predicate: open, host `window`, declared window host,
 * valid parsed context, and recorded instanceKey matches the context key.
 */
export function isRestorableWindowRecord(record: WindowRecord): boolean {
  if (!record.open || record.host !== 'window') return false;
  if (!canHostSurface(record.surface, 'window')) return false;
  const parsed = recordContext(record);
  if (parsed === null) return false;
  const def = getSurface(record.surface);
  if (!def) return false;
  const expected = def.instanceKey({ ...parsed, surfaceId: record.surface });
  return record.instanceKey === expected;
}

/**
 * Open a surface in its own browser window (or focus the tracked instance).
 * Persists the open instance in ui.windows so panels show a popped-out slot and
 * restoreWindows() can reopen it from an explicit user action. Restore passes
 * the persisted `expectedInstanceKey`, which must match the context key.
 */
export function openSurfaceWindow(
  surfaceId: string,
  context?: SurfaceContext,
  expectedInstanceKey?: string,
): OpenSurfaceWindowResult {
  const def = getSurface(surfaceId);
  if (!def) return { ok: false, reason: 'unknown-surface' };
  // Declared-host enforcement: only surfaces whose registry hosts include
  // `window` may open in their own window.
  if (!canHostSurface(surfaceId, 'window')) return { ok: false, reason: 'not-hostable' };
  if (typeof window === 'undefined') return { ok: false, reason: 'unavailable' };
  const ctx = withSurfaceId(surfaceId, context);
  const computedKey = def.instanceKey(ctx);
  if (expectedInstanceKey !== undefined && expectedInstanceKey !== computedKey) {
    return { ok: false, reason: 'invalid-instance-key' };
  }
  const instanceKey = expectedInstanceKey ?? computedKey;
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
    // Ensure only: the store preserves any pinned context/openedAt.
    void ui.recordWindowOpen(record);
    return { ok: true, window: existing };
  }

  const url = buildPopoutUrl(surfaceId, ctx, baseUrl());
  const spot = spotFor(surfaceId, ctx);
  const features = ['popup=yes', ...Object.entries(spot).map(([key, value]) => `${key}=${value}`)];
  const opened = window.open(url, name, def.browserTab ? undefined : features.join(','));
  if (!opened) return { ok: false, reason: 'blocked' };
  noteOpenedAt(opened, spot);
  tracked.set(name, opened);
  void ui.recordWindowOpen(record);
  watchClosed(name, opened, surfaceId, instanceKey);
  return { ok: true, window: opened };
}

/** Focus a tracked surface window by instance; false when it is gone/untracked. */
export function focusSurfaceWindow(surfaceId: string, instanceKey: string): boolean {
  const name = windowNameForSurface(surfaceId, instanceKey);
  const win = liveTrackedWindow(name);
  if (!win) return false;
  try {
    win.focus();
    return true;
  } catch {
    return false;
  }
}

function liveTrackedWindow(name: string): Window | null {
  const win = tracked.get(name);
  if (!win) return null;
  if (win.closed) {
    tracked.delete(name);
    return null;
  }
  return win;
}

/** Close a tracked popup without writing its ui.windows record. */
export function closeTrackedSurfaceWindow(surfaceId: string, instanceKey: string): boolean {
  const name = windowNameForSurface(surfaceId, instanceKey);
  const win = tracked.get(name);
  if (!win) return false;
  tracked.delete(name);
  if (!win.closed) {
    try {
      win.close();
    } catch {
      // Close can throw when the window is cross-origin or already closing; ignore.
    }
  }
  return true;
}

/** Outcome of focusing a tracked popup or reopening it from its persisted record. */
export type FocusSurfaceWindowResult =
  | { ok: true; window: Window; reopened: boolean }
  | OpenSurfaceWindowFailure;

/**
 * Focus the tracked live popup; when it is gone/untracked, reopen it from the
 * persisted open window record context (same restore validation as an explicit
 * restore). Never tombstones the record: failures are returned for notice.
 */
export function focusOrReopenSurfaceWindow(
  surfaceId: string,
  instanceKey: string,
): FocusSurfaceWindowResult {
  const name = windowNameForSurface(surfaceId, instanceKey);
  const trackedWindow = liveTrackedWindow(name);
  if (trackedWindow) {
    try {
      trackedWindow.focus();
      return { ok: true, window: trackedWindow, reopened: false };
    } catch {
      tracked.delete(name);
    }
  }
  const ui = useUiStateStore();
  const record = (ui.openWindows ?? []).find(
    (row) =>
      row.open === true &&
      row.host === 'window' &&
      row.surface === surfaceId &&
      row.instanceKey === instanceKey,
  );
  if (!record) return { ok: false, reason: 'unavailable' };
  const parsed = surfaceContextFromJson(record.context);
  const outcome = openSurfaceWindow(
    surfaceId,
    { ...(parsed ?? {}), surfaceId },
    record.instanceKey,
  );
  if (!outcome.ok) return outcome;
  return { ok: true, window: outcome.window, reopened: true };
}

export interface RestoreWindowsResult {
  opened: number;
  blocked: number;
  closedOrphans: number;
}

/**
 * Reopen every persisted open surface window. Must be invoked from an explicit
 * user action (browser popup rules). Mismatched/invalid window-host records
 * are tombstoned instead of opening under the wrong context; popup-blocked
 * records stay open for retry. Returns per-outcome counts.
 */
export function restoreWindows(): RestoreWindowsResult {
  const result: RestoreWindowsResult = { opened: 0, blocked: 0, closedOrphans: 0 };
  if (typeof window === 'undefined') return result;
  const ui = useUiStateStore();
  for (const record of ui.openWindows) {
    if (record.host !== 'window') continue;
    if (!isRestorableWindowRecord(record)) {
      void ui.recordWindowClosed(record.surface, record.instanceKey);
      result.closedOrphans += 1;
      continue;
    }
    const parsed = surfaceContextFromJson(record.context);
    const outcome = openSurfaceWindow(
      record.surface,
      { ...(parsed ?? {}), surfaceId: record.surface },
      record.instanceKey,
    );
    if (outcome.ok) {
      result.opened += 1;
    } else if (outcome.reason === 'blocked') {
      result.blocked += 1;
    } else {
      void ui.recordWindowClosed(record.surface, record.instanceKey);
      result.closedOrphans += 1;
    }
  }
  return result;
}

/** Count of persisted restorable open window instances (menu label hint). */
export function openWindowCount(): number {
  const ui = useUiStateStore();
  return ui.openWindows.filter(isRestorableWindowRecord).length;
}
