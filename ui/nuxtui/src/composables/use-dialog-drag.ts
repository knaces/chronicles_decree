// Lets an open UModal be moved by its title bar. The vendor centers the dialog
// and exposes no element, so this finds it from inside and shifts it from the
// center; it opens centered every time. The shift is left/top, never a
// transform: the vendor's own transform centers and animates it. Below md the
// responsive classes fill the window and win over the shift.
import { computed, shallowRef, watch } from 'vue';
import type { Ref } from 'vue';
import { useDraggable, useEventListener, useMediaQuery, useResizeObserver } from '@vueuse/core';
import { clampPosition, isInteractiveDragTarget } from '@/components/container/dialog-drag';
import type { Position } from '@/components/container/dialog-drag';

export function useDialogDrag(inside: Ref<HTMLElement | null>, movable: () => boolean) {
  const isWide = useMediaQuery('(min-width: 768px)');
  const dialog = computed(() => inside.value?.closest<HTMLElement>('[role="dialog"]') ?? null);
  const handle = computed(() => dialog.value?.querySelector<HTMLElement>('[data-slot="header"]') ?? null);
  /** Shift from the center; null while the dialog was not moved. */
  const shift = shallowRef<Position | null>(null);

  function moveTo(position: Position): void {
    const element = dialog.value;
    if (!element) return;
    // Layout size: the opening animation scales the box.
    const size = { width: element.offsetWidth, height: element.offsetHeight };
    const { x, y } = clampPosition(position, size, { width: window.innerWidth, height: window.innerHeight });
    shift.value = {
      x: x + size.width / 2 - window.innerWidth / 2,
      y: y + size.height / 2 - window.innerHeight / 2,
    };
  }

  /** A smaller window or a grown dialog never leaves part of it out of reach. */
  function keepInside(): void {
    const element = dialog.value;
    if (!element || !shift.value || !isWide.value) return;
    moveTo({
      x: window.innerWidth / 2 + shift.value.x - element.offsetWidth / 2,
      y: window.innerHeight / 2 + shift.value.y - element.offsetHeight / 2,
    });
  }

  useDraggable(dialog, {
    handle,
    disabled: computed(() => !movable() || !isWide.value),
    onStart: (_position, event) => (isInteractiveDragTarget(event.target) ? false : undefined),
    onMove: moveTo,
  });
  useEventListener(window, 'resize', keepInside);
  useResizeObserver(dialog, keepInside);

  watch(dialog, () => {
    shift.value = null;
  });
  watch([dialog, shift], ([element, moved]) => {
    if (!element) return;
    element.style.left = moved ? `calc(50% + ${moved.x}px)` : '';
    element.style.top = moved ? `calc(50% + ${moved.y}px)` : '';
  }, { flush: 'post' });

  return { moved: computed(() => shift.value !== null) };
}
