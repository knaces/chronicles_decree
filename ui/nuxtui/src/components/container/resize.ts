/**
 * Shared pane-resize mechanic for container sliders (PanelRegion and
 * SplitPaneLayout). Nuxt UI has no parent-owned-width pointer-drag slider, so
 * this is the single hand-rolled drag implementation for container panes:
 * window-level pointer listeners for the duration of the drag, keyboard nudge
 * handled by PaneResizeHandle, and clamping owned by each consumer.
 */
import { onBeforeUnmount, ref } from 'vue';

export interface DragResizeHandlers {
  onStart?: (event: PointerEvent) => void;
  /** Pointer delta in px relative to the drag start. */
  onMove: (deltaX: number, event: PointerEvent) => void;
  onEnd?: (event: PointerEvent) => void;
}

/** Clamp a dimension to [min, max]; `max` is never allowed to fall below `min`. */
export function clampDimension(value: number, min: number, max: number): number {
  const upper = Math.max(min, max);
  return Math.min(Math.max(value, min), upper);
}

export function useDragResize(handlers: DragResizeHandlers) {
  const dragging = ref(false);
  let startX = 0;

  function removeListeners() {
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerEnd);
    window.removeEventListener('pointercancel', onPointerEnd);
  }

  function onPointerDown(event: PointerEvent) {
    if (event.button !== undefined && event.button !== 0) return;
    dragging.value = true;
    startX = event.clientX;
    event.preventDefault();
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
    handlers.onStart?.(event);
  }

  function onPointerMove(event: PointerEvent) {
    if (!dragging.value) return;
    handlers.onMove(event.clientX - startX, event);
  }

  function onPointerEnd(event: PointerEvent) {
    if (!dragging.value) return;
    dragging.value = false;
    removeListeners();
    handlers.onEnd?.(event);
  }

  onBeforeUnmount(() => {
    dragging.value = false;
    removeListeners();
  });

  return { dragging, onPointerDown };
}
