// The right end of a page's tab row: the open tab puts its small buttons there
// (TabActions.vue) instead of on a line of their own. The page's view provides
// the place, its ContainerTabs fills it.
import { inject, provide, shallowRef, type InjectionKey, type ShallowRef } from 'vue';

type TabActionsPlace = ShallowRef<HTMLElement | null>;
const TAB_ACTIONS_KEY: InjectionKey<TabActionsPlace> = Symbol('tab-actions');

/** For a view with a tab row over the whole page. */
export function provideTabActions(): void {
  provide(TAB_ACTIONS_KEY, shallowRef(null));
}

export function injectTabActions(): TabActionsPlace | undefined {
  return inject(TAB_ACTIONS_KEY, undefined);
}
