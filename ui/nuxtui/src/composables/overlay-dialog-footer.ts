// Shared slot controller for overlay, panel, and browser-window hosts. Each
// host provides its own footer target; surface bodies teleport one action bar
// there so it stays outside the body's scroll region. Overlay flows can also
// report busy state so the dialog host can gate close and dismissal.
import { computed, inject, onBeforeUnmount, provide, ref, watch } from 'vue';
import type { ComputedRef, InjectionKey, Ref } from 'vue';

export interface OverlayDialogFooterController {
  target: Ref<HTMLElement | null>;
  busy: Ref<boolean>;
}

export const OVERLAY_DIALOG_FOOTER_KEY: InjectionKey<OverlayDialogFooterController> =
  Symbol('nuxtui-overlay-dialog-footer');

export function provideOverlayDialogFooter(): OverlayDialogFooterController {
  const controller: OverlayDialogFooterController = {
    target: ref<HTMLElement | null>(null),
    busy: ref(false),
  };
  provide(OVERLAY_DIALOG_FOOTER_KEY, controller);
  return controller;
}

export interface OverlayDialogFooterBinding {
  target: ComputedRef<HTMLElement | null>;
}

/**
 * Bind a surface body to its current host's footer target. When `busy` is
 * supplied its value drives host close/dismiss gating and resets on unmount.
 */
export function useOverlayDialogFooter(
  busy?: Ref<boolean> | ComputedRef<boolean>,
): OverlayDialogFooterBinding {
  const controller = inject(OVERLAY_DIALOG_FOOTER_KEY, null);
  if (busy) {
    watch(
      busy,
      (value) => {
        if (controller) controller.busy.value = value;
      },
      { immediate: true },
    );
  }
  onBeforeUnmount(() => {
    if (controller) controller.busy.value = false;
  });
  const target = computed<HTMLElement | null>(() =>
    controller ? controller.target.value : null,
  );
  return { target };
}
