import { defineStore } from 'pinia';
import { computed, onScopeDispose, ref, shallowReactive, shallowRef, watch } from 'vue';
import type { JsonObject } from '../contracts/common';
import { isPlainJsonObject } from '@/shared/json';
import { showsState } from '@/shared/state-displays';
import { useChatStore } from './chat';
import { useUiStateStore } from './uiState';
import { UI_NAMESPACE_NAMES } from './uistate-core';
import { jsonEqual } from './helpers';

// Per-active-chat transient workspace state (asked search + contiguous
// selection) and per-chat persisted panel layout (`ui.layout` key `panels`,
// scope `chat:<id>`): `{ left, right: { tabs, active, collapsed, width }, floating }`.
// A floating tab still belongs to its side: it goes back there, and shows there
// where there is no room for windows.
// Only what the user changed is stored; the rest follows the user's own default
// for new chats (same key, scope `ui`), then the built-in one.
//
// Boundary note: stores may not import `@/surfaces` (scripts/boundary-lint.mjs),
// so this module carries only the pure chat-scoped key mirror
// (`chat:<id>`, see surfaces/registry.chatInstanceKey), the panel-hosted
// surface id set mirror (`panelSurfaces()`), and side defaults; window/popout
// helpers over `@/surfaces` live in `composables/chatWorkspace.ts`.

export type ChatPanelSide = 'left' | 'right';

export interface PanelLayout {
  tabs: string[];
  active: string | null;
  collapsed: boolean;
  width: number;
}

/** A tab shown as a window over the chat, placed in the workspace. */
export interface FloatingPanel {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ChatPanelsState {
  left: PanelLayout;
  right: PanelLayout;
  /** The front one is last. */
  floating: FloatingPanel[];
}

export const CHAT_PANELS_ROW_KEY = 'panels';
export const PANEL_MIN_WIDTH = 224;
export const PANEL_MAX_WIDTH = 640;
export const PANEL_DEFAULT_WIDTH = 360;
export const PANEL_WIDTH_DEBOUNCE_MS = 250;

/** What a new chat has open on each side; the first tab is the active one. */
const DEFAULT_TABS: Record<ChatPanelSide, readonly string[]> = {
  left: ['chat.party', 'chat.card', 'chat.lore'],
  right: ['chat.activity', 'chat.media', 'chat.prompts', 'chat.connection', 'chat.search'],
};
const STATE_SURFACE = 'chat.state';
const KNOWN_PANEL_SURFACES = new Set([
  ...DEFAULT_TABS.left,
  ...DEFAULT_TABS.right,
  STATE_SURFACE,
  'chat.context',
  'app.guide',
]);
/** Scope of the layout the user keeps as the start of new chats. */
const OWN_DEFAULT_SCOPE = 'ui';

function chatScope(chatId: string): string {
  return `chat:${chatId}`;
}

// Mirrors surfaces/registry.chatInstanceKey for a chat-scoped context
// (stores may not import surfaces).
function chatInstanceKeyFor(chatId: string): string {
  return chatId ? `chat:${chatId}` : 'profile';
}

/**
 * Mirrors the exact surface registry instance keys for panel-hosted chat
 * surfaces in the panel context (`{surfaceId, chatId}`, no turn override):
 * chat/turn-keyed surfaces all resolve to the chat base `chat:<id>`. Unknown
 * surfaces have no panel instance key. Parity with the registry is tested.
 */
function panelInstanceKeyFor(surfaceId: string, chatId: string): string | null {
  return chatId && KNOWN_PANEL_SURFACES.has(surfaceId) ? chatInstanceKeyFor(chatId) : null;
}

function clampWidth(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return PANEL_DEFAULT_WIDTH;
  return Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, Math.round(value)));
}

function validSurfaceId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return KNOWN_PANEL_SURFACES.has(trimmed) ? trimmed : null;
}

/**
 * Panels start open only where the center keeps a full reading column beside
 * them; below that they start as rails so the story gets the room. Applies
 * until the user changes the layout, which then persists.
 */
const PANELS_OPEN_MEDIA_QUERY = '(min-width: 1400px)';

const matchRoom = (): MediaQueryList | undefined =>
  typeof window === 'undefined' ? undefined : window.matchMedia?.(PANELS_OPEN_MEDIA_QUERY);
/** Followed, so panels nobody changed open and fold as the window is resized. */
const roomChanges = shallowRef(0);
matchRoom()?.addEventListener?.('change', () => {
  roomChanges.value += 1;
});

function panelsOpenByDefault(): boolean {
  return roomChanges.value >= 0 && matchRoom()?.matches === true;
}

function builtInPanels(): ChatPanelsState {
  const side = (id: ChatPanelSide): PanelLayout => ({
    tabs: [...DEFAULT_TABS[id]],
    active: DEFAULT_TABS[id][0] ?? null,
    collapsed: false,
    width: PANEL_DEFAULT_WIDTH,
  });
  return { left: side('left'), right: side('right'), floating: [] };
}

/**
 * The layout a chat starts with: the user's own default over the built-in one,
 * collapsed where the window has no room for it. A card with a display that is
 * open by default brings its State panel, at any width.
 */
export function startingPanels(ownDefault: unknown = null, showsState = false): ChatPanelsState {
  const start = mergeChatPanels(ownDefault, builtInPanels());
  if (!panelsOpenByDefault()) {
    start.left.collapsed = true;
    start.right.collapsed = true;
  }
  if (showsState) {
    const side = start.left.tabs.includes(STATE_SURFACE) ? 'left' : 'right';
    const tabs = [STATE_SURFACE, ...start[side].tabs.filter((id) => id !== STATE_SURFACE)];
    start[side] = { ...start[side], tabs, active: STATE_SURFACE, collapsed: false };
  }
  return start;
}

function cloneLayout(layout: PanelLayout): PanelLayout {
  return {
    tabs: [...layout.tabs],
    active: layout.active,
    collapsed: layout.collapsed,
    width: layout.width,
  };
}

function withSide(current: ChatPanelsState, side: ChatPanelSide, layout: PanelLayout): ChatPanelsState {
  return {
    left: side === 'left' ? cloneLayout(layout) : cloneLayout(current.left),
    right: side === 'right' ? cloneLayout(layout) : cloneLayout(current.right),
    floating: current.floating,
  };
}

/** The layout with a surface no longer floating. */
function docked(current: ChatPanelsState, surfaceId: string): ChatPanelsState {
  return { ...current, floating: current.floating.filter(({ id }) => id !== surfaceId) };
}

function sideOf(current: ChatPanelsState, surfaceId: string): ChatPanelSide | null {
  if (current.left.tabs.includes(surfaceId)) return 'left';
  return current.right.tabs.includes(surfaceId) ? 'right' : null;
}

function floatingFrom(raw: unknown): FloatingPanel[] {
  if (!Array.isArray(raw)) return [];
  const floating = new Map<string, FloatingPanel>();
  for (const item of raw) {
    if (!isPlainJsonObject(item)) continue;
    const id = validSurfaceId(item.id);
    const { x, y, width, height } = item;
    if (!id || ![x, y, width, height].every((value) => Number.isFinite(value))) continue;
    floating.set(id, { id, x, y, width, height } as FloatingPanel);
  }
  return [...floating.values()];
}

/** Remove a tab; fix the active tab to the next/adjacent remaining tab (or null). */
function removeTabFromSide(layout: PanelLayout, surfaceId: string): PanelLayout {
  const index = layout.tabs.indexOf(surfaceId);
  if (index < 0) return cloneLayout(layout);
  const tabs = layout.tabs.filter((id) => id !== surfaceId);
  let active = layout.active;
  if (tabs.length === 0) {
    active = null;
  } else if (active === null || active === surfaceId || !tabs.includes(active)) {
    active = tabs[Math.min(index, tabs.length - 1)] ?? null;
  }
  return {
    tabs,
    active,
    collapsed: tabs.length === 0 ? true : layout.collapsed,
    width: layout.width,
  };
}

/** Add a tab (deduped) and activate it unless `activate` is false with a live active tab. */
function addTabToSide(layout: PanelLayout, surfaceId: string, activate: boolean): PanelLayout {
  const tabs = layout.tabs.includes(surfaceId) ? [...layout.tabs] : [...layout.tabs, surfaceId];
  const keepActive = !activate && layout.active !== null && tabs.includes(layout.active);
  return {
    tabs,
    active: keepActive ? layout.active : surfaceId,
    collapsed: false,
    width: layout.width,
  };
}

/**
 * Merge a stored panel layout over the one it starts from; malformed fields fall
 * back, unknown surface ids are rejected, and each surface is placed on one side
 * only (left keeps ownership; duplicates are removed from right).
 */
export function mergeChatPanels(raw: unknown, base: ChatPanelsState = startingPanels()): ChatPanelsState {
  if (!isPlainJsonObject(raw)) return base;
  const mergeSide = (side: ChatPanelSide): PanelLayout => {
    const fallback = base[side];
    const candidate = raw[side];
    if (!isPlainJsonObject(candidate)) return cloneLayout(fallback);
    let tabs: string[];
    if (Array.isArray(candidate.tabs)) {
      tabs = [];
      for (const item of candidate.tabs) {
        const id = validSurfaceId(item);
        if (id && !tabs.includes(id)) tabs.push(id);
      }
    } else {
      tabs = [...fallback.tabs];
    }
    const activeCandidate = validSurfaceId(
      candidate.active === undefined ? fallback.active : candidate.active,
    );
    const active =
      activeCandidate !== null && tabs.includes(activeCandidate)
        ? activeCandidate
        : (tabs[0] ?? null);
    return {
      tabs,
      active,
      collapsed: typeof candidate.collapsed === 'boolean' ? candidate.collapsed : fallback.collapsed,
      width: candidate.width === undefined ? fallback.width : clampWidth(candidate.width),
    };
  };
  const left = mergeSide('left');
  const right = mergeSide('right');
  const leftSet = new Set(left.tabs);
  right.tabs = right.tabs.filter((id) => !leftSet.has(id));
  if (right.active !== null && !right.tabs.includes(right.active)) {
    right.active = right.tabs[0] ?? null;
  }
  const floating = (raw.floating === undefined ? base.floating : floatingFrom(raw.floating)).filter(
    ({ id }) => left.tabs.includes(id) || right.tabs.includes(id),
  );
  return { left, right, floating };
}

type PanelsPatch = Partial<Record<ChatPanelSide, Partial<PanelLayout>>> & { floating?: FloatingPanel[] };

function applyPanelsPatch(raw: unknown, patch: PanelsPatch): JsonObject {
  const sides = isPlainJsonObject(raw) ? raw : {};
  const next: JsonObject = {};
  for (const side of ['left', 'right'] as const) {
    const stored = sides[side];
    if (stored === undefined && !patch[side]) continue;
    next[side] = { ...(isPlainJsonObject(stored) ? stored : {}), ...patch[side] };
  }
  const floating = patch.floating ?? sides.floating;
  if (floating !== undefined) next.floating = floating as JsonObject[string];
  return next;
}

/** Row ids between two rows (inclusive) in display order (position, then id). */
function rangeBetweenRows(
  rows: readonly { id: string; position: number }[],
  anchorId: string,
  targetId: string,
): string[] {
  const sorted = [...rows].sort((a, b) => {
    if (a.position !== b.position) return a.position - b.position;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const targetIndex = sorted.findIndex((row) => row.id === targetId);
  if (targetIndex < 0) return [];
  const anchorIndex = sorted.findIndex((row) => row.id === anchorId);
  if (anchorIndex < 0) {
    const target = sorted[targetIndex];
    return target ? [target.id] : [];
  }
  const start = Math.min(anchorIndex, targetIndex);
  const end = Math.max(anchorIndex, targetIndex);
  return sorted.slice(start, end + 1).map((row) => row.id);
}

export const useChatWorkspaceStore = defineStore('chatWorkspace', () => {
  const chat = useChatStore();
  const uiState = useUiStateStore();

  // --- Active chat + transient search/selection state ----------------------

  const activeChatId = ref<string | null>(null);
  /** A search somebody asked for, until the Search panel takes it up. */
  const searchAsked = shallowRef<{ chatId: string; query: string } | null>(null);
  const selectionMode = ref(false);
  const selectedIds = ref<string[]>([]);

  function resetTransient(): void {
    searchAsked.value = null;
    selectionMode.value = false;
    selectedIds.value = [];
  }

  /** Bind the active chat; switching chats resets transient search/selection. */
  function bindChat(chatId: string | null): void {
    const next = chatId && chatId.length > 0 ? chatId : null;
    if (next === null) {
      activeChatId.value = null;
      resetTransient();
      return;
    }
    if (activeChatId.value === next) return;
    activeChatId.value = next;
    resetTransient();
  }

  function askSearch(chatId: string, query = ''): void {
    if (chatId) searchAsked.value = { chatId, query };
  }

  /** The search asked for in this chat; it is handed out once. */
  function takeSearch(chatId: string): string | null {
    const asked = searchAsked.value;
    if (!asked || asked.chatId !== chatId) return null;
    searchAsked.value = null;
    return asked.query;
  }

  function setSelectionMode(enabled: boolean): void {
    selectionMode.value = enabled;
    if (!enabled) selectedIds.value = [];
  }

  function clearSelection(): void {
    selectedIds.value = [];
  }

  function exitSelection(): void {
    selectedIds.value = [];
    selectionMode.value = false;
  }

  /**
   * Contiguous row selection: first click selects one row; clicking an already
   * selected row clears the selection; otherwise the range from the first
   * selected row to the clicked row (inclusive, display order) replaces it.
   */
  function toggleRow(rowId: string): void {
    if (!selectionMode.value || !rowId) return;
    const current = selectedIds.value;
    if (current.length === 0) {
      selectedIds.value = [rowId];
      return;
    }
    if (current.includes(rowId)) {
      selectedIds.value = [];
      return;
    }
    const anchor = current[0];
    if (!anchor) {
      selectedIds.value = [rowId];
      return;
    }
    const rows = chat.rows ?? [];
    selectedIds.value = rangeBetweenRows(rows, anchor, rowId);
  }

  // --- Per-chat panel layout (persisted under ui.layout / panels) ----------

  /** Changes the UI-state mirror does not show yet, one patch per chat. */
  const unsaved = shallowReactive<Record<string, PanelsPatch>>({});
  /** Chats whose write ended: the mirror's next emission is what counts. */
  const written = new Set<string>();
  /** Dragging a divider saves once it rests. */
  let widthSave: { chatId: string; timer: ReturnType<typeof setTimeout> } | null = null;

  /** Whether the chat's card has a display that is open by default. */
  function chatShowsState(chatId: string): boolean {
    return chat.activeChatId === chatId && showsState(chat.extensionDefinitions);
  }

  function layoutRow(chatId: string): unknown {
    const stored = uiState.getRow(UI_NAMESPACE_NAMES.layout, CHAT_PANELS_ROW_KEY, chatScope(chatId))
      ?.value;
    const patch = unsaved[chatId];
    return patch ? applyPanelsPatch(stored, patch) : stored;
  }

  const ownDefault = computed<unknown>(
    () => uiState.getRow(UI_NAMESPACE_NAMES.layout, CHAT_PANELS_ROW_KEY, OWN_DEFAULT_SCOPE)?.value,
  );
  /** The user keeps a layout of their own for new chats. */
  const hasOwnDefault = computed(
    () => isPlainJsonObject(ownDefault.value) && Object.keys(ownDefault.value).length > 0,
  );

  function startFor(chatId: string): ChatPanelsState {
    return startingPanels(ownDefault.value, chatShowsState(chatId));
  }

  /** Effective panel layout for a chat: what is stored or being stored, over how it starts. */
  function panelsFor(chatId: string): ChatPanelsState {
    return chatId ? mergeChatPanels(layoutRow(chatId), startFor(chatId)) : startingPanels();
  }

  /** New chats, and those whose panels were never changed, start like this chat. */
  function keepAsDefault(chatId: string): Promise<boolean> {
    const layout = panelsFor(chatId);
    // A card that shows its state brings that panel itself.
    if (chatShowsState(chatId)) {
      layout.left = removeTabFromSide(layout.left, STATE_SURFACE);
      layout.right = removeTabFromSide(layout.right, STATE_SURFACE);
    }
    return uiState.setValue(UI_NAMESPACE_NAMES.layout, CHAT_PANELS_ROW_KEY, OWN_DEFAULT_SCOPE, layout);
  }

  function forgetOwnDefault(): Promise<boolean> {
    return uiState.setValue(UI_NAMESPACE_NAMES.layout, CHAT_PANELS_ROW_KEY, OWN_DEFAULT_SCOPE, {});
  }

  function cancelWidthSave(): void {
    if (widthSave) clearTimeout(widthSave.timer);
    widthSave = null;
  }

  async function savePanels(chatId: string): Promise<void> {
    const patch = unsaved[chatId];
    if (!patch) return;
    if (widthSave?.chatId === chatId) cancelWidthSave();
    await uiState.patchValue(
      UI_NAMESPACE_NAMES.layout,
      CHAT_PANELS_ROW_KEY,
      chatScope(chatId),
      patch as JsonObject,
    );
    if (unsaved[chatId] === patch) written.add(chatId);
  }

  watch(
    () => uiState.rows,
    () => {
      for (const chatId of written) delete unsaved[chatId];
      written.clear();
    },
  );

  /** Show a change at once; returns false when it changes nothing. */
  function applyChange(chatId: string, change: PanelsPatch): boolean {
    const before = layoutRow(chatId);
    if (jsonEqual(applyPanelsPatch(before, change), before)) return false;
    written.delete(chatId);
    unsaved[chatId] = applyPanelsPatch(unsaved[chatId], change) as PanelsPatch;
    return true;
  }

  function changePanels(chatId: string, change: PanelsPatch): void {
    if (applyChange(chatId, change)) void savePanels(chatId);
  }

  /** Change where surfaces are placed: stored whole, so later defaults do not move them. */
  function mutatePanels(
    chatId: string,
    mutate: (current: ChatPanelsState) => ChatPanelsState | null,
  ): void {
    if (!chatId) return;
    const next = mutate(panelsFor(chatId));
    // A closed tab opens in its panel next time.
    if (next) changePanels(chatId, { ...next, floating: next.floating.filter(({ id }) => sideOf(next, id)) });
  }

  function togglePanel(chatId: string, side: ChatPanelSide): void {
    if (!chatId) return;
    changePanels(chatId, { [side]: { collapsed: !panelsFor(chatId)[side].collapsed } });
  }

  function setPanelActive(chatId: string, side: ChatPanelSide, surfaceId: string): void {
    const valid = validSurfaceId(surfaceId);
    if (!chatId || !valid) return;
    mutatePanels(chatId, (current) => {
      const layout = current[side];
      if (!layout.tabs.includes(valid) || layout.active === valid) return null;
      return withSide(current, side, { ...cloneLayout(layout), active: valid });
    });
  }

  function closePanelTab(chatId: string, side: ChatPanelSide, surfaceId: string): void {
    if (!chatId || !surfaceId) return;
    mutatePanels(chatId, (current) => {
      if (!current[side].tabs.includes(surfaceId)) return null;
      return withSide(current, side, removeTabFromSide(current[side], surfaceId));
    });
  }

  /** Close every tab of a side and leave it open; its windows stay. */
  function closePanelTabs(chatId: string, side: ChatPanelSide): void {
    mutatePanels(chatId, (current) => {
      const tabs = current[side].tabs.filter((tab) => current.floating.some(({ id }) => id === tab));
      return withSide(current, side, { ...current[side], tabs, active: null, collapsed: false });
    });
  }

  /** Show an open tab as a window, or change its place and size; it comes to the front. */
  function floatPanel(chatId: string, panel: FloatingPanel): void {
    mutatePanels(chatId, (current) => {
      const side = sideOf(current, panel.id);
      if (!side) return null;
      const floating = [...docked(current, panel.id).floating, { ...panel }];
      const layout = current[side];
      if (layout.active !== panel.id) return { ...current, floating };
      // The side shows its nearest tab that is still there.
      const at = layout.tabs.indexOf(panel.id);
      const left = layout.tabs.filter((tab) => !floating.some(({ id }) => id === tab));
      const next = left.find((tab) => layout.tabs.indexOf(tab) > at) ?? left.at(-1) ?? panel.id;
      return { ...withSide(current, side, { ...layout, active: next }), floating };
    });
  }

  /** Put a window back as the active tab of its side. */
  function dockFloating(chatId: string, surfaceId: string): void {
    mutatePanels(chatId, (current) => {
      const side = sideOf(current, surfaceId);
      if (!side) return null;
      return withSide(docked(current, surfaceId), side, { ...current[side], active: surfaceId, collapsed: false });
    });
  }

  function movePanelTab(chatId: string, side: ChatPanelSide, surfaceId: string): void {
    const valid = validSurfaceId(surfaceId);
    if (!chatId || !valid) return;
    mutatePanels(chatId, (current) => {
      if (!current[side].tabs.includes(valid)) return null;
      const other: ChatPanelSide = side === 'left' ? 'right' : 'left';
      const base = withSide(docked(current, valid), side, removeTabFromSide(current[side], valid));
      return withSide(base, other, addTabToSide(base[other], valid, true));
    });
  }

  /** Put a surface on a side, in front of `before` or at the end, and show it. */
  function placePanelTab(
    chatId: string,
    side: ChatPanelSide,
    surfaceId: string,
    before: string | null = null,
  ): void {
    const valid = validSurfaceId(surfaceId);
    if (!chatId || !valid || before === valid) return;
    mutatePanels(chatId, (current) => {
      const other: ChatPanelSide = side === 'left' ? 'right' : 'left';
      const base = withSide(docked(current, valid), other, removeTabFromSide(current[other], valid));
      const tabs = base[side].tabs.filter((id) => id !== valid);
      const at = before === null ? -1 : tabs.indexOf(before);
      tabs.splice(at < 0 ? tabs.length : at, 0, valid);
      return withSide(base, side, { ...base[side], tabs, active: valid, collapsed: false });
    });
  }

  /** Back to the layout a new chat starts with. */
  function resetPanels(chatId: string): void {
    if (!chatId) return;
    if (widthSave?.chatId === chatId) cancelWidthSave();
    written.delete(chatId);
    delete unsaved[chatId];
    void uiState.setValue(UI_NAMESPACE_NAMES.layout, CHAT_PANELS_ROW_KEY, chatScope(chatId), {});
  }

  function setPanelWidth(chatId: string, side: ChatPanelSide, width: number): void {
    if (!chatId) return;
    const clamped = clampWidth(width);
    if (panelsFor(chatId)[side].width === clamped) return;
    applyChange(chatId, { [side]: { width: clamped } });
    if (widthSave && widthSave.chatId !== chatId) flushPendingWidths();
    cancelWidthSave();
    const timer = setTimeout(() => void savePanels(chatId), PANEL_WIDTH_DEBOUNCE_MS);
    widthSave = { chatId, timer };
  }

  function sideForSurface(surfaceId: string): ChatPanelSide {
    return DEFAULT_TABS.left.includes(surfaceId) ? 'left' : 'right';
  }

  /**
   * Open a panel surface: a window comes to the front; if already placed, activate + expand that side
   * (explicit `opts.side` moves it); otherwise add it to the requested or
   * mapped side, activate, and expand.
   */
  function openPanelSurface(
    chatId: string,
    surfaceId: string,
    opts: { side?: ChatPanelSide } = {},
  ): void {
    const valid = validSurfaceId(surfaceId);
    if (!chatId || !valid) return;
    mutatePanels(chatId, (current) => {
      const requested = opts.side;
      const window = current.floating.find(({ id }) => id === valid);
      if (window && !requested) return { ...current, floating: [...docked(current, valid).floating, window] };
      const existingSide = sideOf(current, valid);
      if (existingSide) {
        if (requested && requested !== existingSide) {
          const base = withSide(
            docked(current, valid),
            existingSide,
            removeTabFromSide(current[existingSide], valid),
          );
          return withSide(base, requested, addTabToSide(base[requested], valid, true));
        }
        const layout = current[existingSide];
        return withSide(current, existingSide, {
          ...cloneLayout(layout),
          active: valid,
          collapsed: false,
        });
      }
      const target = requested ?? sideForSurface(valid);
      return withSide(current, target, addTabToSide(current[target], valid, true));
    });
  }

  /** Save a debounced panel width now (call on workspace unmount). */
  function flushPendingWidths(): void {
    if (widthSave) void savePanels(widthSave.chatId);
  }

  /** Evict all in-memory per-chat panel/search state for a deleted chat. */
  function evictChat(chatId: string): void {
    if (!chatId) return;
    if (widthSave?.chatId === chatId) cancelWidthSave();
    written.delete(chatId);
    delete unsaved[chatId];
    if (activeChatId.value === chatId) {
      activeChatId.value = null;
      resetTransient();
    }
  }

  // --- Popped-out panel placeholder state (ui.windows) ---------------------

  /** True when the given panel-hosted surface has an open window record for this chat. */
  function panelSurfacePopped(chatId: string, surfaceId: string): boolean {
    if (!chatId || !surfaceId) return false;
    const instanceKey = panelInstanceKeyFor(surfaceId, chatId);
    if (!instanceKey) return false;
    const windows = uiState.openWindows ?? [];
    return windows.some(
      (record) =>
        record.open === true &&
        record.host === 'window' &&
        record.surface === surfaceId &&
        record.instanceKey === instanceKey,
    );
  }

  /** True when the side's active surface has an open window record for this chat. */
  function panelPopped(chatId: string, side: ChatPanelSide): boolean {
    if (!chatId) return false;
    const surfaceId = panelsFor(chatId)[side].active;
    if (!surfaceId) return false;
    return panelSurfacePopped(chatId, surfaceId);
  }

  const leftPopped = computed<boolean>(() => {
    const id = activeChatId.value;
    return id ? panelPopped(id, 'left') : false;
  });

  const rightPopped = computed<boolean>(() => {
    const id = activeChatId.value;
    return id ? panelPopped(id, 'right') : false;
  });

  onScopeDispose(cancelWidthSave);

  return {
    // active chat + transient
    activeChatId,
    bindChat,
    searchAsked,
    askSearch,
    takeSearch,
    selectionMode,
    selectedIds,
    setSelectionMode,
    toggleRow,
    clearSelection,
    exitSelection,
    resetTransient,
    // panels
    panelsFor,
    togglePanel,
    setPanelActive,
    closePanelTab,
    closePanelTabs,
    floatPanel,
    dockFloating,
    movePanelTab,
    placePanelTab,
    resetPanels,
    hasOwnDefault,
    keepAsDefault,
    forgetOwnDefault,
    setPanelWidth,
    openPanelSurface,
    flushPendingWidths,
    evictChat,
    leftPopped,
    rightPopped,
    panelPopped,
    panelSurfacePopped,
  };
});
