import { defineStore } from 'pinia';
import { ref } from 'vue';
import { sync } from '@/sync';
import type { VectorStatus } from '../contracts/wire.generated';
import { toUiError } from './helpers';
import type { UiError } from './types';

// Whether lore is matched by meaning now, read on demand (not mirrored): the
// server asks the model, so a missing piece is named.

export const useVectorsStore = defineStore('vectors', () => {
  const status = ref<VectorStatus | null>(null);
  const error = ref<UiError | null>(null);
  const loading = ref(false);
  let request = 0;

  /** The last call wins: the connection may change while one is running. */
  async function check(): Promise<void> {
    const own = ++request;
    loading.value = true;
    try {
      const next = await sync.vectors.status();
      if (own !== request) return;
      status.value = next;
      error.value = null;
    } catch (cause) {
      if (own === request) error.value = toUiError(cause);
    } finally {
      if (own === request) loading.value = false;
    }
  }

  return { status, error, loading, check };
});
