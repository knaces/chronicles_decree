import { onBeforeUnmount, onMounted } from 'vue';
import { useDraftsStore } from '@/stores/drafts';

// Single window beforeunload listener (dirty-only) for the drafts store.

type DraftStore = ReturnType<typeof useDraftsStore>;

let unloadRefCount = 0;
let unloadStore: DraftStore | null = null;
let unloadListener: ((event: BeforeUnloadEvent) => void) | null = null;

function onBeforeUnload(event: BeforeUnloadEvent): void {
  if (!unloadStore || unloadStore.kept || unloadStore.dirtyKeys.length === 0) return;
  event.preventDefault();
  event.returnValue = '';
}

/**
 * Register the single `beforeunload` guard listener; it only blocks when the
 * drafts store has dirty drafts. Returns a cleanup callback; repeated calls
 * share the one listener until the last caller cleans up.
 */
export function installUnloadGuard(store?: DraftStore): () => void {
  if (typeof window === 'undefined') return () => {};
  const resolved = store ?? useDraftsStore();
  if (unloadRefCount === 0) {
    unloadStore = resolved;
    unloadListener = onBeforeUnload;
    window.addEventListener('beforeunload', unloadListener);
  } else if (!unloadStore) {
    unloadStore = resolved;
  }
  unloadRefCount += 1;
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    unloadRefCount = Math.max(0, unloadRefCount - 1);
    if (unloadRefCount === 0 && unloadListener) {
      window.removeEventListener('beforeunload', unloadListener);
      unloadListener = null;
      unloadStore = null;
    }
  };
}

/** Composable wrapper installed once at the app root (App.vue). */
export function useUnloadGuard(): void {
  const store = useDraftsStore();
  let dispose: (() => void) | null = null;
  onMounted(() => {
    dispose = installUnloadGuard(store);
  });
  onBeforeUnmount(() => {
    dispose?.();
    dispose = null;
  });
}
