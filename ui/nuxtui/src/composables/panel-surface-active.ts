// Active-flag binding for panel-rendered surface bodies. Panel hosts keep
// visited tab bodies mounted (v-show) across tab switches/collapse/popout;
// surfaces that move chrome outside the scrolling body (for example a footer
// teleported into the panel footer target) read this flag so inactive bodies do
// not leave chrome pinned in the host. Defaults to true outside a panel host.
import { computed, inject, provide } from 'vue';
import type { ComputedRef, InjectionKey } from 'vue';

export const PANEL_SURFACE_ACTIVE_KEY: InjectionKey<ComputedRef<boolean>> = Symbol(
  'nuxtui-panel-surface-active',
);

const alwaysActive = computed<boolean>(() => true);

export function providePanelSurfaceActive(active: () => boolean): void {
  provide(PANEL_SURFACE_ACTIVE_KEY, computed(active));
}

export function usePanelSurfaceActive(): ComputedRef<boolean> {
  return inject(PANEL_SURFACE_ACTIVE_KEY, alwaysActive);
}
