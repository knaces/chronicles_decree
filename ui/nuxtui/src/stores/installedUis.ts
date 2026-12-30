import { defineStore } from 'pinia';
import { computed } from 'vue';
import { sync } from '@/sync';
import type { UIsResponse } from '../contracts/wire.generated';
import { runStoreMutation } from './mutation';
import { createResourceLoader } from './resource';
import type { StoreResult } from './types';

// The interfaces installed on the server and which one this account lands in.
// The server applies the rules (server/docs/static-host.md); this store reads
// them and saves the account's choice.

export const useInstalledUisStore = defineStore('installedUis', () => {
  const loader = createResourceLoader<UIsResponse>({ read: () => sync.account.uis() });
  const state = computed(() => loader.value.value ?? null);
  /** Those that work; a broken one is only named on the Server page. */
  const usable = computed(() => (state.value?.uis ?? []).filter((ui) => ui.problem === ''));

  function load(force = false): Promise<void> {
    return loader.load(force);
  }

  /** The interface this account opens from now on. */
  async function choose(ui: string): Promise<StoreResult<true>> {
    const result = await runStoreMutation(() => sync.account.setUi(ui));
    if (!result.ok) return result;
    await load(true);
    return { ok: true, value: true };
  }

  return { state, usable, loading: loader.loading, error: loader.error, load, choose };
});
