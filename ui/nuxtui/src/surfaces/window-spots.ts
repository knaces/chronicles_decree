// Where each kind of pop-out window was last left on this device. It belongs to
// the screens in front of the person, so it stays in this browser's storage and
// is not synced. Browsers move a window whose spot is off screen to where it
// can be seen; Chrome and Edge also do so for a spot on another screen until
// the person allows it, which they only offer on HTTPS and localhost.
import { stripCanonicalExtras } from './urls';
import type { SurfaceContext } from './types';
import { ownKey } from '@/shared/ui-id';

export interface WindowSpot {
  left?: number;
  top?: number;
  width?: number;
  height?: number;
}

const STORAGE_KEY = ownKey('chronicles-window-spots');
/** No event tells a page that its window was moved. */
const LOOK_MS = 1000;

/** One spot per surface, and per display of the State panel, in any chat. */
export function windowSpotKey(surfaceId: string, ctx?: SurfaceContext): string {
  const display = stripCanonicalExtras(ctx?.extra)?.display;
  return display ? `${surfaceId}:${display}` : surfaceId;
}

function readSpots(): Record<string, WindowSpot> {
  try {
    const spots: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}');
    return typeof spots === 'object' && spots !== null ? (spots as Record<string, WindowSpot>) : {};
  } catch {
    return {};
  }
}

export function windowSpot(key: string): WindowSpot {
  const spot = readSpots()[key];
  if (typeof spot !== 'object' || spot === null) return {};
  return Object.fromEntries(
    (['left', 'top', 'width', 'height'] as const).flatMap((name) =>
      Number.isFinite(spot[name]) ? [[name, spot[name]]] : [],
    ),
  );
}

function saveSpot(key: string, change: WindowSpot): void {
  try {
    const spots = readSpots();
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...spots, [key]: { ...spots[key], ...change } }));
  } catch {
    // Storage is off or full: the window opens at its usual place.
  }
}

/**
 * Remember where the person puts this window. Only a change counts: a window
 * the browser had to open elsewhere keeps the spot it was meant for, so it
 * returns there once that screen is back.
 */
export function rememberWindowSpot(key: string): () => void {
  // A page opened as an ordinary tab has no spot of its own.
  if (window.menubar?.visible) return () => undefined;
  const look = () => ({
    left: window.screenX,
    top: window.screenY,
    width: window.innerWidth,
    height: window.innerHeight,
  });
  let last = look();
  function check(): void {
    if (document.hidden) return;
    const now = look();
    if (now.left !== last.left || now.top !== last.top) saveSpot(key, { left: now.left, top: now.top });
    if (now.width !== last.width || now.height !== last.height) {
      saveSpot(key, { width: now.width, height: now.height });
    }
    last = now;
  }
  const timer = window.setInterval(check, LOOK_MS);
  window.addEventListener('pagehide', check);
  return () => {
    window.clearInterval(timer);
    window.removeEventListener('pagehide', check);
  };
}

// --- Other screens ------------------------------------------------------------

/** Windows opened for a spot on another screen, which the browser may refuse. */
const elsewhere = new Map<Window, { left: number; top: number }>();

/** Whether a spot lies outside the screen this window is on. */
function offThisScreen(left: number, top: number): boolean {
  const screen = window.screen as Screen & { availLeft?: number; availTop?: number };
  const [x, y] = [left - (screen.availLeft ?? 0), top - (screen.availTop ?? 0)];
  return x < 0 || y < 0 || x >= screen.availWidth || y >= screen.availHeight;
}

export function noteOpenedAt(opened: Window, spot: WindowSpot): void {
  const { left, top } = spot;
  if (left !== undefined && top !== undefined && offThisScreen(left, top)) elsewhere.set(opened, { left, top });
}

type ScreenScope = { getScreenDetails?: () => Promise<unknown> };
let asked = false;

/** True once per page, when allowing it would put a window on its other screen. */
export async function otherScreensNeedPermission(): Promise<boolean> {
  for (const opened of elsewhere.keys()) if (opened.closed) elsewhere.delete(opened);
  const extended = (window.screen as Screen & { isExtended?: boolean }).isExtended === true;
  if (asked || elsewhere.size === 0 || !extended || !(window as ScreenScope).getScreenDetails) return false;
  try {
    const { state } = await navigator.permissions.query({ name: 'window-management' as PermissionName });
    if (state === 'prompt' && !asked) return (asked = true);
  } catch {
    // The browser does not know the permission.
  }
  return false;
}

/** Ask the browser (from a click), then move the waiting windows to their screens. */
export async function allowOtherScreens(): Promise<void> {
  try {
    await (window as ScreenScope).getScreenDetails?.();
  } catch {
    return;
  }
  for (const [opened, spot] of elsewhere) if (!opened.closed) opened.moveTo(spot.left, spot.top);
  elsewhere.clear();
}
