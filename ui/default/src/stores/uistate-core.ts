import type { JsonObject, JsonValue } from '../contracts/common';
import { UI_NAMESPACES } from '../contracts/uistate';
import { cloneValue, isRecord } from './helpers';

// Pure UI-state defaults, value validation, and key/address builders. Reads
// never create rows: defaults live here and are merged in memory only.

export const UI_NAMESPACE_NAMES = UI_NAMESPACES;

export type UiNamespaceName = (typeof UI_NAMESPACE_NAMES)[keyof typeof UI_NAMESPACE_NAMES];

export type ThemePreference = 'light' | 'dark';
export type QuickReplySendPreference = 'insert' | 'send';

export interface HistoryFilters {
  role?: string;
  origin?: string;
  member?: string;
  sort?: string;
  [key: string]: string | undefined;
}

export interface DebugPrefs {
  payloadPreview: boolean;
  showRaw: boolean;
  [key: string]: JsonValue;
}

export interface PrefsState {
  theme: ThemePreference;
  confirmStop: boolean;
  historyFilters: HistoryFilters;
  quickReplySend: QuickReplySendPreference;
  debug: DebugPrefs;
  /** Last opened chat id (landing resume card). */
  lastChatId: string | null;
  /** Last used new-chat connection id (landing preselection fallback). */
  lastConnectionId: string | null;
  /** First-launch guided tour dismissed or finished. */
  tourSeen: boolean;
}

export const PREF_KEYS = [
  'theme',
  'confirmStop',
  'historyFilters',
  'quickReplySend',
  'debug',
  'lastChatId',
  'lastConnectionId',
  'tourSeen',
] as const;
export type PrefKey = (typeof PREF_KEYS)[number];

export const DEFAULT_PREFS: PrefsState = {
  theme: 'light',
  confirmStop: true,
  historyFilters: {},
  quickReplySend: 'send',
  debug: { payloadPreview: false, showRaw: false },
  lastChatId: null,
  lastConnectionId: null,
  tourSeen: false,
};

export interface LayoutState {
  leftRailOpen: boolean;
  rightRailOpen: boolean;
  leftRailSurface?: string;
  rightRailSurface?: string;
  dockCollapsed?: boolean;
  workspacePrefs?: JsonObject;
}

export const DEFAULT_LAYOUT: LayoutState = {
  leftRailOpen: true,
  rightRailOpen: true,
};

/** One persisted open-window/surface instance row (namespace ui.windows). */
export interface WindowRecord {
  surface: string;
  instanceKey: string;
  context?: JsonValue;
  host: string;
  open: boolean;
  openedAt?: number;
}

export const LAYOUT_ROW_KEY = 'layout';

// --- Address/key validation + generation ------------------------------------

export const UI_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const UI_NAMESPACE_RE = /^[a-z][a-z0-9._-]{0,47}$/;
export const UI_SCOPE_RE = /^(ui|[a-z][a-z0-9_-]*:[^\s]+)$/;

export function isValidUiKey(key: string): boolean {
  return UI_KEY_RE.test(key);
}

export function isValidUiNamespace(namespace: string): boolean {
  return UI_NAMESPACE_RE.test(namespace);
}

export function isValidUiScope(scope: string): boolean {
  return UI_SCOPE_RE.test(scope);
}

/** Make a single key segment safe for UiKeySchema (invalid chars -> '-'). */
export function sanitizeKeyPart(part: string): string {
  let out = String(part ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[._-]+/, '')
    .replace(/[._-]+$/, '');
  if (out.length === 0) out = 'x';
  if (!/^[A-Za-z0-9]/.test(out)) out = `x${out}`;
  return out;
}

function shortHash(value: string): string {
  let hash = 5381;
  for (let i = 0; i < value.length; i++) {
    hash = ((hash << 5) + hash + value.charCodeAt(i)) >>> 0;
  }
  return hash.toString(16).padStart(8, '0').slice(0, 8);
}

/** Build a regex-safe UiKey from parts; long joins are truncated with a hash suffix. */
export function makeUiKey(...parts: string[]): string {
  const full = parts
    .filter((part) => part !== undefined && part !== null && String(part).length > 0)
    .map((part) => sanitizeKeyPart(part))
    .join('.');
  const base = full.length > 0 ? full : 'x';
  if (base.length <= 64) return base;
  const hash = shortHash(base);
  const head = base.slice(0, 64 - hash.length - 1).replace(/[._-]+$/, '');
  return `${head || 'x'}-${hash}`;
}

/** ui.windows row key: surface + sanitized instance context. */
export function windowRecordKey(surface: string, instanceKey: string): string {
  return makeUiKey('window', surface, instanceKey);
}

/** ui.surfaces row key for a surface id. */
export function surfaceStateKey(surfaceId: string): string {
  return makeUiKey('surface', surfaceId);
}

/** ui.editor row key for a surface id. */
export function editorStateKey(surfaceId: string): string {
  return makeUiKey('editor', surfaceId);
}

/** Entity/context scope (`chat:<id>`, `entity:<kind>:<id>`); default `ui`. */
export function normalizeScope(scope?: string | null): string {
  if (!scope || scope === 'ui') return 'ui';
  return scope;
}

/** Address key for pending/error maps: `${namespace}|${key}|${scope}`. */
export function uiAddressKey(namespace: string, key: string, scope = 'ui'): string {
  return `${namespace}|${key}|${scope}`;
}

// --- Defaults merging (reads never create rows) ------------------------------

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Merge persisted ui.prefs rows (keyed by pref key) over defaults. */
export function mergePrefs(rowValues: Record<string, JsonValue | undefined>): PrefsState {
  const out: PrefsState = {
    theme: DEFAULT_PREFS.theme,
    confirmStop: DEFAULT_PREFS.confirmStop,
    historyFilters: {},
    quickReplySend: DEFAULT_PREFS.quickReplySend,
    debug: { ...DEFAULT_PREFS.debug },
    lastChatId: null,
    lastConnectionId: null,
    tourSeen: DEFAULT_PREFS.tourSeen,
  };
  const theme = rowValues.theme;
  if (theme === 'light' || theme === 'dark') out.theme = theme;
  if (typeof rowValues.confirmStop === 'boolean') out.confirmStop = rowValues.confirmStop;
  if (typeof rowValues.tourSeen === 'boolean') out.tourSeen = rowValues.tourSeen;
  if (rowValues.quickReplySend === 'insert' || rowValues.quickReplySend === 'send') {
    out.quickReplySend = rowValues.quickReplySend;
  }
  if (rowValues.lastChatId === null) out.lastChatId = null;
  else if (typeof rowValues.lastChatId === 'string' && rowValues.lastChatId.length > 0) {
    out.lastChatId = rowValues.lastChatId;
  }
  if (rowValues.lastConnectionId === null) out.lastConnectionId = null;
  else if (typeof rowValues.lastConnectionId === 'string' && rowValues.lastConnectionId.length > 0) {
    out.lastConnectionId = rowValues.lastConnectionId;
  }
  const filters = rowValues.historyFilters;
  if (isRecord(filters)) {
    const next: HistoryFilters = {};
    for (const key of ['role', 'origin', 'member', 'sort']) {
      const value = stringOrUndefined(filters[key]);
      if (value !== undefined) next[key] = value;
    }
    out.historyFilters = next;
  }
  const debug = rowValues.debug;
  if (isRecord(debug)) {
    const next: DebugPrefs = { ...DEFAULT_PREFS.debug };
    for (const [key, value] of Object.entries(debug)) {
      if (value !== undefined) next[key] = cloneValue(value as JsonValue);
    }
    if (typeof next.payloadPreview !== 'boolean') next.payloadPreview = false;
    if (typeof next.showRaw !== 'boolean') next.showRaw = false;
    out.debug = next;
  }
  return out;
}

/** Merge the ui.layout row value over defaults; null surface clears to unset. */
export function mergeLayout(value: JsonValue | undefined): LayoutState {
  const out: LayoutState = { ...DEFAULT_LAYOUT };
  if (!isRecord(value)) return out;
  if (typeof value.leftRailOpen === 'boolean') out.leftRailOpen = value.leftRailOpen;
  if (typeof value.rightRailOpen === 'boolean') out.rightRailOpen = value.rightRailOpen;
  const leftSurface = stringOrUndefined(value.leftRailSurface);
  if (leftSurface !== undefined) out.leftRailSurface = leftSurface;
  const rightSurface = stringOrUndefined(value.rightRailSurface);
  if (rightSurface !== undefined) out.rightRailSurface = rightSurface;
  if (typeof value.dockCollapsed === 'boolean') out.dockCollapsed = value.dockCollapsed;
  if (isRecord(value.workspacePrefs)) out.workspacePrefs = cloneValue(value.workspacePrefs);
  return out;
}

/** Parse one ui.windows row value into a WindowRecord (null if malformed). */
export function parseWindowRecord(value: JsonValue | undefined): WindowRecord | null {
  if (!isRecord(value)) return null;
  const surface = typeof value.surface === 'string' ? value.surface : '';
  const instanceKey = typeof value.instanceKey === 'string' ? value.instanceKey : '';
  const host = typeof value.host === 'string' ? value.host : '';
  if (!surface || !instanceKey || !host) return null;
  const record: WindowRecord = {
    surface,
    instanceKey,
    host,
    open: typeof value.open === 'boolean' ? value.open : true,
  };
  if ('context' in value && value.context !== undefined) {
    record.context = cloneValue(value.context as JsonValue);
  }
  if (typeof value.openedAt === 'number') record.openedAt = value.openedAt;
  return record;
}
