// Going on to the account's own interface after signing in, and saying so when it
// is gone. The server sends the bare address to an interface and marks it with
// `landing=1` when nobody was signed in, since only then the right one is not
// known yet (server/docs/static-host.md). An interface opened at its own address
// has no mark and stays, which keeps `/nuxtui/` a way out of a broken one.
import { watch } from 'vue';
import type { RouteLocationNormalized, RouteLocationRaw } from 'vue-router';
import { useRoute } from 'vue-router';
import { useToast } from '@nuxt/ui/composables/useToast';
import { UI_ID } from '@/shared/ui-id';
import { useInstalledUisStore, useSessionStore } from '@/stores';

const MARK = 'landing';
// Both for this tab only, until it is closed or logged out.
const MARKED_KEY = 'chronicles-landing';
const TOLD_KEY = 'chronicles-landing-told';

let opened = false;

/**
 * Note the mark and take it off the address; null when there is none. An address
 * opened without one forgets an earlier mark of this tab, except on a reload.
 */
export function takeLandingMark(to: RouteLocationNormalized): RouteLocationRaw | null {
  const first = !opened;
  opened = true;
  if (to.query[MARK] === undefined) {
    const [entry] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
    if (first && entry?.type !== 'reload') sessionStorage.removeItem(MARKED_KEY);
    return null;
  }
  sessionStorage.setItem(MARKED_KEY, '1');
  const { [MARK]: _mark, ...query } = to.query;
  return { path: to.path, query, hash: to.hash, replace: true };
}

/** Open the same page in the account's own interface; false when this is the one. */
export async function goToOwnUi(fullPath: string): Promise<boolean> {
  if (sessionStorage.getItem(MARKED_KEY) === null) return false;
  const uis = useInstalledUisStore();
  await uis.load(true);
  // Not known now: this one works too, and the next opening asks again.
  if (!uis.state) return false;
  sessionStorage.removeItem(MARKED_KEY);
  const { landing } = uis.state;
  if (landing === UI_ID || !uis.usable.some(({ id }) => id === landing)) return false;
  window.location.replace(`/${landing}${fullPath}`);
  return true;
}

/** Say once that the chosen interface is not there. Install once at the app root. */
export function useMissingUiNotice(): void {
  const route = useRoute();
  const toast = useToast();
  const session = useSessionStore();
  const uis = useInstalledUisStore();

  async function keep(ui: string): Promise<void> {
    const result = await uis.choose(ui);
    if (!result.ok) toast.add({ title: 'The choice was not saved', description: result.error.message, color: 'error' });
  }

  watch(
    () => (session.authenticated ? (session.account?.ui ?? '') : ''),
    async (chosen) => {
      if (chosen === '' || chosen === UI_ID || route.name === 'popout') return;
      if (sessionStorage.getItem(TOLD_KEY) === chosen) return;
      await uis.load();
      if (!uis.state || uis.state.chosen !== chosen || uis.state.landing === chosen) return;
      // The session can settle twice while the list loads.
      if (sessionStorage.getItem(TOLD_KEY) === chosen) return;
      sessionStorage.setItem(TOLD_KEY, chosen);
      const { landing } = uis.state;
      toast.add({
        title: `Your interface "${chosen}" is not available`,
        description: 'Its folder is gone, does not work, or was switched off for accounts. This one opened instead.',
        color: 'warning',
        duration: 0,
        actions: [
          { label: 'Keep this one', onClick: () => void keep(landing) },
          ...(uis.usable.length > 1 ? [{ label: 'Choose another', to: '/settings/appearance' }] : []),
        ],
      });
    },
    { immediate: true },
  );
}
