import { defineStore } from 'pinia';
import { ref } from 'vue';
import { sync } from '@/sync';
import type {
  PublicLinkCreateRequestStrict,
  PublicLinkResponse,
} from '../contracts/wire.generated';
import { toUiError } from './helpers';
import { withStepUp } from './step-up';
import type { UiError } from './types';

// Public picture links, read on demand (not mirrored): the administrator's
// switch and the account's live links.

export const usePublicLinksStore = defineStore('publicLinks', () => {
  const allowed = ref(false);
  const links = ref<PublicLinkResponse[]>([]);
  const error = ref<UiError | null>(null);
  let revision = 0;
  let inFlight: Promise<void> | null = null;

  function load(): Promise<void> {
    inFlight ??= (async () => {
      try {
        let start = revision;
        let res = await sync.publicLinks.list();
        while (revision !== start) {
          start = revision;
          res = await sync.publicLinks.list();
        }
        allowed.value = res.allowed;
        links.value = res.links;
        error.value = null;
      } catch (cause) {
        error.value = toUiError(cause);
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  /** Creation feedback belongs to the requesting picture. */
  async function create(body: PublicLinkCreateRequestStrict): Promise<{ path: string } | { error: UiError }> {
    try {
      const res = await withStepUp(() => sync.publicLinks.create(body));
      revision++;
      links.value = [res.link, ...links.value.filter((link) => link.id !== res.link.id)];
      return { path: res.path };
    } catch (cause) {
      return { error: toUiError(cause) };
    }
  }

  async function revoke(id: string): Promise<void> {
    error.value = null;
    try {
      await withStepUp(() => sync.publicLinks.revoke(id));
      revision++;
      links.value = links.value.filter((link) => link.id !== id);
    } catch (cause) {
      error.value = toUiError(cause);
    }
  }

  return { allowed, links, error, load, create, revoke };
});
