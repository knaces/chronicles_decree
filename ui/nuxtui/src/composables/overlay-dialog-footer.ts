// Slot controller for flat overlay surfaces rendered inside
// OverlaySurfaceDialog's single DialogContainer: the surface body teleports
// its action bar into the DialogContainer footer target (outside the body
// scroll), and reports busy state so close/dismiss can be disabled while a
// request is in flight.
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
 * Bind an overlay surface flow to the host DialogContainer footer. When
 * `busy` is supplied its value drives the host's close/dismiss disabling and
 * resets on unmount.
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
