import { defineStore } from 'pinia';
import { computed, onScopeDispose, reactive, ref, watch } from 'vue';
import { isPlainJsonObject } from '@/shared/json';
import { useChatStore } from './chat';
import { useUiStateStore } from './uiState';
import { UI_NAMESPACE_NAMES } from './uistate-core';
import { createEchoGuard } from './persistence';

// Per-active-chat transient workspace state (search strip + contiguous
// selection) and per-chat persisted panel layout (`ui.layout` key `panels`,
// scope `chat:<id>`): `{ left, right: { tabs, active, collapsed, width } }`.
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

export interface ChatPanelsState {
  left: PanelLayout;
  right: PanelLayout;
}

export const CHAT_PANELS_ROW_KEY = 'panels';
export const PANEL_MIN_WIDTH = 224;
export const PANEL_MAX_WIDTH = 640;
export const PANEL_DEFAULT_WIDTH = 320;
export const PANEL_WIDTH_DEBOUNCE_MS = 250;

const LEFT_DEFAULT_SURFACES = new Set(['chat.party', 'chat.lore']);
const KNOWN_PANEL_SURFACES = new Set([
  'chat.party',
  'chat.lore',
  'chat.activity',
  'chat.media',
  'chat.context',
]);
const DEFAULT_RIGHT_SURFACE = 'chat.context';
const DEFAULT_LEFT_SURFACE_NO_PARTY = 'chat.lore';
const DEFAULT_LEFT_SURFACE_PARTY = 'chat.party';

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
  if (!chatId) return null;
  switch (surfaceId) {
    case 'chat.party':
    case 'chat.lore':
    case 'chat.activity':
    case 'chat.media':
    case 'chat.context':
      return chatInstanceKeyFor(chatId);
    default:
      return null;
  }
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

function defaultLeftSurface(hasPartyMembers: boolean): string {
  return hasPartyMembers ? DEFAULT_LEFT_SURFACE_PARTY : DEFAULT_LEFT_SURFACE_NO_PARTY;
}

/**
 * Panels start open only where the center keeps a full reading column beside
 * them; below that they start as rails so the story gets the room. Applies
 * until the user changes the layout, which then persists.
 */
const PANELS_OPEN_MEDIA_QUERY = '(min-width: 1600px)';

function panelsOpenByDefault(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.(PANELS_OPEN_MEDIA_QUERY).matches === true;
}

function defaultSideLayout(side: ChatPanelSide, hasPartyMembers: boolean): PanelLayout {
  const surfaceId = side === 'left' ? defaultLeftSurface(hasPartyMembers) : DEFAULT_RIGHT_SURFACE;
  return {
    tabs: [surfaceId],
    active: surfaceId,
    collapsed: side === 'right' || !panelsOpenByDefault(),
    width: PANEL_DEFAULT_WIDTH,
  };
}

function defaultPanelsState(hasPartyMembers: boolean): ChatPanelsState {
  return {
    left: defaultSideLayout('left', hasPartyMembers),
    right: defaultSideLayout('right', hasPartyMembers),
  };
}

function cloneLayout(layout: PanelLayout): PanelLayout {
  return {
    tabs: [...layout.tabs],
    active: layout.active,
    collapsed: layout.collapsed,
    width: layout.width,
  };
}

function plainPanelsState(panels: ChatPanelsState): ChatPanelsState {
  return { left: cloneLayout(panels.left), right: cloneLayout(panels.right) };
}

function withSide(current: ChatPanelsState, side: ChatPanelSide, layout: PanelLayout): ChatPanelsState {
  return {
    left: side === 'left' ? cloneLayout(layout) : cloneLayout(current.left),
    right: side === 'right' ? cloneLayout(layout) : cloneLayout(current.right),
  };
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
 * Merge persisted panel layout over defaults; malformed fields fall back,
 * unknown surface ids are rejected, and each surface is placed on one side
 * only (left keeps ownership; duplicates are removed from right).
 */
export function mergeChatPanels(raw: unknown, hasPartyMembers: boolean): ChatPanelsState {
  const base = defaultPanelsState(hasPartyMembers);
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
    const activeCandidate = validSurfaceId(candidate.active);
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
  return { left, right };
}

function rawSignature(raw: unknown): string {
  if (raw === undefined || raw === null) return '';
  try {
    return JSON.stringify(raw);
  } catch {
    return '';
  }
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
  const searchOpen = ref(false);
  const searchInitialQuery = ref('');
  const selectionMode = ref(false);
  const selectedIds = ref<string[]>([]);

  function resetTransient(): void {
    searchOpen.value = false;
    searchInitialQuery.value = '';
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

  function openSearch(chatId: string, query = ''): void {
    if (chatId && activeChatId.value !== chatId) bindChat(chatId);
    searchInitialQuery.value = query ?? '';
    searchOpen.value = true;
  }

  function closeSearch(): void {
    searchOpen.value = false;
    searchInitialQuery.value = '';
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

  const localPanels = reactive<Record<string, ChatPanelsState>>({});
  // Echo/persistence guard owns in-flight write counts, known persisted
  // signatures, deferred default writes, and coalesced debounce timers.
  const persistence = createEchoGuard();
  /** Chats whose local state still carries the unpersisted default left tab. */
  const defaultDerivedChats = new Set<string>();
  /** Chats where the user explicitly placed/selected something on the left side. */
  const explicitLeftChats = new Set<string>();

  /** Chat store owns which members are enabled LLM party members. */
  function chatHasPartyMembers(chatId: string): boolean {
    if (chat.activeChatId !== chatId) return false;
    return chat.hasEnabledParty === true;
  }

  function partyResolved(chatId: string): boolean {
    if (chatHasPartyMembers(chatId)) return true;
    return chat.activeChatId === chatId && chat.partyLoaded === true;
  }

  function rawPersistedPanels(chatId: string): unknown {
    return uiState.getRow(UI_NAMESPACE_NAMES.layout, CHAT_PANELS_ROW_KEY, chatScope(chatId))?.value;
  }

  function hasPersistedPanels(chatId: string): boolean {
    const raw = rawPersistedPanels(chatId);
    return raw !== undefined && raw !== null;
  }

  function markExplicitLeft(chatId: string): void {
    explicitLeftChats.add(chatId);
    defaultDerivedChats.delete(chatId);
  }

  function shouldDeferDefaultPersist(chatId: string): boolean {
    return (
      defaultDerivedChats.has(chatId) &&
      !explicitLeftChats.has(chatId) &&
      !partyResolved(chatId)
    );
  }

  /** Effective panel layout for a chat (optimistic local, else persisted+defaults). */
  function panelsFor(chatId: string): ChatPanelsState {
    if (!chatId) return defaultPanelsState(false);
    const local = localPanels[chatId];
    if (local) return local;
    return mergeChatPanels(rawPersistedPanels(chatId), chatHasPartyMembers(chatId));
  }

  function ensureLocalPanels(chatId: string): ChatPanelsState {
    const existing = localPanels[chatId];
    if (existing) return existing;
    const raw = rawPersistedPanels(chatId);
    const persisted = raw !== undefined && raw !== null;
    const effective = mergeChatPanels(raw, chatHasPartyMembers(chatId));
    const plain = plainPanelsState(effective);
    localPanels[chatId] = plain;
    if (!persistence.hasKnownSaved(chatId)) {
      persistence.setKnownSaved(chatId, rawSignature(raw));
    }
    if (!persisted && !explicitLeftChats.has(chatId)) {
      defaultDerivedChats.add(chatId);
    } else {
      defaultDerivedChats.delete(chatId);
    }
    return localPanels[chatId] as ChatPanelsState;
  }

  function replaceLocalPanels(chatId: string, next: ChatPanelsState): void {
    const plain = plainPanelsState(next);
    localPanels[chatId] = plain;
    persistence.setLocal(chatId, plain);
  }

  function cancelWidthTimer(chatId: string): void {
    persistence.cancelScheduled(chatId);
  }

  async function persistPanels(chatId: string): Promise<boolean> {
    const target = localPanels[chatId];
    if (!chatId || !target) return false;
    if (shouldDeferDefaultPersist(chatId)) {
      persistence.defer(chatId);
      return false;
    }
    persistence.clearDeferred(chatId);
    const plain = plainPanelsState(target);
    persistence.setLocal(chatId, plain);
    persistence.beginWrite(chatId);
    try {
      const ok = await uiState.setValue(
        UI_NAMESPACE_NAMES.layout,
        CHAT_PANELS_ROW_KEY,
        chatScope(chatId),
        plain,
      );
      if (ok) {
        if (localPanels[chatId]) {
          persistence.setKnownSaved(chatId, rawSignature(plain));
          defaultDerivedChats.delete(chatId);
        }
      } else if (localPanels[chatId]) {
        // Keep the optimistic local state; remember what is actually persisted
        // so an unrelated UI-state row change does not revert it.
        persistence.setKnownSaved(chatId, rawSignature(rawPersistedPanels(chatId)));
      }
      return ok;
    } catch {
      if (localPanels[chatId]) {
        persistence.setKnownSaved(chatId, rawSignature(rawPersistedPanels(chatId)));
      }
      return false;
    } finally {
      persistence.endWrite(chatId);
    }
  }

  function persistPanelsSoon(chatId: string, delay = PANEL_WIDTH_DEBOUNCE_MS): void {
    if (!chatId) return;
    persistence.schedule(chatId, delay, () => {
      void persistPanels(chatId);
    });
  }

  /** Apply an optimistic layout edit and persist immediately (unless deferred). */
  function mutatePanels(
    chatId: string,
    mutate: (current: ChatPanelsState) => ChatPanelsState | null,
  ): void {
    if (!chatId) return;
    const current = ensureLocalPanels(chatId);
    const next = mutate(current);
    if (!next) return;
    replaceLocalPanels(chatId, next);
    cancelWidthTimer(chatId);
    void persistPanels(chatId);
  }

  function togglePanel(chatId: string, side: ChatPanelSide): void {
    mutatePanels(chatId, (current) => {
      const layout = cloneLayout(current[side]);
      layout.collapsed = !layout.collapsed;
      if (!layout.collapsed) {
        if (layout.tabs.length === 0) {
          const fallback =
            side === 'left'
              ? defaultLeftSurface(chatHasPartyMembers(chatId))
              : DEFAULT_RIGHT_SURFACE;
          layout.tabs = [fallback];
          layout.active = fallback;
        } else if (layout.active === null || !layout.tabs.includes(layout.active)) {
          layout.active = layout.tabs[0] ?? null;
        }
      }
      return withSide(current, side, layout);
    });
  }

  function setPanelActive(chatId: string, side: ChatPanelSide, surfaceId: string): void {
    const valid = validSurfaceId(surfaceId);
    if (!chatId || !valid) return;
    mutatePanels(chatId, (current) => {
      const layout = current[side];
      if (!layout.tabs.includes(valid) || layout.active === valid) return null;
      if (side === 'left') markExplicitLeft(chatId);
      return withSide(current, side, { ...cloneLayout(layout), active: valid });
    });
  }

  function addPanelTab(
    chatId: string,
    side: ChatPanelSide,
    surfaceId: string,
    opts: { activate?: boolean } = {},
  ): void {
    const valid = validSurfaceId(surfaceId);
    if (!chatId || !valid) return;
    const activate = opts.activate !== false;
    mutatePanels(chatId, (current) => {
      const other: ChatPanelSide = side === 'left' ? 'right' : 'left';
      const inSide = current[side].tabs.includes(valid);
      const inOther = current[other].tabs.includes(valid);
      if (inSide && !inOther) {
        const layout = current[side];
        const nextActive = activate
          ? valid
          : layout.active !== null && layout.tabs.includes(layout.active)
            ? layout.active
            : valid;
        if (layout.active === nextActive && !layout.collapsed) return null;
        if (side === 'left') markExplicitLeft(chatId);
        return withSide(current, side, {
          ...cloneLayout(layout),
          active: nextActive,
          collapsed: false,
        });
      }
      if (side === 'left' || (other === 'left' && inOther)) markExplicitLeft(chatId);
      let base = current;
      if (inOther) {
        base = withSide(base, other, removeTabFromSide(current[other], valid));
      }
      return withSide(base, side, addTabToSide(base[side], valid, activate));
    });
  }

  function closePanelTab(chatId: string, side: ChatPanelSide, surfaceId: string): void {
    if (!chatId || !surfaceId) return;
    mutatePanels(chatId, (current) => {
      if (!current[side].tabs.includes(surfaceId)) return null;
      if (side === 'left') markExplicitLeft(chatId);
      return withSide(current, side, removeTabFromSide(current[side], surfaceId));
    });
  }

  function movePanelTab(chatId: string, side: ChatPanelSide, surfaceId: string): void {
    const valid = validSurfaceId(surfaceId);
    if (!chatId || !valid) return;
    mutatePanels(chatId, (current) => {
      if (!current[side].tabs.includes(valid)) return null;
      const other: ChatPanelSide = side === 'left' ? 'right' : 'left';
      if (side === 'left' || other === 'left') markExplicitLeft(chatId);
      const base = withSide(current, side, removeTabFromSide(current[side], valid));
      return withSide(base, other, addTabToSide(base[other], valid, true));
    });
  }

  function setPanelWidth(chatId: string, side: ChatPanelSide, width: number): void {
    if (!chatId) return;
    const clamped = clampWidth(width);
    const current = ensureLocalPanels(chatId);
    if (current[side].width === clamped) return;
    replaceLocalPanels(chatId, withSide(current, side, {
      ...cloneLayout(current[side]),
      width: clamped,
    }));
    persistPanelsSoon(chatId);
  }

  function sideForSurface(surfaceId: string): ChatPanelSide {
    return LEFT_DEFAULT_SURFACES.has(surfaceId) ? 'left' : 'right';
  }

  /**
   * Open a panel surface: if already placed, activate + expand that side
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
      const existingSide: ChatPanelSide | null = current.left.tabs.includes(valid)
        ? 'left'
        : current.right.tabs.includes(valid)
          ? 'right'
          : null;
      if (existingSide) {
        if (requested && requested !== existingSide) {
          if (existingSide === 'left' || requested === 'left') markExplicitLeft(chatId);
          const base = withSide(
            current,
            existingSide,
            removeTabFromSide(current[existingSide], valid),
          );
          return withSide(base, requested, addTabToSide(base[requested], valid, true));
        }
        if (existingSide === 'left') markExplicitLeft(chatId);
        const layout = current[existingSide];
        if (layout.active === valid && !layout.collapsed) {
          if (existingSide === 'left' && !hasPersistedPanels(chatId)) {
            cancelWidthTimer(chatId);
            void persistPanels(chatId);
          }
          return null;
        }
        return withSide(current, existingSide, {
          ...cloneLayout(layout),
          active: valid,
          collapsed: false,
        });
      }
      const target = requested ?? sideForSurface(valid);
      if (target === 'left') markExplicitLeft(chatId);
      return withSide(current, target, addTabToSide(current[target], valid, true));
    });
  }

  /** Resolve the default-left party race once party load/members arrive. */
  function handlePartyState(chatId: string): void {
    const local = localPanels[chatId];
    const stillDefaultDerived =
      defaultDerivedChats.has(chatId) &&
      !explicitLeftChats.has(chatId) &&
      !hasPersistedPanels(chatId);
    if (local && stillDefaultDerived && chatHasPartyMembers(chatId)) {
      const leftIndex = local.left.tabs.indexOf(DEFAULT_LEFT_SURFACE_NO_PARTY);
      if (leftIndex >= 0 && !local.left.tabs.includes(DEFAULT_LEFT_SURFACE_PARTY)) {
        const leftTabs = [...local.left.tabs];
        leftTabs[leftIndex] = DEFAULT_LEFT_SURFACE_PARTY;
        const leftActive =
          local.left.active === DEFAULT_LEFT_SURFACE_NO_PARTY
            ? DEFAULT_LEFT_SURFACE_PARTY
            : local.left.active;
        const right = cloneLayout(local.right);
        const rightPartyIndex = right.tabs.indexOf(DEFAULT_LEFT_SURFACE_PARTY);
        if (rightPartyIndex >= 0) {
          // Swap the right side's party placement with the displaced Lore tab
          // so each surface stays placed once.
          right.tabs[rightPartyIndex] = DEFAULT_LEFT_SURFACE_NO_PARTY;
          if (right.active === DEFAULT_LEFT_SURFACE_PARTY) {
            right.active = DEFAULT_LEFT_SURFACE_NO_PARTY;
          }
        }
        replaceLocalPanels(chatId, {
          left: { ...local.left, tabs: leftTabs, active: leftActive },
          right,
        });
      }
    }
    if (persistence.isDeferred(chatId) && partyResolved(chatId)) {
      void persistPanels(chatId);
    }
  }

  watch(
    () => {
      const id = activeChatId.value;
      if (!id) return '';
      const ready = partyResolved(id) ? '1' : '0';
      const members = chatHasPartyMembers(id) ? '1' : '0';
      return `${id}|${ready}|${members}`;
    },
    () => {
      const id = activeChatId.value;
      if (!id) return;
      handlePartyState(id);
    },
    { immediate: true },
  );

  /** Flush any debounced panel-width writes (call on workspace unmount). */
  function flushPendingWidths(): void {
    for (const chatId of persistence.scheduledKeys()) {
      persistence.cancelScheduled(chatId);
      void persistPanels(chatId);
    }
  }

  /** Evict all in-memory per-chat panel/search state for a deleted chat. */
  function evictChat(chatId: string): void {
    if (!chatId) return;
    persistence.reset(chatId);
    defaultDerivedChats.delete(chatId);
    explicitLeftChats.delete(chatId);
    delete localPanels[chatId];
    if (activeChatId.value === chatId) {
      activeChatId.value = null;
      resetTransient();
    }
  }

  // Adopt external persisted changes (other windows) once no local write is in
  // flight and the persisted signature differs from what we last knew.
  watch(
    () => uiState.rows,
    () => {
      for (const chatId of Object.keys(localPanels)) {
        if (persistence.hasInFlight(chatId)) continue;
        const raw = rawPersistedPanels(chatId);
        const signature = rawSignature(raw);
        if (signature === persistence.knownSaved(chatId)) continue;
        const adopted = plainPanelsState(mergeChatPanels(raw, chatHasPartyMembers(chatId)));
        localPanels[chatId] = adopted;
        persistence.setKnownSaved(chatId, signature);
        persistence.setLocal(chatId, adopted);
        defaultDerivedChats.delete(chatId);
        persistence.clearDeferred(chatId);
      }
    },
  );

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

  onScopeDispose(() => {
    persistence.dispose();
  });

  return {
    // active chat + transient
    activeChatId,
    bindChat,
    searchOpen,
    searchInitialQuery,
    openSearch,
    closeSearch,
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
    addPanelTab,
    closePanelTab,
    movePanelTab,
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
