// One keyboard path for context menus (ui-foundation.md F-10). Native
// `Menu.ContextMenu` (Mantine 9.9.1) ships no keyboard handler, so this helper
// owns the Shift+F10 / ContextMenu key: it suppresses the browser default,
// dispatches the synthetic `contextmenu` at the anchor (native handlers that do
// listen still run) and opens the controlled `opened` state. Every menu surface
// calls this, so the keys, the anchor, and the coordinates cannot drift.
//
// A window frame wraps an absolute child, so its anchor can have no box; a
// degenerate anchor (zero width/height) falls back to the focused descendant's
// rect. Dispatching at (0,0) would put Mantine's point reference on the
// viewport's clipping edge, which Floating UI's `hide` middleware turns into
// `referenceHidden` (`display: none` on the dropdown).

/** Structural shape of the keyboard event a menu anchor receives. */
export interface ContextMenuKeyEvent {
  key: string;
  shiftKey: boolean;
  preventDefault(): void;
  stopPropagation?(): void;
}

/** True for the two keys a right-click menu must answer. */
export function isContextMenuKey(event: Pick<ContextMenuKeyEvent, "key" | "shiftKey">): boolean {
  return event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
}

export interface ContextMenuKeyOptions {
  /** The element the pointer path would right-click; the menu opens centred on it. */
  anchor: HTMLElement | null;
  /** An empty action list has nothing to open; the key is left to the browser. */
  hasActions: boolean;
  /**
   * Focused element used when the anchor has no usable box; defaults to
   * `document.activeElement`. Only a descendant of the anchor qualifies.
   */
  activeElement?: Element | null;
  open(): void;
}

function hasBox(rect: DOMRect): boolean {
  return rect.width > 0 && rect.height > 0;
}

function centerOf(rect: DOMRect): { clientX: number; clientY: number } {
  return { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
}

function focusedDescendant(anchor: HTMLElement, activeElement: Element | null): Element | null {
  if (!activeElement) return null;
  if (activeElement !== anchor && !anchor.contains(activeElement)) return null;
  return typeof (activeElement as Element).getBoundingClientRect === "function"
    ? activeElement
    : null;
}

function anchorPoint(
  anchor: HTMLElement,
  activeElement: Element | null,
): { clientX: number; clientY: number } {
  const rect = anchor.getBoundingClientRect();
  if (hasBox(rect)) return centerOf(rect);
  const focused = focusedDescendant(anchor, activeElement);
  if (focused) {
    const focusedRect = focused.getBoundingClientRect();
    if (hasBox(focusedRect)) return centerOf(focusedRect);
  }
  return centerOf(rect);
}

/**
 * Handles the menu key for one anchor. Returns true when the event opened the
 * menu, so a caller can react without re-testing the key.
 */
export function openContextMenuFromKey(
  event: ContextMenuKeyEvent,
  options: ContextMenuKeyOptions,
): boolean {
  if (!isContextMenuKey(event) || !options.hasActions) return false;
  event.preventDefault();
  const anchor = options.anchor;
  if (anchor) {
    const activeElement =
      options.activeElement !== undefined
        ? options.activeElement
        : typeof document === "undefined"
          ? null
          : document.activeElement;
    const { clientX, clientY } = anchorPoint(anchor, activeElement);
    anchor.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX,
        clientY,
      }),
    );
  }
  // Mantine's own handler may not run for synthetic events; open anyway.
  options.open();
  return true;
}
