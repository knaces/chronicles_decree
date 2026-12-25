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
  let inFlight: Promise<void> | null = null;

  function load(): Promise<void> {
    inFlight ??= (async () => {
      try {
        const res = await sync.publicLinks.list();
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

  /** The new link's path on this server, or null. The address is shown only once. */
  async function create(body: PublicLinkCreateRequestStrict): Promise<string | null> {
    error.value = null;
    try {
      const res = await withStepUp(() => sync.publicLinks.create(body));
      links.value = [res.link, ...links.value];
      return res.path;
    } catch (cause) {
      error.value = toUiError(cause);
      return null;
    }
  }

  async function revoke(id: string): Promise<void> {
    error.value = null;
    try {
      await withStepUp(() => sync.publicLinks.revoke(id));
      links.value = links.value.filter((link) => link.id !== id);
    } catch (cause) {
      error.value = toUiError(cause);
    }
  }

  return { allowed, links, error, load, create, revoke };
});
