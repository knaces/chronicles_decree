import { defineStore } from 'pinia';
import { ref } from 'vue';
import { sync } from '@/sync';
import type { FileInfo } from '../contracts/wire.generated';
import { createKeyedResourceLoader } from './resource';
import type { UiError } from './types';

// Shared drop-folder store: read-only file lists per scope (`public` drop
// folder and `profile` drop folder) plus download URL construction delegated
// to the sync facade. No writes; per-scope loads are on-demand and
// single-flight via the keyed resource loader.

export type SharedScope = 'public' | 'profile';

export const useSharedStore = defineStore('shared', () => {
  const files = ref<Record<SharedScope, FileInfo[]>>({ public: [], profile: [] });
  const loaded = ref<Record<SharedScope, boolean>>({ public: false, profile: false });
  const loading = ref<Record<SharedScope, boolean>>({ public: false, profile: false });
  const errors = ref<Record<SharedScope, UiError | null>>({ public: null, profile: null });

  const loader = createKeyedResourceLoader<SharedScope, FileInfo[]>({
    read: async (scope) => (await sync.library.shared.list(scope)) ?? [],
    isReady: (scope) => loaded.value[scope] === true,
    onStart: (scope) => {
      loading.value = { ...loading.value, [scope]: true };
      errors.value = { ...errors.value, [scope]: null };
    },
    onSuccess: (scope, list) => {
      files.value = { ...files.value, [scope]: list };
      loaded.value = { ...loaded.value, [scope]: true };
      errors.value = { ...errors.value, [scope]: null };
    },
    onError: (scope, error) => {
      errors.value = { ...errors.value, [scope]: error };
    },
    onSettled: (scope) => {
      loading.value = { ...loading.value, [scope]: false };
    },
  });

  /** Load shared files for one scope once unless `force`; single-flight per scope. */
  function loadFiles(scope: SharedScope, force = false): Promise<void> {
    return loader.load(scope, force);
  }

  function clearError(scope: SharedScope): void {
    errors.value = { ...errors.value, [scope]: null };
  }

  /** Download URL for one shared file (origin-root route via the facade). */
  function downloadUrl(scope: SharedScope, name: string): string {
    if (!name) return '';
    return sync.library.shared.downloadUrl(name, scope);
  }

  return {
    files,
    loaded,
    loading,
    errors,
    loadFiles,
    clearError,
    downloadUrl,
  };
});
