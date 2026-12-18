// Keyboard shortcut registry (pure) + combo parsing/matching/formatting.
// Help is generated from this list; global combos are dispatched by
// useHotkeys; chat/composer/editor combos are implemented by their owners and
// listed here so help stays complete.

export type ShortcutScope = 'global' | 'chat' | 'composer' | 'editor';
export type Platform = 'mac' | 'other';
export type ShortcutKeyEvent = 'global';

export interface ShortcutEntry {
  id: string;
  /** Canonical combo string, e.g. "Mod+K", "Mod+Shift+B", "?", "Alt+ArrowUp". */
  keys: string;
  label: string;
  scope: ShortcutScope;
  description?: string;
  /** Allow OS key repeat (default: ignored for single-flight dispatch). */
  allowRepeat?: boolean;
}

export const SHORTCUTS: readonly ShortcutEntry[] = Object.freeze([
  // --- Global (dispatched by the shell) ---
  { id: 'global.spotlight', keys: 'Mod+K', label: 'Open spotlight', scope: 'global' },
  { id: 'global.settings', keys: 'Mod+,', label: 'Open settings', scope: 'global' },
  { id: 'global.toggleLeftRail', keys: 'Mod+B', label: 'Toggle left rail', scope: 'global' },
  {
    id: 'global.toggleRightRail',
    keys: 'Mod+Shift+B',
    label: 'Toggle right rail',
    scope: 'global',
  },
  { id: 'global.toggleJobs', keys: 'Mod+J', label: 'Toggle job dock', scope: 'global' },
  { id: 'global.help', keys: '?', label: 'Show keyboard shortcuts', scope: 'global' },
  { id: 'global.escape', keys: 'Escape', label: 'Close topmost overlay or panel', scope: 'global' },

  // --- Chat workspace (implemented by ChatView) ---
  { id: 'chat.prevTurn', keys: 'Alt+ArrowUp', label: 'Previous turn', scope: 'chat' },
  { id: 'chat.nextTurn', keys: 'Alt+ArrowDown', label: 'Next turn', scope: 'chat' },
  { id: 'chat.latestTurn', keys: 'Alt+End', label: 'Jump to latest turn', scope: 'chat' },
  { id: 'chat.prevVariant', keys: 'Alt+ArrowLeft', label: 'Previous variant', scope: 'chat' },
  { id: 'chat.nextVariant', keys: 'Alt+ArrowRight', label: 'Next variant', scope: 'chat' },

  // --- Composer (implemented by ChatView composer) ---
  { id: 'composer.send', keys: 'Enter', label: 'Send message', scope: 'composer' },
  { id: 'composer.newline', keys: 'Shift+Enter', label: 'Insert newline', scope: 'composer' },
  {
    id: 'composer.forceSend',
    keys: 'Mod+Enter',
    label: 'Force send (stop & send while generating)',
    scope: 'composer',
  },
  { id: 'composer.slash', keys: '/', label: 'Open slash menu in empty composer', scope: 'composer' },
  {
    id: 'composer.escape',
    keys: 'Escape',
    label: 'Close slash menu or cancel edit',
    scope: 'composer',
  },

  // --- Editors (implemented by collection/chat-settings editors) ---
  { id: 'editor.save', keys: 'Mod+S', label: 'Save draft', scope: 'editor' },
  {
    id: 'editor.escape',
    keys: 'Escape',
    label: 'Close editor (guarded when dirty)',
    scope: 'editor',
  },
]);

export const SHORTCUT_SCOPES: readonly ShortcutScope[] = ['global', 'chat', 'composer', 'editor'];

export const SHORTCUT_SCOPE_LABELS: Record<ShortcutScope, string> = {
  global: 'Global',
  chat: 'Chat',
  composer: 'Composer',
  editor: 'Editors',
};

const BY_ID = new Map<string, ShortcutEntry>(SHORTCUTS.map((entry) => [entry.id, entry]));

export function getShortcut(id: string): ShortcutEntry | undefined {
  return BY_ID.get(id);
}

export function shortcutsForScope(scope: ShortcutScope): ShortcutEntry[] {
  return SHORTCUTS.filter((entry) => entry.scope === scope);
}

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
  const parts = raw === '+' ? ['+'] : raw.split('+').filter((part) => part.length > 0);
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

export function detectPlatform(platformHint?: string): Platform {
  const hint =
    platformHint ??
    (typeof navigator !== 'undefined'
      ? `${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`
      : '');
  return /mac|iphone|ipad|ipod/i.test(hint) ? 'mac' : 'other';
}

const KEY_LABELS: Record<string, string> = {
  escape: 'Esc',
  arrowup: 'Up',
  arrowdown: 'Down',
  arrowleft: 'Left',
  arrowright: 'Right',
  enter: 'Enter',
  end: 'End',
  home: 'Home',
  delete: 'Del',
  ' ': 'Space',
};

/** Human-readable combo for the current platform (Mod -> Ctrl/Cmd). */
export function formatKeyCombo(keys: string, platform: Platform = detectPlatform()): string {
  const combo = parseKeyCombo(keys);
  const tokens: string[] = [];
  if (combo.mod) tokens.push(platform === 'mac' ? 'Cmd' : 'Ctrl');
  if (combo.ctrl) tokens.push('Ctrl');
  if (combo.meta) tokens.push(platform === 'mac' ? 'Cmd' : 'Meta');
  if (combo.alt) tokens.push('Alt');
  if (combo.shift) tokens.push('Shift');
  const lower = combo.key.toLowerCase();
  const named = KEY_LABELS[lower];
  if (named) tokens.push(named);
  else if (/^[a-z]$/i.test(combo.key)) tokens.push(combo.key.toUpperCase());
  else tokens.push(combo.key);
  return tokens.join('+');
}

function normalizeEventKey(key: string): string {
  const lower = key.toLowerCase();
  if (lower === 'esc') return 'escape';
  if (lower === 'up') return 'arrowup';
  if (lower === 'down') return 'arrowdown';
  if (lower === 'left') return 'arrowleft';
  if (lower === 'right') return 'arrowright';
  return lower;
}

export interface KeyEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
  repeat?: boolean;
  defaultPrevented?: boolean;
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

/** True when the event target is a text-entry surface (input/textarea/select/contenteditable). */
export function isEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: unknown;
    isContentEditable?: unknown;
    getAttribute?: (name: string) => string | null;
  };
  if (typeof el.tagName === 'string') {
    const tag = el.tagName.toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  }
  if (el.isContentEditable === true) return true;
  if (typeof el.getAttribute === 'function') {
    const editable = el.getAttribute('contenteditable');
    if (editable === '' || editable === 'true') return true;
  }
  return false;
}

/** Ctrl/Cmd combos stay active inside inputs; bare keys like '?' and Esc do not. */
export function allowsInput(entry: ShortcutEntry): boolean {
  const combo = parseKeyCombo(entry.keys);
  return combo.mod || combo.ctrl || combo.meta;
}

/**
 * Decide whether a keyboard event should dispatch a registry entry for one
 * scope. Guards: matching scope, IME composition, already handled, key repeat
 * (single-flight), and text-entry targets (except Ctrl/Cmd combos).
 */
export function shouldHandleShortcut(
  event: KeyEventLike,
  entry: ShortcutEntry,
  editable: boolean,
  platform: Platform = 'other',
  scope: ShortcutScope = 'global',
): boolean {
  if (entry.scope !== scope) return false;
  if (event.defaultPrevented === true) return false;
  if (event.isComposing === true) return false;
  if (event.repeat === true && entry.allowRepeat !== true) return false;
  if (editable && !allowsInput(entry)) return false;
  return matchesKeyCombo(event, entry.keys, platform);
}

export function shouldIgnoreShortcut(
  event: KeyEventLike,
  entry: ShortcutEntry,
  editable: boolean,
  platform: Platform = 'other',
  scope: ShortcutScope = 'global',
): boolean {
  return !shouldHandleShortcut(event, entry, editable, platform, scope);
}
