import type { JsonValue } from '../contracts/common';
import { UI_NAMESPACES } from '../contracts/uistate';
import { parseSavedLooks } from '@/shared/saved-looks';
import type { SavedLooks } from '@/shared/saved-looks';
import { CUSTOM_CSS_MAX, DEFAULT_APPEARANCE, parseAppearance } from '@/shared/appearance';
import type { Appearance } from '@/shared/appearance';
import { cloneValue, isRecord } from '@/shared/json';
import { DEFAULT_LOOK, isLook } from '@/shared/theme';
import { DEFAULT_TAG_MENU, parseTagMenu } from '@/shared/tag-menu';
import type { TagMenu } from '@/shared/tag-menu';
import type { LookPreference, ThemePreference } from '@/shared/theme';

// Pure UI-state defaults, value validation, and key/address builders. Reads
// never create rows: defaults live here and are merged in memory only.

// Wire address grammar lives in contracts; re-exported under the existing
// store-facing names (the loose client scope pattern is deleted).
export {
  UI_KEY_RE,
  UI_NAMESPACE_RE,
  isValidUiKey,
  isValidUiNamespace,
  isValidUiScope,
} from '../contracts/ui-state-grammar';

export const UI_NAMESPACE_NAMES = UI_NAMESPACES;

export type UiNamespaceName = (typeof UI_NAMESPACE_NAMES)[keyof typeof UI_NAMESPACE_NAMES];

export type QuickReplySendPreference = 'insert' | 'send';

export interface HistoryFilters {
  role?: string;
  origin?: string;
  member?: string;
  sort?: string;
  [key: string]: string | undefined;
}

/** A named set of tags the user applies to gallery pictures. */
export interface TagSet {
  name: string;
  tags: string[];
}

export interface PrefsState {
  theme: ThemePreference;
  /** Color set of the app. */
  look: LookPreference;
  /** Text sizes, fonts, spacing and corners. */
  appearance: Appearance;
  /** The user's own style rules, applied after the app's. */
  customCss: string;
  /** Named looks, by id. */
  savedLooks: SavedLooks;
  confirmStop: boolean;
  /** Read each new reply aloud in the window that asked for it. */
  readReplies: boolean;
  /** Say so on the context bar when a chat's prompt is rebuilt unusually often. */
  rebuildHint: boolean;
  historyFilters: HistoryFilters;
  quickReplySend: QuickReplySendPreference;
  /** Last opened chat id (landing resume card). */
  lastChatId: string | null;
  /** Persona of the chat made last: '' for none, null before the first. */
  lastPersonaId: string | null;
  /** Chats kept at the top of the chat list. */
  pinnedChatIds: string[];
  /** Failures up to this time were seen on the Activity page. */
  failuresSeenAt: number;
  /** First-launch guided tour dismissed or finished. */
  tourSeen: boolean;
  /** Steps of the guided start the user skipped. */
  starterSkipped: string[];
  /** Saved tag sets for gallery pictures. */
  galleryTagSets: TagSet[];
  /** The Gallery panel shows the newest turns with pictures large, so many; 0 shows all small. */
  galleryLargeTurns: number;
  /** Connection ids in the user's order; ones it lacks follow the one made before them. */
  connectionOrder: string[];
  /** Chat connections left out of the list below the message box. */
  quickListHidden: string[];
  /** Lists of connections keep those that share a prompt cache together. */
  connectionCacheGroups: boolean;
  /** Which tags the Tags menus offer. */
  tagMenu: TagMenu;
}

export const PREF_KEYS = [
  'theme',
  'look',
  'appearance',
  'customCss',
  'savedLooks',
  'confirmStop',
  'readReplies',
  'rebuildHint',
  'historyFilters',
  'quickReplySend',
  'lastChatId',
  'lastPersonaId',
  'pinnedChatIds',
  'failuresSeenAt',
  'tourSeen',
  'starterSkipped',
  'galleryTagSets',
  'galleryLargeTurns',
  'connectionOrder',
  'quickListHidden',
  'connectionCacheGroups',
  'tagMenu',
] as const;
export type PrefKey = (typeof PREF_KEYS)[number];

export const DEFAULT_PREFS: PrefsState = {
  theme: 'system',
  look: DEFAULT_LOOK,
  appearance: { ...DEFAULT_APPEARANCE },
  customCss: '',
  savedLooks: {},
  confirmStop: true,
  readReplies: false,
  rebuildHint: true,
  historyFilters: {},
  quickReplySend: 'send',
  lastChatId: null,
  lastPersonaId: null,
  pinnedChatIds: [],
  failuresSeenAt: 0,
  tourSeen: false,
  starterSkipped: [],
  galleryTagSets: [],
  galleryLargeTurns: 0,
  connectionOrder: [],
  quickListHidden: [],
  connectionCacheGroups: true,
  tagMenu: { ...DEFAULT_TAG_MENU },
};

/** Tombstone close/dock intent persisted on a closed window record. */
export type WindowCloseIntent = 'close' | 'dock';

/** One persisted open-window/surface instance row (namespace ui.windows). */
export interface WindowRecord {
  surface: string;
  instanceKey: string;
  context?: JsonValue;
  host: string;
  open: boolean;
  openedAt?: number;
  closeIntent?: WindowCloseIntent;
}

// --- Address/key generation ------------------------------------------------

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

/** Address scope (`ui` or `<kind>:<id>`, e.g. `chat:<id>`); empty/null resolves to `ui`. */
export { normalizeUiScope as normalizeScope } from '../contracts/ui-state-grammar';

/** Address key for pending/error maps: `${namespace}|${key}|${scope}`. */
export function uiAddressKey(namespace: string, key: string, scope = 'ui'): string {
  return `${namespace}|${key}|${scope}`;
}

// --- Defaults merging (reads never create rows) ------------------------------

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/** Merge persisted ui.prefs rows (keyed by pref key) over defaults. */
export function mergePrefs(rowValues: Record<string, JsonValue | undefined>): PrefsState {
  const out: PrefsState = {
    theme: DEFAULT_PREFS.theme,
    look: DEFAULT_PREFS.look,
    appearance: parseAppearance(rowValues.appearance),
    customCss:
      typeof rowValues.customCss === 'string' ? rowValues.customCss.slice(0, CUSTOM_CSS_MAX) : '',
    savedLooks: parseSavedLooks(rowValues.savedLooks),
    confirmStop: DEFAULT_PREFS.confirmStop,
    readReplies: DEFAULT_PREFS.readReplies,
    rebuildHint: DEFAULT_PREFS.rebuildHint,
    historyFilters: {},
    quickReplySend: DEFAULT_PREFS.quickReplySend,
    lastChatId: null,
    lastPersonaId: null,
    pinnedChatIds: [],
    failuresSeenAt: 0,
    tourSeen: DEFAULT_PREFS.tourSeen,
    starterSkipped: stringList(rowValues.starterSkipped),
    galleryTagSets: [],
    galleryLargeTurns: DEFAULT_PREFS.galleryLargeTurns,
    connectionOrder: stringList(rowValues.connectionOrder),
    quickListHidden: stringList(rowValues.quickListHidden),
    connectionCacheGroups: DEFAULT_PREFS.connectionCacheGroups,
    tagMenu: parseTagMenu(rowValues.tagMenu),
  };
  const tagSets = rowValues.galleryTagSets;
  if (Array.isArray(tagSets)) {
    for (const item of tagSets) {
      if (!isRecord(item) || typeof item.name !== 'string' || !Array.isArray(item.tags)) continue;
      const tags = item.tags.filter((tag): tag is string => typeof tag === 'string');
      if (item.name.trim() && tags.length > 0) out.galleryTagSets.push({ name: item.name, tags });
    }
  }
  const largeTurns = rowValues.galleryLargeTurns;
  if (typeof largeTurns === 'number' && Number.isInteger(largeTurns) && largeTurns > 0) {
    out.galleryLargeTurns = largeTurns;
  }
  const theme = rowValues.theme;
  if (theme === 'light' || theme === 'dark' || theme === 'system') out.theme = theme;
  if (isLook(rowValues.look)) out.look = rowValues.look;
  if (typeof rowValues.confirmStop === 'boolean') out.confirmStop = rowValues.confirmStop;
  if (typeof rowValues.readReplies === 'boolean') out.readReplies = rowValues.readReplies;
  if (typeof rowValues.rebuildHint === 'boolean') out.rebuildHint = rowValues.rebuildHint;
  if (typeof rowValues.tourSeen === 'boolean') out.tourSeen = rowValues.tourSeen;
  if (rowValues.quickReplySend === 'insert' || rowValues.quickReplySend === 'send') {
    out.quickReplySend = rowValues.quickReplySend;
  }
  if (rowValues.lastChatId === null) out.lastChatId = null;
  else if (typeof rowValues.lastChatId === 'string' && rowValues.lastChatId.length > 0) {
    out.lastChatId = rowValues.lastChatId;
  }
  if (typeof rowValues.lastPersonaId === 'string') out.lastPersonaId = rowValues.lastPersonaId;
  out.pinnedChatIds = stringList(rowValues.pinnedChatIds);
  if (typeof rowValues.connectionCacheGroups === 'boolean') {
    out.connectionCacheGroups = rowValues.connectionCacheGroups;
  }
  if (typeof rowValues.failuresSeenAt === 'number') out.failuresSeenAt = rowValues.failuresSeenAt;
  const filters = rowValues.historyFilters;
  if (isRecord(filters)) {
    const next: HistoryFilters = {};
    for (const key of ['role', 'origin', 'member', 'sort']) {
      const value = stringOrUndefined(filters[key]);
      if (value !== undefined) next[key] = value;
    }
    out.historyFilters = next;
  }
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
  if (value.closeIntent === 'close' || value.closeIntent === 'dock') {
    record.closeIntent = value.closeIntent;
  }
  return record;
}
