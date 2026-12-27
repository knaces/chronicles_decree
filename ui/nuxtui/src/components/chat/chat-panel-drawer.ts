// Ephemeral chat-panel drawer state shared between ChatMainBar (which toggles
// a side), ChatWorkspace (which owns the vendor slideover drawers below md),
// and App global rail hotkeys. Local-only state: never persisted to ui.layout
// and never mutates the persisted panel layout. Desktop (>= md) ignores this
// and toggles persisted inline panels directly.
//
// Focus lifecycle: opening stores `{ side, triggerEl }` (explicit Main Bar
// trigger or the current non-body activeElement; hotkey opens use the active
// element). The kept-mounted vendor USlideover has no DialogTrigger, so Reka
// captures `triggerElement` as undefined at mount and its close path focuses
// nothing; closing therefore restores the saved connected trigger, else the
// chat's Tools menu. Re-apply the restore on the
// slideover `after:leave` hook (kept-mounted content can otherwise run a
// delayed vendor close auto-focus onto a stale trigger). Side switches replace
// the frame without restoring the closed side; chat switch/unmount pass
// `restoreFocus: false`. Closed kept-mounted Reka slideovers stay in the DOM
// (`display: none`, `data-state="closed"`), not hidden/inert.
import { computed, nextTick, shallowRef } from 'vue';
import { useMediaQuery } from '@vueuse/core';
import { useChatWorkspaceStore } from '@/stores';
import type { ChatPanelSide } from '@/stores';

/** Breakpoint-aligned narrow viewport query (Tailwind `md` = 768px). */
export const NARROW_PANEL_MEDIA_QUERY = '(max-width: 767px)';

export interface ChatPanelDrawerState {
  side: ChatPanelSide;
  triggerEl: HTMLElement | null;
}

export interface CloseChatPanelDrawerOptions {
  /** Restore focus to the saved trigger/fallback toggle after closing. */
  restoreFocus?: boolean;
}

const drawerState = shallowRef<ChatPanelDrawerState | null>(null);
// Last restored close (used by the ChatWorkspace after:leave hook to re-apply
// the trigger focus after kept-mounted vendor slideovers finish their delayed
// close auto-focus).
let lastClosedDrawer: ChatPanelDrawerState | null = null;
// Invalidates an in-flight nextTick restore when reopened/switched/reset.
let restoreGeneration = 0;

function isElement(value: unknown): value is HTMLElement {
  return typeof HTMLElement !== 'undefined' && value instanceof HTMLElement;
}

function activeTriggerElement(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const active = document.activeElement;
  if (!isElement(active)) return null;
  if (active === document.body || active === document.documentElement) return null;
  return active;
}

/** The phone menu that opens panels. */
const TOOLS_MENU_SELECTOR = '[data-chat-tools-menu]';

function restoreTargetFor(
  state: ChatPanelDrawerState,
): HTMLElement | null {
  if (isElement(state.triggerEl) && state.triggerEl.isConnected) return state.triggerEl;
  if (typeof document === 'undefined') return null;
  const fallback = document.querySelector<HTMLElement>(TOOLS_MENU_SELECTOR);
  return isElement(fallback) && fallback.isConnected ? fallback : null;
}

function focusTarget(target: HTMLElement | null): void {
  if (!target || !target.isConnected) return;
  target.focus();
}

/** Pure single-active drawer toggle: same side closes, other side switches. */
export function nextDrawerSide(
  current: ChatPanelSide | null,
  side: ChatPanelSide,
): ChatPanelSide | null {
  return current === side ? null : side;
}

export function useChatPanelDrawer() {
  const isNarrow = useMediaQuery(NARROW_PANEL_MEDIA_QUERY);
  const drawerSide = computed<ChatPanelSide | null>(() => drawerState.value?.side ?? null);

  function isDrawerOpen(side: ChatPanelSide): boolean {
    return drawerSide.value === side;
  }

  function openDrawer(side: ChatPanelSide, triggerEl?: HTMLElement | null): void {
    if (drawerState.value?.side === side) return;
    // A side switch replaces the frame directly: the closed side's old
    // trigger must not be restored when the new side opens.
    restoreGeneration += 1;
    lastClosedDrawer = null;
    drawerState.value = {
      side,
      triggerEl: isElement(triggerEl) ? triggerEl : activeTriggerElement(),
    };
  }

  function closeDrawer(options: CloseChatPanelDrawerOptions = {}): void {
    const closing = drawerState.value;
    drawerState.value = null;
    restoreGeneration += 1;
    if (!closing) return;
    const restoreFocus = options.restoreFocus ?? true;
    if (!restoreFocus || typeof document === 'undefined') {
      lastClosedDrawer = null;
      return;
    }
    lastClosedDrawer = closing;
    const generation = restoreGeneration;
    // Two ticks: the first lets the controlled drawer close through Vue's
    // render flush (including the vendor focus scope/hidden-other cleanup),
    // the second restores the trigger after that vendor close path settles.
    void nextTick(() => {
      void nextTick(() => {
        if (generation !== restoreGeneration) return;
        if (drawerState.value !== null) return;
        focusTarget(restoreTargetFor(closing));
      });
    });
  }

  function toggleDrawer(side: ChatPanelSide, triggerEl?: HTMLElement | null): void {
    if (drawerSide.value === side) {
      closeDrawer();
      return;
    }
    openDrawer(side, triggerEl);
  }

  return { isNarrow, drawerSide, isDrawerOpen, openDrawer, closeDrawer, toggleDrawer };
}

/**
 * Re-apply the closed drawer's trigger focus after the kept-mounted vendor
 * slideover's leave transition runs its delayed close auto-focus (which may
 * target a stale trigger captured when the hidden content mounted).
 */
export function restoreClosedDrawerFocus(side?: ChatPanelSide): void {
  const closing = lastClosedDrawer;
  if (!closing) return;
  if (side !== undefined && closing.side !== side) return;
  lastClosedDrawer = null;
  const generation = restoreGeneration;
  void nextTick(() => {
    void nextTick(() => {
      if (generation !== restoreGeneration) return;
      if (drawerState.value !== null) return;
      const target = restoreTargetFor(closing);
      if (!target || document.activeElement === target) return;
      focusTarget(target);
    });
  });
}

/**
 * Shared panel toggle for the Main Bar buttons and the App global rail
 * shortcuts: below md it drives the ephemeral overlay drawer (no persisted
 * layout mutation); at md+ it toggles the persisted inline panel collapse.
 */
export function useChatPanelToggle() {
  const workspace = useChatWorkspaceStore();
  const { isNarrow, drawerSide, openDrawer, closeDrawer, toggleDrawer } = useChatPanelDrawer();

  function togglePanel(chatId: string, side: ChatPanelSide, triggerEl?: HTMLElement | null): boolean {
    if (!chatId) return false;
    if (isNarrow.value) {
      toggleDrawer(side, triggerEl);
      return true;
    }
    workspace.togglePanel(chatId, side);
    return true;
  }

  /** Show a surface in its panel; on a phone that is the drawer of its side. */
  function showPanel(chatId: string, surfaceId: string, triggerEl?: HTMLElement | null): void {
    if (!chatId) return;
    workspace.openPanelSurface(chatId, surfaceId);
    if (!isNarrow.value) return;
    const side = workspace.panelsFor(chatId).left.tabs.includes(surfaceId) ? 'left' : 'right';
    // Windows over the chat are tabs here.
    workspace.setPanelActive(chatId, side, surfaceId);
    openDrawer(side, triggerEl);
  }

  return { isNarrow, drawerSide, closeDrawer, togglePanel, showPanel };
}

/** Read the module-level ephemeral drawer side (tests/diagnostics). */
export function getChatPanelDrawerSide(): ChatPanelSide | null {
  return drawerState.value?.side ?? null;
}

/** Read the trigger captured when the drawer opened (tests/diagnostics). */
export function getChatPanelDrawerTrigger(): HTMLElement | null {
  return drawerState.value?.triggerEl ?? null;
}

/** Reset the module-level ephemeral drawer state (tests/mount hygiene). */
export function resetChatPanelDrawer(): void {
  restoreGeneration += 1;
  lastClosedDrawer = null;
  drawerState.value = null;
}
