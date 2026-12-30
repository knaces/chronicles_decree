// Single keyboard shortcut registry (pure TS, no vendor/runtime imports).
// Global combos are dispatched once by the app shell (`useHotkeys`); chat,
// composer, and editor combos are implemented by their owners and listed here
// so the shortcuts help stays complete. Only real keydown bindings belong in
// this registry: caret-driven affordances (the composer `/` slash menu) stay
// in their owning surface. Help grouping/formatting is generated from this
// list for the current platform.
import {
  isComposingKeyboardEvent,
  matchesKeyCombo,
  normalizeEventKey,
  parseKeyCombo,
} from '@/shared/keyboard';
import type { KeyEventLike, ParsedKeyCombo, Platform } from '@/shared/keyboard';

export {
  isComposingKeyboardEvent,
  matchesKeyCombo,
  parseKeyCombo,
  shortcutBlocked,
} from '@/shared/keyboard';
export type {
  ComposingEventLike,
  KeyEventLike,
  ParsedKeyCombo,
  Platform,
  ShortcutBlockedEventLike,
  ShortcutBlockOptions,
} from '@/shared/keyboard';

export type ShortcutScope = 'global' | 'chat' | 'composer' | 'editor';

export interface ShortcutEntry {
  id: string;
  /** Canonical combo string, e.g. "Mod+K", "Mod+Shift+B", "?", "Alt+ArrowUp". */
  keys: string;
  label: string;
  scope: ShortcutScope;
  /** Optional display sub-group (help sections default to the scope). */
  group?: string;
  description?: string;
  /** Allow OS key repeat (default: ignored for single-flight dispatch). */
  allowRepeat?: boolean;
}

export const SHORTCUTS: readonly ShortcutEntry[] = Object.freeze([
  // --- Global (dispatched by the app shell) ---
  { id: 'global.spotlight', keys: 'Mod+K', label: 'Open command palette', scope: 'global' },
  { id: 'global.settings', keys: 'Mod+,', label: 'Open settings', scope: 'global' },
  { id: 'global.toggleLeftRail', keys: 'Mod+B', label: 'Toggle left panel', scope: 'global' },
  {
    id: 'global.toggleRightRail',
    keys: 'Mod+Shift+B',
    label: 'Toggle right panel',
    scope: 'global',
  },
  { id: 'global.toggleJobs', keys: 'Mod+J', label: 'Toggle activity', scope: 'global' },
  { id: 'global.help', keys: '?', label: 'Show keyboard shortcuts', scope: 'global' },

  // --- Chat workspace (implemented by the chat workspace) ---
  { id: 'chat.search', keys: 'Mod+Shift+F', label: 'Search this chat', scope: 'chat' },
  { id: 'chat.prevTurn', keys: 'Alt+ArrowUp', label: 'Previous turn', scope: 'chat' },
  { id: 'chat.nextTurn', keys: 'Alt+ArrowDown', label: 'Next turn', scope: 'chat' },
  { id: 'chat.latestTurn', keys: 'Alt+End', label: 'Jump to latest turn', scope: 'chat' },
  { id: 'chat.prevVariant', keys: 'Alt+ArrowLeft', label: 'Previous swipe of the last reply', scope: 'chat' },
  { id: 'chat.nextVariant', keys: 'Alt+ArrowRight', label: 'Next swipe of the last reply', scope: 'chat' },
  // Ctrl on every system: Alt+Space is the window menu of Windows, Cmd+Space the search of macOS.
  { id: 'chat.partyPause', keys: 'Ctrl+Space', label: 'Pause or go on (free-form party)', scope: 'chat', allowRepeat: true },

  // --- Composer (implemented by the chat composer) ---
  { id: 'composer.send', keys: 'Enter', label: 'Send message', scope: 'composer' },
  { id: 'composer.newline', keys: 'Shift+Enter', label: 'Insert newline', scope: 'composer' },
  {
    id: 'composer.forceSend',
    keys: 'Mod+Enter',
    label: 'Force send (stop & send while generating)',
    scope: 'composer',
  },
  {
    id: 'composer.escape',
    keys: 'Escape',
    label: 'Dismiss menu, clear notice, or cancel inline edit',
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

/** Help section order for the shortcuts dialog. */
export const SHORTCUT_SCOPES: readonly ShortcutScope[] = Object.freeze([
  'global',
  'chat',
  'composer',
  'editor',
]);

/** Single scope-label source for help headings. */
export const SHORTCUT_SCOPE_LABELS: Readonly<Record<ShortcutScope, string>> = Object.freeze({
  global: 'Global',
  chat: 'Chat',
  composer: 'Composer',
  editor: 'Editors',
});

const BY_ID = new Map<string, ShortcutEntry>(SHORTCUTS.map((entry) => [entry.id, entry]));

export function getShortcut(id: string): ShortcutEntry | undefined {
  return BY_ID.get(id);
}

/** Keys for a registered shortcut id; throws on an unknown id (registry is the owner). */
export function shortcutKeys(id: string): string {
  const entry = BY_ID.get(id);
  if (!entry) throw new Error(`Unknown shortcut id: ${id}`);
  return entry.keys;
}

export function shortcutsForScope(scope: ShortcutScope): ShortcutEntry[] {
  return SHORTCUTS.filter((entry) => entry.scope === scope);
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
  space: 'Space',
  home: 'Home',
  delete: 'Del',
  ' ': 'Space',
};

/** Human-readable combo for the platform (Mod -> Ctrl/Cmd). */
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

type ContentEditableState = 'editable' | 'noneditable' | 'inherit';

/** Normalize an explicit `contenteditable` attribute value (lowercase/trim). */
function contentEditableState(value: string): ContentEditableState {
  const normalized = value.trim().toLowerCase();
  if (normalized === 'false') return 'noneditable';
  if (normalized === '' || normalized === 'true' || normalized === 'plaintext-only') {
    return 'editable';
  }
  return 'inherit';
}

interface EditableNodeLike {
  tagName?: unknown;
  isContentEditable?: unknown;
  getAttribute?: (name: string) => string | null;
  parentElement?: unknown;
  host?: unknown;
  parentNode?: unknown;
}

/**
 * Nearest-contenteditable state for one node: native text controls are
 * editable, an explicit `contenteditable` value is authoritative (`false`
 * stops inheritance as an island), and computed `isContentEditable` reflects
 * inherited editability when no explicit attribute overrides it.
 */
function nodeEditableState(node: unknown): ContentEditableState {
  if (!node || typeof node !== 'object') return 'inherit';
  const el = node as EditableNodeLike;
  if (typeof el.tagName === 'string') {
    const tag = el.tagName.toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return 'editable';
  }
  if (typeof el.getAttribute === 'function') {
    let attr: string | null = null;
    try {
      attr = el.getAttribute('contenteditable');
    } catch {
      attr = null;
    }
    if (typeof attr === 'string') {
      const state = contentEditableState(attr);
      if (state !== 'inherit') return state;
    }
  }
  if (el.isContentEditable === true) return 'editable';
  return 'inherit';
}

function pathEditable(nodes: readonly unknown[]): boolean {
  for (const node of nodes) {
    const state = nodeEditableState(node);
    if (state !== 'inherit') return state === 'editable';
  }
  return false;
}

/** Innermost target through ancestors (shadow-root host included). */
function ancestorsOfTarget(target: unknown): unknown[] {
  const nodes: unknown[] = [];
  let node: unknown = target;
  let guard = 0;
  while (node && typeof node === 'object' && guard < 256) {
    guard++;
    nodes.push(node);
    const current = node as EditableNodeLike;
    const next = current.parentElement ?? current.host ?? current.parentNode;
    if (!next || next === node) break;
    node = next;
  }
  return nodes;
}

function composedPathOf(input: unknown): unknown[] | null {
  if (!input || typeof input !== 'object') return null;
  const maybeEvent = input as { composedPath?: unknown };
  if (typeof maybeEvent.composedPath !== 'function') return null;
  try {
    const path = (maybeEvent.composedPath as () => unknown[])();
    return Array.isArray(path) ? path : null;
  } catch {
    return null;
  }
}

/** Element-like targets are walked as nodes; objects carrying `target` are events. */
function isEventLike(input: object): input is { target?: unknown; composedPath?: unknown } {
  const record = input as Record<string, unknown>;
  if (typeof record.composedPath === 'function') return true;
  if (!('target' in record)) return false;
  return (
    typeof record.tagName !== 'string' &&
    typeof record.getAttribute !== 'function' &&
    typeof record.isContentEditable !== 'boolean' &&
    !('parentElement' in record)
  );
}

/**
 * True when the target (or an event's composed path/target) is a text-entry
 * surface: input/textarea/select or nearest-contenteditable ancestors
 * (resolved through `composedPath()` for shadow DOM retargeting). Explicit
 * `contenteditable="false"` islands stop inheritance; attribute values are
 * normalized (trim/lowercase). Non-Element/null targets return false safely.
 */
export function isEditableTarget(input: unknown): boolean {
  if (!input || typeof input !== 'object') return false;
  const path = composedPathOf(input);
  if (path && path.length > 0) return pathEditable(path);
  try {
    if (isEventLike(input)) return pathEditable(ancestorsOfTarget(input.target));
    return pathEditable(ancestorsOfTarget(input));
  } catch {
    return false;
  }
}

/** Ctrl/Cmd/Meta combos stay active inside inputs; bare keys like '?' and Esc do not. */
export function allowsInput(keysOrEntry: string | ShortcutEntry): boolean {
  const keys = typeof keysOrEntry === 'string' ? keysOrEntry : keysOrEntry.keys;
  const combo = parseKeyCombo(keys);
  return combo.mod || combo.ctrl || combo.meta;
}

const INTERACTIVE_TAGS = new Set(['A', 'BUTTON', 'SELECT', 'SUMMARY', 'TEXTAREA']);
const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);
const INTERACTIVE_ROLES = new Set([
  'button',
  'checkbox',
  'combobox',
  'link',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'option',
  'radio',
  'switch',
  'tab',
]);
const INTERACTIVE_SELECTOR = [
  'button',
  'a[href]',
  'summary',
  'select',
  'textarea',
  '[role="button"]',
  '[role="link"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="option"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="combobox"]',
].join(', ');

function nodeContentEditableState(node: unknown): ContentEditableState {
  if (!node || typeof node !== 'object') return 'inherit';
  const el = node as EditableNodeLike;
  if (typeof el.tagName === 'string') {
    const tag = el.tagName.toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return 'inherit';
  }
  return nodeEditableState(node);
}

function pathContentEditable(nodes: readonly unknown[]): boolean {
  for (const node of nodes) {
    const state = nodeContentEditableState(node);
    if (state !== 'inherit') return state === 'editable';
  }
  return false;
}

function isInteractiveNode(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const el = node as EditableNodeLike & { closest?: (selector: string) => unknown; type?: unknown };
  if (typeof el.tagName === 'string') {
    const tag = el.tagName.toUpperCase();
    if (INTERACTIVE_TAGS.has(tag)) return true;
    if (tag === 'INPUT' && typeof el.type === 'string') {
      if (NON_TEXT_INPUT_TYPES.has(el.type.trim().toLowerCase())) return true;
    }
  }
  if (typeof el.getAttribute === 'function') {
    let role: string | null = null;
    try {
      role = el.getAttribute('role');
    } catch {
      role = null;
    }
    if (typeof role === 'string' && INTERACTIVE_ROLES.has(role.trim().toLowerCase())) {
      return true;
    }
  }
  if (typeof el.closest === 'function') {
    try {
      if (el.closest(INTERACTIVE_SELECTOR) !== null) return true;
    } catch {
      // Synthetic/incomplete nodes can fail closest(); tag/role checks still apply.
    }
  }
  return false;
}

/**
 * True when the target (or event composed path/target) is an interactive
 * control (button/link/menu item/etc.) or an editable contenteditable surface.
 * Inline Enter submit handlers skip these targets so a focused/bubbled button,
 * link, or rich-text editor keeps its native Enter behavior. Text inputs are
 * intentionally not interactive here.
 */
export function isInteractiveTarget(input: unknown): boolean {
  if (!input || typeof input !== 'object') return false;
  try {
    const path = composedPathOf(input);
    const nodes =
      path && path.length > 0
        ? path
        : isEventLike(input)
          ? ancestorsOfTarget(input.target)
          : ancestorsOfTarget(input);
    if (nodes.some(isInteractiveNode)) return true;
    return pathContentEditable(nodes);
  } catch {
    return false;
  }
}

export interface ShortcutGuardOptions {
  platform?: Platform;
  /** When given, the resolved registry entry must belong to this scope. */
  scope?: ShortcutScope;
  /** Override target-derived editable detection (defaults to checking event.target). */
  editable?: boolean;
  /**
   * Override the inside-editable rule: true allows bare keys in inputs, false
   * blocks Mod/Ctrl combos there. Defaults to `allowsInput` (oracle behavior).
   */
  allowInEditable?: boolean;
  /** Override key-repeat handling for this match. */
  allowRepeat?: boolean;
}

function sameParsedCombo(a: ParsedKeyCombo, b: ParsedKeyCombo): boolean {
  return (
    a.mod === b.mod &&
    a.ctrl === b.ctrl &&
    a.meta === b.meta &&
    a.alt === b.alt &&
    a.shift === b.shift &&
    a.key.length > 0 &&
    b.key.length > 0 &&
    normalizeEventKey(a.key) === normalizeEventKey(b.key)
  );
}

/**
 * Registry lookup by combo string: parsed, normalized, case/whitespace- and
 * modifier-order-insensitive. When `scope` is given only entries in that scope
 * resolve (no cross-scope fallback).
 */
export function findShortcutByKeys(keys: string, scope?: ShortcutScope): ShortcutEntry | undefined {
  const target = parseKeyCombo(keys);
  if (target.key.length === 0) return undefined;
  return SHORTCUTS.find(
    (entry) =>
      (scope === undefined || entry.scope === scope) &&
      sameParsedCombo(parseKeyCombo(entry.keys), target),
  );
}

/**
 * Decide whether a keyboard event should dispatch a registry shortcut.
 * Guards: scope, IME composition, already handled, key repeat (single-flight),
 * and text-entry targets (except Ctrl/Cmd combos unless overridden).
 */
export function shouldHandleShortcut(
  event: KeyEventLike,
  keysOrEntry: string | ShortcutEntry,
  options: ShortcutGuardOptions = {},
): boolean {
  const platform = options.platform ?? 'other';
  const entry =
    typeof keysOrEntry === 'string' ? findShortcutByKeys(keysOrEntry, options.scope) : keysOrEntry;
  const keys = typeof keysOrEntry === 'string' ? keysOrEntry : keysOrEntry.keys;
  if (options.scope !== undefined && (entry === undefined || entry.scope !== options.scope)) {
    return false;
  }
  if (event.defaultPrevented === true) return false;
  if (isComposingKeyboardEvent(event)) return false;
  const allowRepeat = options.allowRepeat ?? entry?.allowRepeat ?? false;
  if (event.repeat === true && !allowRepeat) return false;
  if (!matchesKeyCombo(event, keys, platform)) return false;
  const editable = options.editable ?? isEditableTarget(event);
  if (editable && !(options.allowInEditable ?? allowsInput(keys))) return false;
  return true;
}

export interface ModalDialogOptions {
  /**
   * Ignore the narrow chat panel drawer (`[data-panel-drawer]`), a focus
   * trapping vendor slideover; rail-toggle shortcuts use this to close the
   * drawer they opened while real modals still block them.
   */
  exceptPanelDrawer?: boolean;
}

function computedStyleFor(el: HTMLElement): CSSStyleDeclaration | null {
  const view = el.ownerDocument?.defaultView;
  if (view && typeof view.getComputedStyle === 'function') return view.getComputedStyle(el);
  if (typeof getComputedStyle === 'function') return getComputedStyle(el);
  return null;
}

function isHiddenDialog(dialog: HTMLElement): boolean {
  let node: HTMLElement | null = dialog;
  while (node) {
    if (node.hidden === true) return true;
    const inline = node.style;
    if (inline && (inline.display === 'none' || inline.visibility === 'hidden')) return true;
    const style = computedStyleFor(node);
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return true;
    if (node === document.body || node === document.documentElement) break;
    node = node.parentElement;
  }
  return false;
}

function isPanelDrawerDialog(dialog: HTMLElement): boolean {
  if (dialog.hasAttribute('data-panel-drawer')) return true;
  try {
    return typeof dialog.closest === 'function' && dialog.closest('[data-panel-drawer]') !== null;
  } catch {
    return false;
  }
}

/**
 * True when an open modal/overlay dialog is present in the document. Nuxt UI's
 * UModal/USlideover (Reka DialogContent) renders `role="dialog"` with
 * `data-state="open"` but no `aria-modal`; kept-mounted (unmount-on-hide: false)
 * drawer slideovers stay in the DOM while closed (`data-state="closed"` plus
 * `display: none`). Only a visible, non-closed dialog guards shortcuts. Narrow
 * panel drawers mark their slideover root `data-panel-drawer`; callers that own
 * the rail toggles pass `exceptPanelDrawer: true` so those toggles can close
 * the drawer they opened.
 */
export function openDialogElements(options: ModalDialogOptions = {}): HTMLElement[] {
  if (typeof document === 'undefined') return [];
  const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"]');
  const open: HTMLElement[] = [];
  for (const dialog of dialogs) {
    if (dialog.getAttribute('data-state') === 'closed') continue;
    if (isHiddenDialog(dialog)) continue;
    if (options.exceptPanelDrawer && isPanelDrawerDialog(dialog)) continue;
    open.push(dialog);
  }
  return open;
}

export function modalDialogOpen(options: ModalDialogOptions = {}): boolean {
  return openDialogElements(options).length > 0;
}

/**
 * Topmost visible open dialog in document order (portals mount in stack order,
 * so the last visible dialog is the one keyboard Escape/global keys should
 * target). Shares the exact visibility/open predicates as `modalDialogOpen`.
 */
export function topmostDialog(options: ModalDialogOptions = {}): HTMLElement | null {
  const open = openDialogElements(options);
  return open.length > 0 ? (open[open.length - 1] ?? null) : null;
}

/**
 * True when `element` is (or lives inside) the topmost visible open dialog.
 * Uses `topmostDialog` visibility semantics so callers do not duplicate modal
 * open/closed/hidden detection.
 */
export function isTopmostDialog(
  element: Element | null | undefined,
  options: ModalDialogOptions = {},
): boolean {
  if (!element || typeof document === 'undefined') return false;
  const topmost = topmostDialog(options);
  if (!topmost) return false;
  let owner: Element | null = null;
  try {
    if (typeof element.closest === 'function') owner = element.closest('[role="dialog"]');
  } catch {
    owner = null;
  }
  if (owner !== null) return owner === topmost;
  if (element === topmost) return true;
  try {
    return typeof topmost.contains === 'function' && topmost.contains(element);
  } catch {
    return false;
  }
}

export interface ShortcutHelpEntry {
  id: string;
  label: string;
  keys: string;
}

export interface ShortcutHelpGroup {
  scope: ShortcutScope;
  label: string;
  entries: ShortcutHelpEntry[];
}

/** Ordered help sections with platform-formatted key combos (empty scopes dropped). */
export function shortcutHelpGroups(platform: Platform = detectPlatform()): ShortcutHelpGroup[] {
  return SHORTCUT_SCOPES.map((scope) => ({
    scope,
    label: SHORTCUT_SCOPE_LABELS[scope],
    entries: shortcutsForScope(scope).map((entry) => ({
      id: entry.id,
      label: entry.label,
      keys: formatKeyCombo(entry.keys, platform),
    })),
  })).filter((group) => group.entries.length > 0);
}
