// Geometry of things a person can move: dialogs in the browser window, floating
// panels in the chat workspace.
export interface Position {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

/** The nearest place where the whole box is inside the bounds; a larger box starts at 0. */
export function clampPosition(position: Position, size: Size, bounds: Size): Position {
  const maxX = Math.max(0, bounds.width - size.width);
  const maxY = Math.max(0, bounds.height - size.height);
  return {
    x: Math.min(Math.max(0, position.x), maxX),
    y: Math.min(Math.max(0, position.y), maxY),
  };
}

/** Buttons and fields in a title bar stay what they are; only a drag handle moves. */
export function isInteractiveDragTarget(target: EventTarget | null): boolean {
  const element = target as Element | null;
  if (!element || typeof element.closest !== 'function') return false;
  if (element.closest('[data-drag-handle]')) return false;
  return element.closest('button, a, input, textarea, select, [role="button"]') !== null;
}
