/**
 * Pure geometry helpers for DraggableDialog (viewport clamping + centered reset).
 * Kept separate from the SFC so the clamping contract is testable without a
 * browser layout engine.
 */
export interface Position {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

/**
 * Clamp a floating dialog's top-left position inside the viewport so the whole
 * box stays visible. When the box is larger than the viewport it pins to 0.
 */
export function clampDialogPosition(position: Position, size: Size, viewport: Size): Position {
  const maxX = Math.max(0, viewport.width - size.width);
  const maxY = Math.max(0, viewport.height - size.height);
  return {
    x: Math.min(Math.max(0, position.x), maxX),
    y: Math.min(Math.max(0, position.y), maxY),
  };
}

/** Centered start position for a dialog opened at its default size. */
export function centerDialogPosition(size: Size, viewport: Size): Position {
  return clampDialogPosition(
    { x: (viewport.width - size.width) / 2, y: (viewport.height - size.height) / 2 },
    size,
    viewport,
  );
}

/**
 * Interactive descendants of the drag handle (buttons, links, inputs) must not
 * start a drag; clicking them stays a normal click.
 */
export function isInteractiveDragTarget(target: EventTarget | null): boolean {
  const element = target as Element | null;
  if (!element || typeof element.closest !== 'function') return false;
  return element.closest('button, a, input, textarea, select, [role="button"], [data-drag-ignore]') !== null;
}
