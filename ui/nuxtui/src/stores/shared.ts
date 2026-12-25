import { defineStore } from 'pinia';
import { ref } from 'vue';
import { sync } from '@/sync';
import type {
  BundleImportResponse,
  FileInfo,
  SharedExportRequestStrict,
} from '../contracts/wire.generated';
import { runStoreMutation } from './mutation';
import { createKeyedResourceLoader } from './resource';
import type { StoreResult, UiError } from './types';

// Shared drop-folder store: file lists per scope (`public` and `profile`),
// download URLs from the sync facade, and the writes (upload, export into a
// folder, import, delete), each followed by a reload of that scope. Loads are
// on-demand and single-flight via the keyed resource loader.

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

  /** A write is in flight (one at a time). */
  const writing = ref(false);
  const writeError = ref<UiError | null>(null);
  const importResult = ref<BundleImportResponse | null>(null);

  async function write<T>(scope: SharedScope, run: () => Promise<T>): Promise<StoreResult<T> | null> {
    if (writing.value) return null;
    writing.value = true;
    writeError.value = null;
    importResult.value = null;
    try {
      const result = await runStoreMutation(run, {
        onError: (error) => {
          writeError.value = error;
        },
        onConflict: (error) => {
          writeError.value = error;
        },
      });
      if (result.ok) await loader.load(scope, true);
      return result;
    } finally {
      writing.value = false;
    }
  }

  async function upload(scope: SharedScope, file: File, overwrite: boolean): Promise<boolean> {
    const result = await write(scope, async () =>
      sync.library.shared.upload(scope, file.name, await file.arrayBuffer(), overwrite),
    );
    return result?.ok === true;
  }

  async function exportEntity(
    scope: SharedScope,
    body: Omit<SharedExportRequestStrict, 'root'>,
  ): Promise<boolean> {
    const result = await write(scope, () =>
      sync.library.shared.exportEntity({ ...body, root: scope }),
    );
    return result?.ok === true;
  }

  async function removeFile(scope: SharedScope, name: string): Promise<boolean> {
    const result = await write(scope, () => sync.library.shared.remove(scope, name));
    return result?.ok === true;
  }

  async function importFile(scope: SharedScope, name: string, mode: string): Promise<boolean> {
    const result = await write(scope, () => sync.library.shared.importFile(scope, name, mode));
    if (result?.ok) importResult.value = result.value;
    return result?.ok === true;
  }

  function clearWrite(): void {
    writeError.value = null;
    importResult.value = null;
  }

  return {
    writing,
    writeError,
    importResult,
    upload,
    exportEntity,
    removeFile,
    importFile,
    clearWrite,
    files,
    loaded,
    loading,
    errors,
    loadFiles,
    clearError,
    downloadUrl,
  };
});
