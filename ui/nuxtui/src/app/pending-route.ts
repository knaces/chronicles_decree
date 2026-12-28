// Where a navigation is going while the code of that page still loads, so the
// clicked destination is marked at once.
import { readonly, shallowRef } from 'vue';
import { NavigationFailureType, isNavigationFailure } from 'vue-router';
import type { Router } from 'vue-router';

const pending = shallowRef<string | null>(null);

export const pendingPath = readonly(pending);

/** Call after the guards that can refuse or redirect. */
export function followPendingRoute(router: Router): void {
  let newest: string | null = null;
  router.beforeEach((to) => {
    newest = to.fullPath;
    pending.value = to.path;
  });
  router.afterEach((to, _from, failure) => {
    // A navigation that a newer one replaced can end first; the newer still runs.
    const replaced = isNavigationFailure(failure, NavigationFailureType.cancelled);
    if (!replaced || to.fullPath === newest) pending.value = null;
  });
  router.onError((_error, to) => {
    if (to.fullPath === newest) pending.value = null;
  });
}
