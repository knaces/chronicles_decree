// Shared slot controller for overlay, panel, and browser-window hosts. Each
// host provides its own footer target; surface bodies teleport one action bar
// there so it stays outside the body's scroll region. Overlay flows can also
// report busy state so the dialog host can gate close and dismissal.
import { computed, inject, onBeforeUnmount, provide, ref, watch } from 'vue';
import type { ComputedRef, InjectionKey, Ref } from 'vue';

export interface OverlayDialogFooterController {
  target: Ref<HTMLElement | null>;
  busy: Ref<boolean>;
  /** The surface holds input that closing would throw away. */
  unsaved: Ref<boolean>;
  /** Close as the dialog's own close button does. */
  close: () => void;
}

export const OVERLAY_DIALOG_FOOTER_KEY: InjectionKey<OverlayDialogFooterController> =
  Symbol('nuxtui-overlay-dialog-footer');

export function provideOverlayDialogFooter(
  close: () => void = () => undefined,
): OverlayDialogFooterController {
  const controller: OverlayDialogFooterController = {
    target: ref<HTMLElement | null>(null),
    busy: ref(false),
    unsaved: ref(false),
    close,
  };
  provide(OVERLAY_DIALOG_FOOTER_KEY, controller);
  return controller;
}

export interface OverlayDialogFooterBinding {
  target: ComputedRef<HTMLElement | null>;
  /** For a Cancel button: asks first when there is unsaved input. */
  close: () => void;
}

/**
 * Bind a surface body to its current host's footer target. When `busy` is
 * supplied its value drives host close/dismiss gating and resets on unmount;
 * `unsaved` makes the host ask before it closes.
 */
export function useOverlayDialogFooter(
  busy?: Ref<boolean> | ComputedRef<boolean>,
  unsaved?: Ref<boolean> | ComputedRef<boolean>,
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
  if (unsaved) {
    watch(
      unsaved,
      (value) => {
        if (controller) controller.unsaved.value = value;
      },
      { immediate: true },
    );
  }
  onBeforeUnmount(() => {
    if (!controller) return;
    controller.unsaved.value = false;
    controller.busy.value = false;
  });
  const target = computed<HTMLElement | null>(() =>
    controller ? controller.target.value : null,
  );
  return { target, close: () => controller?.close() };
}
