// Pure keyboard event primitives shared by the app shortcut registry and
// presentational container handlers (shortcutBlocked, combo matching, IME).
// No vendor/runtime imports so components/container can consume it.

export type Platform = 'mac' | 'other';

export interface ParsedKeyCombo {
  key: string;
  mod: boolean;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
}

export function parseKeyCombo(keys: string): ParsedKeyCombo {
  const raw = keys.trim();
  const parts =
    raw === '+'
      ? ['+']
      : raw
          .split('+')
          .map((part) => part.trim())
          .filter((part) => part.length > 0);
  const combo: ParsedKeyCombo = {
    key: '',
    mod: false,
    ctrl: false,
    meta: false,
    alt: false,
    shift: false,
  };
  if (parts.length === 0) return combo;
  for (let i = 0; i < parts.length - 1; i++) {
    const token = (parts[i] ?? '').toLowerCase();
    if (token === 'mod') combo.mod = true;
    else if (token === 'ctrl' || token === 'control') combo.ctrl = true;
    else if (token === 'meta' || token === 'cmd' || token === 'command') combo.meta = true;
    else if (token === 'alt' || token === 'option') combo.alt = true;
    else if (token === 'shift') combo.shift = true;
  }
  combo.key = parts[parts.length - 1] ?? '';
  return combo;
}

export function normalizeEventKey(key: string): string {
  const lower = key.toLowerCase();
  if (lower === 'esc') return 'escape';
  if (lower === 'up') return 'arrowup';
  if (lower === 'down') return 'arrowdown';
  if (lower === 'left') return 'arrowleft';
  if (lower === 'right') return 'arrowright';
  if (lower === 'space') return ' ';
  return lower;
}

export interface KeyEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
  keyCode?: number;
  repeat?: boolean;
  defaultPrevented?: boolean;
  target?: unknown;
  /** DOM events expose the full retargeted path (shadow DOM included). */
  composedPath?: () => unknown[];
}

export interface ComposingEventLike {
  isComposing?: boolean;
  keyCode?: number;
}

/** True for IME composition keyboard events (`isComposing` or legacy keyCode 229). */
export function isComposingKeyboardEvent(event: ComposingEventLike): boolean {
  return event.isComposing === true || event.keyCode === 229;
}

export function matchesKeyCombo(
  event: KeyEventLike,
  keys: string,
  platform: Platform = 'other',
): boolean {
  const combo = parseKeyCombo(keys);
  if (combo.key.length === 0) return false;
  if (normalizeEventKey(event.key) !== normalizeEventKey(combo.key)) return false;
  const wantCtrl = combo.ctrl || (combo.mod && platform !== 'mac');
  const wantMeta = combo.meta || (combo.mod && platform === 'mac');
  if (event.ctrlKey !== wantCtrl) return false;
  if (event.metaKey !== wantMeta) return false;
  if (event.altKey !== combo.alt) return false;
  // '?' is typed with Shift on most layouts; match it whether or not Shift is held.
  if (combo.key !== '?') {
    if (event.shiftKey !== combo.shift) return false;
  }
  return true;
}

export interface ShortcutBlockedEventLike {
  defaultPrevented?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  key?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

export interface ShortcutBlockOptions {
  platform?: Platform;
}

/**
 * Shared keydown blocker for local handlers: true when the event was already
 * handled (`defaultPrevented`), is an IME composition event (`isComposing` or
 * legacy keyCode 229), or, when a combo is given, does not match that combo's
 * exact key and modifiers. Callers stop when this returns true.
 */
export function shortcutBlocked(
  event: ShortcutBlockedEventLike,
  combo?: string,
  options: ShortcutBlockOptions = {},
): boolean {
  if (event.defaultPrevented === true) return true;
  if (isComposingKeyboardEvent(event)) return true;
  if (combo === undefined) return false;
  return !matchesKeyCombo(
    {
      key: event.key ?? '',
      ctrlKey: event.ctrlKey === true,
      metaKey: event.metaKey === true,
      altKey: event.altKey === true,
      shiftKey: event.shiftKey === true,
      isComposing: event.isComposing,
      keyCode: event.keyCode,
      defaultPrevented: event.defaultPrevented,
    },
    combo,
    options.platform ?? 'other',
  );
}
